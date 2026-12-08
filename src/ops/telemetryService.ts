/**
 * IWG MASTER MISSION CONTROL — REAL-TIME SYSTEM TELEMETRY & HEALTH AGGREGATOR
 * (src/ops/telemetryService.ts)
 *
 * Reads LIVE production state directly from:
 *   - Host OS (CPU load, RAM MB, Disk %, uptime, Xvfb :99, systemd caddy/postgresql/iwg-overlord)
 *   - iwg-overlord HTTP health API (http://127.0.0.1:4999/)
 *   - PM2 live process roster (`pm2 jlist`)
 *   - PulseAudio 48kHz topology (`pactl list short sinks/sources/sink-inputs/source-outputs`)
 *   - Sarah browser deep health (`http://127.0.0.1:4098/health/deep`)
 *   - PostgreSQL live counts (calls, appointments, social posts, eternal tokens, upstream key pool)
 */

import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { q } from '../../server/src/db/index.ts';
import { asRows } from '../universal-vault/envelopeCrypto.ts';

const execAsync = promisify(exec);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const OPS_REPO_ROOT =
  path.basename(__dirname) === 'api'
    ? path.resolve(__dirname, '..')
    : path.resolve(__dirname, '..', '..');

const IS_LINUX = process.platform === 'linux';

