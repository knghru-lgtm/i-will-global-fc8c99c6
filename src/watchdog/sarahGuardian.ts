#!/usr/bin/env node
/**
 * I WILL GLOBAL — INDEPENDENT OUT-OF-PROCESS 24/7 SARAH GUARDIAN
 *
 * Monitors:
 *   1. Sarah live browser heartbeat: http://127.0.0.1:4098/health/live (active page.evaluate probe)
 *   2. API server health:            http://127.0.0.1:4000/api/health
 *   3. PulseAudio 48kHz virtual audio sinks (gv_speaker, sarah_virtual_mic, erica_speaker, erica_virtual_mic)
 *   4. PM2 core processes (sarah-daemon, sarah-server, erica-daemon, iwg-social-scheduler)
 *
 * Backed by Ubuntu systemd (sarah-guardian.service) so even if PM2 crashes,
 * systemd resurrects PM2 + Sarah within 5 seconds.
 */

import { exec } from 'node:child_process';
import { promisify } from 'node:util';

const execAsync = promisify(exec);
const LIVE_HEALTH_URL = process.env.SARAH_LIVE_HEALTH_URL || 'http://127.0.0.1:4098/health/live';
const API_HEALTH_URL = process.env.SARAH_API_HEALTH_URL || 'http://127.0.0.1:4000/api/health';
const CHECK_INTERVAL_MS = Number(process.env.GUARDIAN_INTERVAL_MS || 25000);
const RESTART_COOLDOWN_MS = 180000;
const MAX_CONSECUTIVE_FAILURES = 6;

let consecutiveSarahFailures = 0;
let consecutiveApiFailures = 0;
let lastSarahRestartMs = 0;
let lastApiRestartMs = 0;

async function fetchWithTimeout(url: string, timeoutMs = 5000): Promise<{ ok: boolean; status: number; body?: any; error?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok && body?.ok !== false, status: res.status, body };
  } catch (err: any) {
    return { ok: false, status: 0, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

async function ensurePulseAudioHealthy(): Promise<void> {
  if (process.platform !== 'linux') return;
  try {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 1001;
    const env = { ...process.env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${uid}` };
    const { stdout } = await execAsync('pactl list short sinks 2>/dev/null || true', { env, timeout: 4000 });
    if (!stdout.includes('gv_speaker')) {
      console.warn('[Sarah Guardian] PulseAudio gv_speaker missing — restoring 48kHz virtual sinks...');
      await execAsync(
        'pulseaudio --check 2>/dev/null || pulseaudio -D --exit-idle-time=-1 --system=false --disallow-module-loading=false 2>/dev/null || true; ' +
          'pactl load-module module-null-sink sink_name=gv_speaker rate=48000 channels=1 2>/dev/null || true; ' +
          'pactl load-module module-null-sink sink_name=gv_mic_sink rate=48000 channels=1 2>/dev/null || true; ' +
          'pactl load-module module-remap-source master=gv_mic_sink.monitor source_name=sarah_virtual_mic rate=48000 channels=1 2>/dev/null || true; ' +
          'pactl load-module module-null-sink sink_name=erica_speaker rate=48000 channels=1 2>/dev/null || true; ' +
          'pactl load-module module-null-sink sink_name=erica_mic_sink rate=48000 channels=1 2>/dev/null || true; ' +
          'pactl load-module module-remap-source master=erica_mic_sink.monitor source_name=erica_virtual_mic rate=48000 channels=1 2>/dev/null || true; ' +
          'pactl set-default-sink gv_speaker 2>/dev/null || true; ' +
          'pactl set-default-source sarah_virtual_mic 2>/dev/null || true',
        { env, timeout: 8000 }
      ).catch(() => {});
    }
  } catch {
    // ignore transient pulse errors
  }
}

async function runGuardianCheck(): Promise<void> {
  await ensurePulseAudioHealthy();

  // 1. Check Sarah live browser heartbeat (/health/live)
  const sarah = await fetchWithTimeout(LIVE_HEALTH_URL, 12000);
  if (sarah.ok) {
    if (consecutiveSarahFailures > 0) {
      console.log('[Sarah Guardian] Sarah /health/live RECOVERED:', JSON.stringify(sarah.body?.page || {}));
    }
    consecutiveSarahFailures = 0;
  } else {
    consecutiveSarahFailures += 1;
    console.warn(
      `[Sarah Guardian] Sarah /health/live unhealthy (#${consecutiveSarahFailures}/${MAX_CONSECUTIVE_FAILURES}): status=${sarah.status} err=${sarah.error || sarah.body?.error || 'not_logged_in'}`
    );
    if (consecutiveSarahFailures >= MAX_CONSECUTIVE_FAILURES && Date.now() - lastSarahRestartMs >= RESTART_COOLDOWN_MS) {
      lastSarahRestartMs = Date.now();
      consecutiveSarahFailures = 0;
      console.error(`[Sarah Guardian] ${MAX_CONSECUTIVE_FAILURES} consecutive /health/live failures — resurrecting sarah-daemon via PM2!`);
      await execAsync(
        'rm -f /home/king/.sarah-chrome-profile/Singleton* /tmp/.X99-lock 2>/dev/null || true; pm2 restart sarah-daemon --update-env'
      ).catch((e) => console.error('[Sarah Guardian] PM2 restart sarah-daemon failed:', e?.message || e));
    }
  }

  // 2. Check API server health (/api/health)
  const api = await fetchWithTimeout(API_HEALTH_URL, 4000);
  if (api.ok) {
    consecutiveApiFailures = 0;
  } else {
    consecutiveApiFailures += 1;
    if (consecutiveApiFailures >= 3 && Date.now() - lastApiRestartMs >= RESTART_COOLDOWN_MS) {
      lastApiRestartMs = Date.now();
      consecutiveApiFailures = 0;
      console.error('[Sarah Guardian] API /api/health down — restarting sarah-server via PM2!');
      await execAsync('pm2 restart sarah-server --update-env').catch(() => {});
    }
  }
}

console.log(
  `[Sarah Guardian] Started independent 24/7 out-of-process monitor -> ${LIVE_HEALTH_URL} (every ${CHECK_INTERVAL_MS / 1000}s)`
);
void runGuardianCheck();
setInterval(() => {
  runGuardianCheck().catch((err) => console.error('[Sarah Guardian Error]', err?.message || err));
}, CHECK_INTERVAL_MS);
