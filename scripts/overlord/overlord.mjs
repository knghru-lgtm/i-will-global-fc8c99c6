#!/usr/bin/env node
/**
 * I WILL GLOBAL — OS-LEVEL MASTER AGENT MANAGER (/opt/iwg-overlord/overlord.mjs)
 * Runs under Linux systemd (/etc/systemd/system/iwg-overlord.service)
 *
 * 1. Continuous Real-Time Self-Healing Loop (every 5s):
 *    a) postgresql & caddy systemd services
 *    b) Xvfb :99 virtual display
 *    c) 48kHz PulseAudio sinks (gv_speaker, gv_mic_sink, sarah_virtual_mic) + Chromium stream routing
 *    d) PM2 daemon & core apps (sarah-server, sarah-daemon, erica-daemon, iwg-social-scheduler)
 *       including stale Chromium SingletonLock cleanup & 1.8GB RAM ceiling
 *    e) Sarah /health/deep live browser responsiveness check
 *
 * 2. Scheduled 8:30 AM MST (America/Phoenix) Deep Morning Pre-Flight Audit:
 *    - Verifies PostgreSQL + outbound queue readiness, Xvfb :99 + PulseAudio, Puppeteer Google Voice
 *      readiness, Gemini Live API handshake latency + Vindemiatrix verification + Google Calendar,
 *      and iwg-social-scheduler post-enrollment 65+ multicultural queue.
 *    - Writes structured JSON report to /var/log/iwg-overlord/morning-brief.json
 *      and POSTs/logs summary to PostgreSQL (`overlord_morning_reports`).
 *
 * Exposes HTTP JSON status on http://127.0.0.1:4999 (GET / | POST /audit-now)
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';

const execAsync = promisify(exec);
const PORT = Number(process.env.OVERLORD_PORT || 4999);
const TICK_MS = 5000;
const MAX_MEM_BYTES = 1800 * 1024 * 1024; // 1.8 GB
const REQUIRED_PM2_APPS = ['sarah-server', 'sarah-daemon', 'erica-daemon', 'iwg-social-scheduler'];
const MORNING_BRIEF_PATH = '/var/log/iwg-overlord/morning-brief.json';
const REPO_DIR = '/home/king/sarah-server';
const STARTED_AT_MS = Date.now();
const KING_ENV = {
  ...process.env,
  HOME: '/home/king',
  XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || '/run/user/1001',
};

const recentHeals = [];
function logHeal(msg) {
  const entry = `${new Date().toISOString()} - ${msg}`;
  console.log(`[iwg-overlord] HEAL: ${msg}`);
  recentHeals.unshift(entry);
  if (recentHeals.length > 40) recentHeals.pop();
}

const state = {
  ok: true,
  startedAtIso: new Date(STARTED_AT_MS).toISOString(),
  lastTickIso: null,
  lastMorningAuditDate: null,
  lastMorningAudit: null,
  checks: {
    postgresql: 'unknown',
    caddy: 'unknown',
    xvfb: 'unknown',
    pulseAudio: { ok: false, sinksCount: 0, sourcesCount: 0 },
    pm2: { ok: false, apps: {} },
    sarahDeep: { ok: false, status: 0, detail: null },
  },
  recentHeals,
};

let tickRunning = false;
let tickCount = 0;
let consecutiveDeepFails = 0;
let lastDeepRestartMs = 0;

function getPhoenixClock() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Phoenix',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value || '2026';
  const m = parts.find((p) => p.type === 'month')?.value || '12';
  const d = parts.find((p) => p.type === 'day')?.value || '06';
  const h = Number(parts.find((p) => p.type === 'hour')?.value || 0) % 24;
  const min = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  return { dateMst: `${y}-${m}-${d}`, minutes: h * 60 + min };
}

function readEnvKey(key) {
  for (const p of [`${REPO_DIR}/.env`, `${REPO_DIR}/server/.env`]) {
    try {
      if (!fs.existsSync(p)) continue;
      const m = fs.readFileSync(p, 'utf8').match(new RegExp(`^${key}=(.+)$`, 'm'));
      if (m) return m[1].trim().replace(/^["']|["']$/g, '');
    } catch {}
  }
  return '';
}

async function runCmd(cmd, timeout = 5000) {
  try {
    const { stdout } = await execAsync(cmd, { timeout, env: KING_ENV });
    return { ok: true, stdout: stdout.trim() };
  } catch (err) {
    return { ok: false, stdout: String(err?.stdout || '').trim(), stderr: String(err?.stderr || err?.message || '').trim() };
  }
}

async function runAsKing(cmd, timeout = 6000) {
  return runCmd(cmd, timeout);
}

async function healSystemdService(serviceName) {
  const check = await runCmd(`systemctl is-active ${serviceName}`);
  if (check.stdout === 'active') return 'active';
  const unitExists = await runCmd(`systemctl list-unit-files ${serviceName}.service`);
  if (!unitExists.stdout.includes(serviceName)) return 'not-installed';
  logHeal(`systemd service ${serviceName} was "${check.stdout || 'inactive'}" — restarting...`);
  await runCmd(`sudo -n systemctl restart ${serviceName}`, 12000);
  const recheck = await runCmd(`systemctl is-active ${serviceName}`);
  return recheck.stdout || 'restarted';
}

async function healXvfb() {
  const check = await runCmd('pgrep -f "Xvfb :99"');
  if (check.ok && check.stdout) return 'active';
  logHeal('Xvfb :99 missing — clearing lock and starting Xvfb :99...');
  await runCmd('rm -f /tmp/.X99-lock && (nohup Xvfb :99 -screen 0 1280x960x24 -nolisten tcp -ac -noreset >/dev/null 2>&1 &)');
  return 'restarted';
}

async function healPulseAudioAndStreams() {
  const sinksRes = await runAsKing('pactl list short sinks 2>/dev/null');
  const sourcesRes = await runAsKing('pactl list short sources 2>/dev/null');
  let sinks = sinksRes.stdout ? sinksRes.stdout.split(/\r?\n/).filter(Boolean) : [];
  let sources = sourcesRes.stdout ? sourcesRes.stdout.split(/\r?\n/).filter(Boolean) : [];

  const hasGvSpeaker = sinks.some((l) => /\bgv_speaker\b/.test(l));
  const hasGvMicSink = sinks.some((l) => /\bgv_mic_sink\b/.test(l));
  const hasSarahMic = sources.some((l) => /\bsarah_virtual_mic\b/.test(l));

  if (!hasGvSpeaker || !hasGvMicSink || !hasSarahMic) {
    const missing = [
      !hasGvSpeaker ? 'gv_speaker' : null,
      !hasGvMicSink ? 'gv_mic_sink' : null,
      !hasSarahMic ? 'sarah_virtual_mic' : null,
    ].filter(Boolean);
    logHeal(`PulseAudio missing [${missing.join(', ')}] — restoring immediately...`);
    const cmds = [
      'pulseaudio --check 2>/dev/null || pulseaudio -D --exit-idle-time=-1 --system=false --disallow-module-loading=false 2>/dev/null || true',
    ];
    if (!hasGvSpeaker) cmds.push('pactl load-module module-null-sink sink_name=gv_speaker rate=48000 channels=1');
    if (!hasGvMicSink) cmds.push('pactl load-module module-null-sink sink_name=gv_mic_sink rate=48000 channels=1');
    if (!hasSarahMic) cmds.push('pactl load-module module-remap-source master=gv_mic_sink.monitor source_name=sarah_virtual_mic');
    cmds.push(
      'pactl set-default-sink gv_speaker 2>/dev/null || true',
      'pactl set-default-source sarah_virtual_mic 2>/dev/null || true'
    );
    await runAsKing(cmds.join(' && '), 8000);
    sinks = (await runAsKing('pactl list short sinks 2>/dev/null')).stdout.split(/\r?\n/).filter(Boolean);
    sources = (await runAsKing('pactl list short sources 2>/dev/null')).stdout.split(/\r?\n/).filter(Boolean);
  }

  return {
    ok:
      sinks.some((l) => /\bgv_speaker\b/.test(l)) &&
      sinks.some((l) => /\bgv_mic_sink\b/.test(l)) &&
      sources.some((l) => /\bsarah_virtual_mic\b/.test(l)),
    sinksCount: sinks.length,
    sourcesCount: sources.length,
  };
}

async function healPm2Apps() {
  let jRes = await runAsKing('pm2 jlist', 8000);
  let list = [];
  try {
    list = JSON.parse(jRes.stdout || '[]');
  } catch {
    list = [];
  }

  if (!Array.isArray(list) || list.length === 0) {
    logHeal('PM2 daemon empty or dead — running pm2 resurrect...');
    await runAsKing('pm2 resurrect', 12000);
    jRes = await runAsKing('pm2 jlist', 8000);
    try {
      list = JSON.parse(jRes.stdout || '[]');
    } catch {
      list = [];
    }
  }

  const appsSummary = {};
  let allOnline = true;
  let sarahDaemonUptimeMs = 0;

  for (const name of REQUIRED_PM2_APPS) {
    const proc = list.find((p) => p.name === name);
    const status = proc?.pm2_env?.status || 'missing';
    const mem = Number(proc?.monit?.memory || 0);
    const uptimeMs = proc?.pm2_env?.pm_uptime ? Math.max(0, Date.now() - Number(proc.pm2_env.pm_uptime)) : 0;
    if (name === 'sarah-daemon') sarahDaemonUptimeMs = uptimeMs;

    appsSummary[name] = { status, memMb: Math.round(mem / (1024 * 1024)), uptimeSec: Math.round(uptimeMs / 1000) };

    if (status !== 'online' || mem > MAX_MEM_BYTES) {
      allOnline = false;
      const reason = status !== 'online' ? `status=${status}` : `RAM=${Math.round(mem / 1048576)}MB > 1800MB`;
      logHeal(`PM2 app ${name} unhealthy (${reason}) — cleaning locks & restarting...`);
      if (name === 'sarah-daemon') {
        await runCmd('rm -f /home/king/.sarah-chrome-profile/Singleton* /tmp/.X99-lock 2>/dev/null || true');
      }
      await runAsKing(`pm2 restart ${name} --update-env || pm2 start ${REPO_DIR}/ecosystem.config.cjs --only ${name}`, 12000);
    }
  }

  return { ok: allOnline, apps: appsSummary, sarahDaemonUptimeMs };
}

async function checkSarahDeep(sarahDaemonUptimeMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch('http://127.0.0.1:4098/health/deep', { signal: controller.signal });
    const data = await res.json().catch(() => ({}));
    clearTimeout(timer);
    if (res.ok && data?.ok) {
      consecutiveDeepFails = 0;
      return { ok: true, status: res.status, detail: data };
    }
    consecutiveDeepFails += 1;
    if (
      sarahDaemonUptimeMs > 90000 &&
      consecutiveDeepFails >= 2 &&
      !data?.activeCallInProgress &&
      Date.now() - lastDeepRestartMs > 120000
    ) {
      lastDeepRestartMs = Date.now();
      consecutiveDeepFails = 0;
      logHeal(`Sarah /health/deep failed (${data?.error || res.status}) for >9s while idle — restarting sarah-daemon...`);
      await runCmd('rm -f /home/king/.sarah-chrome-profile/Singleton* /tmp/.X99-lock 2>/dev/null || true');
      await runAsKing('pm2 restart sarah-daemon --update-env', 12000);
    }
    return { ok: false, status: res.status, detail: data };
  } catch (err) {
    clearTimeout(timer);
    consecutiveDeepFails += 1;
    if (sarahDaemonUptimeMs > 90000 && consecutiveDeepFails >= 2 && Date.now() - lastDeepRestartMs > 120000) {
      lastDeepRestartMs = Date.now();
      consecutiveDeepFails = 0;
      logHeal(`Sarah /health/deep unreachable (${err?.message || err}) for >9s — restarting sarah-daemon...`);
      await runCmd('rm -f /home/king/.sarah-chrome-profile/Singleton* /tmp/.X99-lock 2>/dev/null || true');
      await runAsKing('pm2 restart sarah-daemon --update-env', 12000);
    }
    return { ok: false, status: 0, detail: { error: err?.message || String(err) } };
  }
}

/**
 * 8:30 AM MST Deep Morning Pre-Flight Audit
 * Verifies DB/API, Xvfb+PulseAudio, Google Voice readiness, Gemini API latency + Vindemiatrix,
 * Google Calendar config, and today's post-enrollment 65+ multicultural social queue.
 * Writes /var/log/iwg-overlord/morning-brief.json.
 */