function kingExecEnv(): NodeJS.ProcessEnv {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1001;
  return {
    ...process.env,
    HOME: IS_LINUX ? '/home/king' : process.env.HOME,
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`,
  };
}

async function safeExec(cmd: string, timeout = 4000): Promise<{ ok: boolean; stdout: string }> {
  if (!IS_LINUX) return { ok: false, stdout: '' };
  try {
    const { stdout } = await execAsync(cmd, { timeout, env: kingExecEnv() });
    return { ok: true, stdout: stdout.trim() };
  } catch (err: any) {
    return { ok: false, stdout: String(err?.stdout || '').trim() };
  }
}

function getTodayDateMst(): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Phoenix',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value || '2026';
  const m = parts.find((p) => p.type === 'month')?.value || '12';
  const d = parts.find((p) => p.type === 'day')?.value || '07';
  return `${y}-${m}-${d}`;
}

export async function collectMissionControlTelemetry(): Promise<any> {
  const startedAt = Date.now();
  const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
  const freeMemMb = Math.round(os.freemem() / (1024 * 1024));
  const usedMemMb = totalMemMb - freeMemMb;
  const cpuCount = Math.max(1, os.cpus().length);
  const load1m = os.loadavg()[0] || 0;
  const cpuLoadPct = Math.min(100, Math.round((load1m / cpuCount) * 100));

  // Run host/service probes in parallel for fast <300ms telemetry response
  const [
    diskRes,
    xvfbRes,
    caddyRes,
    pgSysRes,
    overlordSysRes,
    pm2Res,
    sinksRes,
    sourcesRes,
    sinkInputsRes,
    sourceOutputsRes,
    overlordHttp,
    sarahDeepHttp,
  ] = await Promise.all([
    safeExec("df -P / | awk 'NR==2 {print $5}'"),
    safeExec('pgrep -f "Xvfb :99"'),
    safeExec('systemctl is-active caddy'),
    safeExec('systemctl is-active postgresql'),
    safeExec('systemctl is-active iwg-overlord'),
    safeExec('pm2 jlist', 5000),
    safeExec('pactl list short sinks 2>/dev/null'),
    safeExec('pactl list short sources 2>/dev/null'),
    safeExec('pactl list short sink-inputs 2>/dev/null'),
    safeExec('pactl list short source-outputs 2>/dev/null'),
    fetch('http://127.0.0.1:4999/', { signal: AbortSignal.timeout(2500) })
      .then((r) => r.json())
      .catch(() => null),
    fetch('http://127.0.0.1:4098/health/deep', { signal: AbortSignal.timeout(2500) })
      .then((r) => r.json())
      .catch(() => null),
  ]);

  const diskUsagePct = Number(String(diskRes.stdout || '0').replace(/[^0-9]/g, '')) || 0;

  // Parse PM2 roster
  let pm2Apps: any[] = [];
  try {
    const parsed = JSON.parse(pm2Res.stdout || '[]');
    if (Array.isArray(parsed)) {
      pm2Apps = parsed.map((p: any) => ({
        id: p.pm_id,
        name: p.name,
        status: p.pm2_env?.status || 'unknown',
        pid: p.pid || 0,
        restarts: Number(p.pm2_env?.restart_time || 0),
        uptimeSec: p.pm2_env?.pm_uptime ? Math.max(0, Math.round((Date.now() - Number(p.pm2_env.pm_uptime)) / 1000)) : 0,
        cpuPct: Number(p.monit?.cpu || 0),
        memMb: Math.round(Number(p.monit?.memory || 0) / (1024 * 1024)),
      }));
    }
  } catch {}

  // PulseAudio 48kHz diagnostics
  const sinks = sinksRes.stdout ? sinksRes.stdout.split(/\r?\n/).filter(Boolean) : [];
  const sources = sourcesRes.stdout ? sourcesRes.stdout.split(/\r?\n/).filter(Boolean) : [];
  const sinkInputs = sinkInputsRes.stdout ? sinkInputsRes.stdout.split(/\r?\n/).filter(Boolean) : [];
  const sourceOutputs = sourceOutputsRes.stdout ? sourceOutputsRes.stdout.split(/\r?\n/).filter(Boolean) : [];

  const pulseAudio = {
    gv_speaker: sinks.some((l) => /\bgv_speaker\b/.test(l)),
    gv_mic_sink: sinks.some((l) => /\bgv_mic_sink\b/.test(l)),
    sarah_virtual_mic: sources.some((l) => /\bsarah_virtual_mic\b/.test(l)),
    activeSinkInputs: sinkInputs.length,
    activeSourceOutputs: sourceOutputs.length,
    ok:
      sinks.some((l) => /\bgv_speaker\b/.test(l)) &&
      sinks.some((l) => /\bgv_mic_sink\b/.test(l)) &&
      sources.some((l) => /\bsarah_virtual_mic\b/.test(l)),
  };

  // Database live stats (calls, appointments, social, eternal tokens, key pool)
  const todayMst = getTodayDateMst();
  const [
    callsToday,
    apptsToday,
    socialPostsToday,
    eternalTokensRes,
    keyPoolRes,
    shiftDirectiveRes,
    dailyPhotosRes,
    recentAuditsRes,
  ] = await Promise.all([
    q("SELECT COUNT(*)::int AS cnt FROM activities WHERE type = 'call' AND created_at >= date_trunc('day', now())").catch(() => [{ cnt: 0 }]),
    q("SELECT COUNT(*)::int AS cnt FROM activities WHERE type = 'appointment' AND created_at >= date_trunc('day', now())").catch(() => [{ cnt: 0 }]),
    q("SELECT COUNT(*)::int AS cnt FROM social_campaigns_posts WHERE created_at >= date_trunc('day', now())").catch(() => [{ cnt: 0 }]),
    q("SELECT label, token_prefix, is_eternal, unlimited_quota FROM vault_universal_tokens WHERE active = TRUE ORDER BY created_at DESC LIMIT 15").catch(() => []),
    q("SELECT id, provider, label, rpm_limit, total_calls, failover_count, status FROM vault_upstream_key_pool ORDER BY provider, priority").catch(() => []),
    q('SELECT * FROM sarah_shift_directives WHERE shift_date = $1 LIMIT 1', [todayMst]).catch(() => []),
    q('SELECT COUNT(*)::int AS cnt FROM iwg_generated_media_assets WHERE created_date = $1', [todayMst]).catch(() => [{ cnt: 0 }]),
    q('SELECT * FROM ops_service_audit_log ORDER BY created_at DESC LIMIT 20').catch(() => []),
  ]);

  // Read today's social queue file
  let queuedToday = 0;
  let publishedFbToday = 0;
  let publishedIgToday = 0;
  try {
    const qFile = path.join(OPS_REPO_ROOT, 'server', 'data', 'social_queue', `queue-${todayMst}.json`);
    if (fs.existsSync(qFile)) {
      const qData = JSON.parse(fs.readFileSync(qFile, 'utf8'));
      const list = Array.isArray(qData?.posts) ? qData.posts : [];
      queuedToday = list.length;
      publishedFbToday = list.filter((p: any) => p.facebook_post_id || p.status === 'published').length;
      publishedIgToday = list.filter((p: any) => p.instagram_media_id || p.status === 'published').length;
    }
  } catch {}

  const allCoreOnline =
    pm2Apps.length === 0 ||
    ['sarah-server', 'iwg-social-scheduler'].every((n) => pm2Apps.some((a) => a.name === n && a.status === 'online'));

  const globalStatus =
    allCoreOnline && (!IS_LINUX || (pulseAudio.ok && overlordSysRes.stdout === 'active'))
      ? 'ALL SYSTEMS NOMINAL'
      : 'AUTO-HEALING';

  return {
    ok: true,
    timestamp: new Date().toISOString(),
    todayMst,
    collectionMs: Date.now() - startedAt,
    globalStatus,
    host: {
      hostname: os.hostname(),
      platform: process.platform,
      uptimeSec: Math.round(os.uptime()),
      cpuLoadPct,
      loadAvg1m: Number(load1m.toFixed(2)),
      ramUsedMb: usedMemMb,
      ramFreeMb: freeMemMb,
      ramTotalMb: totalMemMb,
      ramUsedPct: Math.round((usedMemMb / Math.max(1, totalMemMb)) * 100),
      diskUsagePct,
      xvfb99: IS_LINUX ? (xvfbRes.ok && Boolean(xvfbRes.stdout) ? 'active' : 'stopped') : 'n/a',
      caddy: IS_LINUX ? caddyRes.stdout || 'unknown' : 'n/a',
      postgresql: IS_LINUX ? pgSysRes.stdout || 'embedded-pglite' : 'embedded-pglite',
      iwgOverlordService: IS_LINUX ? overlordSysRes.stdout || 'unknown' : 'n/a',
    },
    overlord: overlordHttp,
    pm2Apps,
    voiceAndAudio: {
      sarahLine: '(480) 331-9455',
      ericaLine: '(602) 456-9681',
      sarahVoiceLock: 'Vindemiatrix',
      ericaVoiceLock: 'Despina',
      pulseAudio,
      sarahDeep: sarahDeepHttp,
      callsToday: Number(asRows(callsToday)[0]?.cnt || 0),
      appointmentsToday: Number(asRows(apptsToday)[0]?.cnt || 0),
      shiftDirective: asRows(shiftDirectiveRes)[0] || {
        shift_date: todayMst,
        shift_approved: true,
        paused: false,
        start_time_mst: '09:30',
      },
    },
    mediaAndVault: {
      facebookPageId: '107201877374484',
      instagramAccountId: '17841422862447554',
      queuedToday,
      publishedFbToday,
      publishedIgToday,
      socialPostsDbToday: Number(asRows(socialPostsToday)[0]?.cnt || 0),
      daily65PlusPhotosToday: Number(asRows(dailyPhotosRes)[0]?.cnt || 0),
      eternalTokens: asRows(eternalTokensRes),
      keyPool: asRows(keyPoolRes),
    },
    recentAudits: asRows(recentAuditsRes),
  };
}
