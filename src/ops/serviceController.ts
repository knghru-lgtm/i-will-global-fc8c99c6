/**
 * IWG MASTER MISSION CONTROL — ONE-TAP SERVICING & SELF-REPAIR CONTROLLER
 * (src/ops/serviceController.ts)
 *
 * Protected by:
 *   1. Admin JWT (`requireAuth` + principal/admin check)
 *   2. `OPS_MASTER_PIN` header verification (constant-time compare)
 *   3. Per-minute sliding-window rate limiter
 *   4. PostgreSQL audit trail (`ops_service_audit_log`)
 *
 * Executes REAL production controls on 35.202.66.108 (zero mock data).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import WebSocket from 'ws';
import { q } from '../../server/src/db/index.ts';
import { OPS_REPO_ROOT } from './telemetryService.ts';
import {
  asRows,
  mintTenantUniversalToken,
} from '../universal-vault/envelopeCrypto.ts';
import { runMultiTenantRefreshCycle } from '../universal-vault/refresherWorker.ts';
import {
  setOutboundShiftDirective,
  triggerMorningReportToWorkCall,
} from '../../server/src/services/sarahMorningShiftEngine.ts';
import { generateAndPublishViralPost } from '../media-engine/publisherPipeline.ts';
import { runDailySeniorPhotoBatch } from '../media-engine/dailySeniorPhotoFeeder.ts';
import { harvestMetaCommentsOnce } from '../media-engine/leadHarvester.ts';
import { pollMetaInsightsSnapshots } from '../media-engine/learner.ts';
import { runCompetitorSpyAndAutoUpgrade } from '../media-engine/competitorSpy.ts';

const execAsync = promisify(exec);
const IS_LINUX = process.platform === 'linux';

const ALLOWED_PM2_TARGETS = new Set([
  'sarah-server',
  'sarah-daemon',
  'erica-daemon',
  'iwg-social-scheduler',
  'all',
]);

const ALLOWED_PM2_COMMANDS = new Set(['restart', 'stop', 'start', 'reload', 'flush_logs']);

const rateLimitBuckets = new Map<string, number[]>();
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_PER_MIN = 30;

function kingExecEnv(): NodeJS.ProcessEnv {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1001;
  return {
    ...process.env,
    HOME: IS_LINUX ? '/home/king' : process.env.HOME,
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`,
    DISPLAY: process.env.DISPLAY || ':99',
  };
}

async function runShell(cmd: string, timeout = 30_000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  if (!IS_LINUX) {
    return {
      ok: false,
      stdout: '',
      stderr: `Linux VM command skipped on ${process.platform}: ${cmd}`,
    };
  }
  try {
    const { stdout, stderr } = await execAsync(cmd, {
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      env: kingExecEnv(),
    });
    return { ok: true, stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() };
  } catch (err: any) {
    return {
      ok: false,
      stdout: String(err?.stdout || '').trim(),
      stderr: String(err?.stderr || err?.message || 'Command failed').trim(),
    };
  }
}

export function ensureOpsMasterPin(): string {
  const fromEnv = String(process.env.OPS_MASTER_PIN || '').trim();
  if (fromEnv.length >= 6) return fromEnv;

  const envPath = path.join(OPS_REPO_ROOT, '.env');
  try {
    if (fs.existsSync(envPath)) {
      const raw = fs.readFileSync(envPath, 'utf8');
      const m = raw.match(/^OPS_MASTER_PIN=["']?([^"'\r\n]+)["']?$/m);
      if (m && m[1].trim().length >= 6) {
        process.env.OPS_MASTER_PIN = m[1].trim();
        return m[1].trim();
      }
    }
  } catch {}

  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let generated = '';
  for (let i = 0; i < 8; i++) {
    generated += alphabet[bytes[i] % alphabet.length];
  }
  process.env.OPS_MASTER_PIN = generated;

  try {
    let raw = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
    const line = `OPS_MASTER_PIN="${generated}"`;
    raw = /^OPS_MASTER_PIN=.*$/m.test(raw)
      ? raw.replace(/^OPS_MASTER_PIN=.*$/m, line)
      : `${raw.trimEnd()}\n${line}\n`;
    fs.writeFileSync(envPath, raw, 'utf8');
    try {
      fs.chmodSync(envPath, 0o600);
    } catch {}
  } catch {}

  return generated;
}

export function verifyOpsPin(suppliedPin: string): boolean {
  const expected = ensureOpsMasterPin();
  const cleanSupplied = String(suppliedPin || '').trim();
  if (!cleanSupplied || cleanSupplied.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(cleanSupplied, 'utf8'), Buffer.from(expected, 'utf8'));
  } catch {
    return false;
  }
}

export function checkOpsRateLimit(actorKey: string): { allowed: boolean; remaining: number } {
  const now = Date.now();
  const prev = (rateLimitBuckets.get(actorKey) || []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  if (prev.length >= RATE_LIMIT_MAX_PER_MIN) {
    rateLimitBuckets.set(actorKey, prev);
    return { allowed: false, remaining: 0 };
  }
  prev.push(now);
  rateLimitBuckets.set(actorKey, prev);
  return { allowed: true, remaining: RATE_LIMIT_MAX_PER_MIN - prev.length };
}

export async function logOpsAudit(entry: {
  actorEmail: string;
  action: string;
  target: string;
  params: Record<string, any>;
  status: 'ok' | 'error';
  resultSummary: string;
  durationMs: number;
}): Promise<void> {
  const id = `ops_${crypto.randomBytes(8).toString('hex')}`;
  try {
    await q(
      `INSERT INTO ops_service_audit_log
       (id, actor_email, action, target, params_json, status, result_summary, duration_ms, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, now())`,
      [
        id,
        entry.actorEmail || 'king@iwillglobal.com',
        entry.action,
        entry.target || 'system',
        JSON.stringify(entry.params || {}),
        entry.status,
        String(entry.resultSummary || '').slice(0, 1000),
        Math.max(0, Math.round(entry.durationMs)),
      ]
    );
  } catch (err: any) {
    console.warn('[OpsAudit] Failed to persist audit log:', err?.message || err);
  }
}

async function captureCdpScreenshot(wsUrl: string): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (val: string | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const timer = setTimeout(() => done(null), 6000);
    try {
      const ws = new WebSocket(wsUrl);
      ws.on('open', () => {
        ws.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot', params: { format: 'png' } }));
      });
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw));
          if (msg.id === 1 && msg.result?.data) {
            clearTimeout(timer);
            ws.close();
            done(`data:image/png;base64,${msg.result.data}`);
          }
        } catch {}
      });
      ws.on('error', () => {
        clearTimeout(timer);
        done(null);
      });
    } catch {
      clearTimeout(timer);
      done(null);
    }
  });
}

async function handleCaptureBrowserSpy(target: string): Promise<any> {
  const agent = target === 'erica' || target === 'erica-daemon' ? 'erica' : 'sarah';
  const cdpPort = agent === 'erica' ? 9223 : 9222;
  let url = 'unknown';
  let title = 'unknown';
  let authState = 'unknown';
  let screenshotDataUri: string | null = null;
  let method = 'none';

  // 1. Try live Chrome DevTools Protocol tab inspection & screenshot
  try {
    const res = await fetch(`http://127.0.0.1:${cdpPort}/json`, { signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      const tabs: any[] = await res.json();
      const gvTab =
        tabs.find((t) => typeof t.url === 'string' && t.url.includes('voice.google.com')) ||
        tabs.find((t) => t.type === 'page') ||
        tabs[0];
      if (gvTab) {
        url = String(gvTab.url || 'about:blank');
        title = String(gvTab.title || 'Chromium');
        authState = url.includes('accounts.google.com')
          ? 'LOGIN_REQUIRED'
          : url.includes('voice.google.com')
          ? 'AUTHENTICATED'
          : 'OTHER_PAGE';
        if (gvTab.webSocketDebuggerUrl) {
          screenshotDataUri = await captureCdpScreenshot(gvTab.webSocketDebuggerUrl);
          if (screenshotDataUri) method = 'cdp_screenshot';
        }
      }
    }
  } catch {}

  // 2. Fallback to Sarah deep health metadata + Xvfb :99 framebuffer capture
  if (url === 'unknown' && agent === 'sarah') {
    try {
      const deep = await fetch('http://127.0.0.1:4098/health/deep', { signal: AbortSignal.timeout(2500) }).then((r) =>
        r.json()
      );
      url = String(deep?.url || deep?.currentUrl || url);
      authState = deep?.authenticated === true ? 'AUTHENTICATED' : deep?.authenticated === false ? 'LOGIN_REQUIRED' : authState;
    } catch {}
  }

  if (!screenshotDataUri && IS_LINUX) {
    const outFile = `/tmp/ops-browser-spy-${agent}.png`;
    const grab = await runShell(
      `ffmpeg -y -loglevel error -f x11grab -video_size 1280x800 -i :99 -vframes 1 "${outFile}" 2>/dev/null || import -display :99 -window root "${outFile}" 2>/dev/null`,
      8000
    );
    if (grab.ok && fs.existsSync(outFile)) {
      const buf = fs.readFileSync(outFile);
      if (buf.length > 100) {
        screenshotDataUri = `data:image/png;base64,${buf.toString('base64')}`;
        method = 'xvfb_x11grab';
      }
    } else if (fs.existsSync('/tmp/gv-live-status.png')) {
      const buf = fs.readFileSync('/tmp/gv-live-status.png');
      if (buf.length > 100) {
        screenshotDataUri = `data:image/png;base64,${buf.toString('base64')}`;
        method = 'cached_gv_status_png';
      }
    }
  }

  return {
    ok: true,
    agent,
    cdpPort,
    url,
    title,
    authState,
    method,
    hasScreenshot: Boolean(screenshotDataUri),
    screenshotDataUri,
    capturedAt: new Date().toISOString(),
  };
}

async function handleHealPulseAudioNow(): Promise<any> {
  if (!IS_LINUX) {
    return { ok: false, message: 'PulseAudio healing runs on the Linux production VM (35.202.66.108).' };
  }
  const script = [
    'pactl list short sinks | grep -q gv_speaker || pactl load-module module-null-sink sink_name=gv_speaker sink_properties=device.description=GV_Speaker rate=48000 channels=1 format=s16le',
    'pactl list short sinks | grep -q gv_mic_sink || pactl load-module module-null-sink sink_name=gv_mic_sink sink_properties=device.description=GV_Mic_Sink rate=48000 channels=1 format=s16le',
    'pactl list short sources | grep -q sarah_virtual_mic || pactl load-module module-remap-source master=gv_mic_sink.monitor source_name=sarah_virtual_mic source_properties=device.description=Sarah_Virtual_Mic rate=48000 channels=1 format=s16le',
    'for idx in $(pactl list short sink-inputs 2>/dev/null | awk \'{print $1}\'); do pactl move-sink-input "$idx" gv_speaker 2>/dev/null || true; done',
    'for idx in $(pactl list short source-outputs 2>/dev/null | awk \'{print $1}\'); do pactl move-source-output "$idx" sarah_virtual_mic 2>/dev/null || true; done',
  ].join('; ');

  const res = await runShell(script, 15_000);
  const sinks = await runShell('pactl list short sinks 2>/dev/null');
  const sources = await runShell('pactl list short sources 2>/dev/null');
  return {
    ok:
      sinks.stdout.includes('gv_speaker') &&
      sinks.stdout.includes('gv_mic_sink') &&
      sources.stdout.includes('sarah_virtual_mic'),
    healed: true,
    sinks: sinks.stdout.split(/\r?\n/).filter(Boolean),
    sources: sources.stdout.split(/\r?\n/).filter(Boolean),
    stderr: res.stderr || undefined,
  };
}

async function handleHardResetVoiceBrowser(target: string, force: boolean): Promise<any> {
  const daemon = target === 'erica-daemon' || target === 'erica' ? 'erica-daemon' : 'sarah-daemon';
  if (!force && daemon === 'sarah-daemon') {
    try {
      const deep = await fetch('http://127.0.0.1:4098/health/deep', { signal: AbortSignal.timeout(2500) }).then((r) =>
        r.json()
      );
      if (deep?.inCall || deep?.activeCall || deep?.callState === 'ACTIVE') {
        return {
          ok: false,
          blocked: true,
          error: 'Sarah is currently on an active call. Pass force=true to override.',
        };
      }
    } catch {}
  }

  const profileGlob =
    daemon === 'erica-daemon'
      ? '/home/king/sarah-server/erica-gv-profile'
      : '/home/king/sarah-server/sarah-gv-profile';

  const cmd = [
    `pkill -9 -f "${profileGlob}" 2>/dev/null || true`,
    `rm -f "${profileGlob}/SingletonLock" "${profileGlob}/SingletonCookie" "${profileGlob}/SingletonSocket" /tmp/.org.chromium.Chromium.* 2>/dev/null || true`,
    'pgrep -f "Xvfb :99" >/dev/null || (Xvfb :99 -screen 0 1280x800x24 -ac >/tmp/xvfb99.log 2>&1 &)',
    `pm2 restart ${daemon} --update-env && pm2 save`,
  ].join('; ');

  const res = await runShell(cmd, 25_000);
  return {
    ok: res.ok,
    daemon,
    profileGlob,
    stdout: res.stdout.slice(0, 1500),
    stderr: res.stderr.slice(0, 1000) || undefined,
  };
}

export async function executeOpsAction(input: {
  action: string;
  target?: string;
  params?: Record<string, any>;
  actorEmail?: string;
}): Promise<any> {
  const startedAt = Date.now();
  const action = String(input.action || '').trim();
  const target = String(input.target || 'system').trim();
  const params = input.params || {};
  const actorEmail = input.actorEmail || 'king@iwillglobal.com';

  let result: any;
  let status: 'ok' | 'error' = 'ok';

  try {
    switch (action) {
      case 'pm2_control': {
        const command = String(params.command || 'restart').trim();
        if (!ALLOWED_PM2_TARGETS.has(target)) {
          throw new Error(`Unsupported PM2 target "${target}"`);
        }
        if (!ALLOWED_PM2_COMMANDS.has(command)) {
          throw new Error(`Unsupported PM2 command "${command}"`);
        }
        const cmd =
          command === 'flush_logs'
            ? `pm2 flush ${target}`
            : `pm2 ${command} ${target} --update-env && pm2 save`;
        const out = await runShell(cmd, 25_000);
        result = { ok: out.ok, target, command, stdout: out.stdout.slice(0, 1500), stderr: out.stderr.slice(0, 800) };
        if (!out.ok) status = 'error';
        break;
      }

      case 'hard_reset_voice_browser': {
        result = await handleHardResetVoiceBrowser(target, Boolean(params.force));
        if (!result.ok) status = 'error';
        break;
      }

      case 'heal_pulseaudio_now': {
        result = await handleHealPulseAudioNow();
        if (!result.ok) status = 'error';
        break;
      }

      case 'capture_browser_spy': {
        result = await handleCaptureBrowserSpy(target);
        if (!result.ok) status = 'error';
        break;
      }

      case 'outbound_dialer_control': {
        const sub = String(params.command || target || 'pause').trim();
        if (sub === 'trigger_morning_brief_call') {
          result = await triggerMorningReportToWorkCall(1);
        } else if (sub === 'pause') {
          const directive = await setOutboundShiftDirective({ paused: true });
          result = { ok: true, command: 'pause', directive };
        } else if (sub === 'resume' || sub === 'start_now') {
          const directive = await setOutboundShiftDirective({
            paused: false,
            shift_approved: true,
            ...(sub === 'start_now' ? { start_time_mst: '09:00' } : {}),
          });
          result = { ok: true, command: sub, directive };
        } else {
          throw new Error(`Unsupported outbound_dialer_control command "${sub}"`);
        }
        break;
      }

      case 'social_engine_control': {
        const sub = String(params.command || target || 'poll_comments_now').trim();
        if (sub === 'publish_now') {
          result = { ok: true, command: sub, data: await generateAndPublishViralPost({ dryRun: false }) };
        } else if (sub === 'generate_65plus_photos') {
          result = { ok: true, command: sub, data: await runDailySeniorPhotoBatch({ forceRegenerate: true }) };
        } else if (sub === 'poll_comments_now') {
          result = { ok: true, command: sub, data: await harvestMetaCommentsOnce() };
        } else if (sub === 'retry_failed') {
          result = { ok: true, command: sub, data: await pollMetaInsightsSnapshots() };
        } else if (sub === 'run_competitor_spy') {
          result = { ok: true, command: sub, data: await runCompetitorSpyAndAutoUpgrade({ upgradeQueuedPosts: true, maxQueueUpgrades: 2 }) };
        } else {
          throw new Error(`Unsupported social_engine_control command "${sub}"`);
        }
        break;
      }

      case 'vault_control': {
        const sub = String(params.command || target || 'refresh_all_oauth').trim();
        if (sub === 'refresh_all_oauth') {
          result = { ok: true, command: sub, data: await runMultiTenantRefreshCycle() };
        } else if (sub === 'clear_key_cooldowns') {
          await q("UPDATE vault_upstream_key_pool SET cooldown_until = NULL, status = 'healthy' WHERE status != 'disabled'");
          const rows = asRows(await q('SELECT id, provider, label, status FROM vault_upstream_key_pool'));
          result = { ok: true, command: sub, cleared: rows.length, keys: rows };
        } else if (sub === 'mint_eternal_token') {
          const label = String(params.label || `ops-agent-${Date.now().toString(36)}`).trim();
          const minted = await mintTenantUniversalToken({
            tenantId: 'tenant_0_iwg_internal',
            label,
            environment: 'iwg_inf',
            allowedProviders: ['*'],
            allowedMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
            isEternal: true,
            unlimitedQuota: true,
            rateLimitPerMin: null,
            rotateIfExists: true,
          });
          result = {
            ok: true,
            command: sub,
            label,
            tokenPrefix: minted.record?.token_prefix,
            rawToken: minted.rawToken,
            isEternal: true,
          };
        } else {
          throw new Error(`Unsupported vault_control command "${sub}"`);
        }
        break;
      }

      case 'one_click_deploy_and_backup': {
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        const cmd = [
          'mkdir -p /home/king/backups',
          `tar -czf /home/king/backups/iwg-pg-${ts}.tar.gz -C /home/king/sarah-server server/data/pg 2>/dev/null || true`,
          'cd /home/king/sarah-server',
          'git pull --ff-only origin main',
          'npm run build:api',
          'pm2 reload sarah-server --update-env && pm2 save',
        ].join(' && ');
        const out = await runShell(cmd, 90_000);
        result = {
          ok: out.ok,
          backupFile: `/home/king/backups/iwg-pg-${ts}.tar.gz`,
          stdout: out.stdout.slice(-2000),
          stderr: out.stderr.slice(-1000) || undefined,
        };
        if (!out.ok) status = 'error';
        break;
      }

      case 'run_overlord_sweep': {
        const resp = await fetch('http://127.0.0.1:4999/audit-now', {
          method: 'POST',
          signal: AbortSignal.timeout(15_000),
        });
        const data = await resp.json().catch(() => ({ ok: resp.ok }));
        result = { ok: resp.ok, overlord: data };
        if (!resp.ok) status = 'error';
        break;
      }

      default:
        throw new Error(`Unknown ops action "${action}"`);
    }
  } catch (err: any) {
    status = 'error';
    result = { ok: false, error: err?.message || String(err) };
  }

  const durationMs = Date.now() - startedAt;
  await logOpsAudit({
    actorEmail,
    action,
    target,
    params,
    status,
    resultSummary:
      result?.error ||
      result?.message ||
      (result?.ok ? `Completed ${action} on ${target}` : `Failed ${action} on ${target}`),
    durationMs,
  });

  return { ...result, action, target, durationMs };
}