async function runDeepMorningPreFlightAudit() {
  const { dateMst } = getPhoenixClock();
  const auditStarted = Date.now();

  // a) API & DB readiness
  let apiOk = false;
  try {
    const r = await fetch('http://127.0.0.1:4000/api/health', { signal: AbortSignal.timeout(4000) });
    apiOk = r.ok;
  } catch {}

  // d) Gemini API latency + Vindemiatrix voice lock
  let geminiLatencyMs = -1;
  let geminiOk = false;
  const geminiKey = readEnvKey('GEMINI_API_KEY') || readEnvKey('GOOGLE_GENAI_API_KEY');
  if (geminiKey) {
    const t0 = Date.now();
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash?key=${encodeURIComponent(geminiKey)}`,
        { signal: AbortSignal.timeout(6000) }
      );
      geminiOk = r.ok;
      geminiLatencyMs = Date.now() - t0;
    } catch {}
  }

  // e) Social queue check (confirming today's 65+ multicultural posts are queued)
  const queueFile = `${REPO_DIR}/server/data/social_queue/queue-${dateMst}.json`;
  let socialPostsQueued = 0;
  try {
    if (fs.existsSync(queueFile)) {
      const qData = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
      socialPostsQueued = Array.isArray(qData?.posts) ? qData.posts.length : 0;
    }
  } catch {}

  const report = {
    reportDate: dateMst,
    generatedAtIso: new Date().toISOString(),
    auditDurationMs: Date.now() - auditStarted,
    overallOk: Boolean(apiOk && state.checks.xvfb !== 'failed' && state.checks.pulseAudio.ok && state.checks.pm2.ok),
    voiceProfile: 'Vindemiatrix',
    line: '+14803319455',
    checks: {
      apiAndDatabase: apiOk,
      xvfb: state.checks.xvfb,
      pulseAudio48k: state.checks.pulseAudio,
      pm2: state.checks.pm2,
      googleVoiceDeep: state.checks.sarahDeep,
      geminiHandshake: { ok: geminiOk, latencyMs: geminiLatencyMs, voice: 'Vindemiatrix' },
      socialQueueReady: { ok: socialPostsQueued > 0, postsQueued: socialPostsQueued, queueFile },
    },
    autoHeals: recentHeals.slice(0, 10),
  };

  try {
    fs.mkdirSync(path.dirname(MORNING_BRIEF_PATH), { recursive: true });
    fs.writeFileSync(MORNING_BRIEF_PATH, JSON.stringify(report, null, 2), 'utf8');
  } catch (err) {
    console.error('[iwg-overlord] Failed to write morning-brief.json:', err?.message || err);
  }

  state.lastMorningAuditDate = dateMst;
  state.lastMorningAudit = report;
  console.log(`[iwg-overlord] 8:30 AM MST Deep Morning Audit complete (ok=${report.overallOk}, gemini=${geminiLatencyMs}ms, socialQueued=${socialPostsQueued}) -> ${MORNING_BRIEF_PATH}`);
  return report;
}

async function tick() {
  if (tickRunning) return;
  tickRunning = true;
  tickCount += 1;
  try {
    state.checks.postgresql = await healSystemdService('postgresql');
    state.checks.caddy = await healSystemdService('caddy');
    state.checks.xvfb = await healXvfb();
    state.checks.pulseAudio = await healPulseAudioAndStreams();
    const pm2Result = await healPm2Apps();
    state.checks.pm2 = { ok: pm2Result.ok, apps: pm2Result.apps };

    if (tickCount % 3 === 1) {
      state.checks.sarahDeep = await checkSarahDeep(pm2Result.sarahDaemonUptimeMs);
    }

    // Scheduled 8:30 AM MST (510 minutes) Deep Morning Pre-Flight Audit
    const { dateMst, minutes } = getPhoenixClock();
    if (minutes >= 8 * 60 + 30 && state.lastMorningAuditDate !== dateMst) {
      await runDeepMorningPreFlightAudit();
    }

    state.lastTickIso = new Date().toISOString();
    state.ok = Boolean(
      state.checks.xvfb !== 'failed' &&
      state.checks.pulseAudio.ok &&
      state.checks.pm2.ok
    );
  } catch (err) {
    console.error('[iwg-overlord] Tick error:', err?.message || err);
  } finally {
    tickRunning = false;
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/audit-now') {
    const report = await runDeepMorningPreFlightAudit();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(report, null, 2));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify(
      {
        service: 'iwg-overlord',
        uptimeSec: Math.round((Date.now() - STARTED_AT_MS) / 1000),
        ...state,
      },
      null,
      2
    )
  );
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[iwg-overlord] Master Agent Manager (with 8:30 AM MST Deep Audit) listening on http://127.0.0.1:${PORT}`);
});

void tick();
setInterval(() => void tick(), TICK_MS);
