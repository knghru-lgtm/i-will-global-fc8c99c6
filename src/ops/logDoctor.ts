/**
 * IWG MASTER MISSION CONTROL — LIVE LOG STREAMER & AI INSTANT FIX ASSISTANT
 * (src/ops/logDoctor.ts)
 *
 * Streams real production logs from PM2, systemd (`journalctl`), and PostgreSQL,
 * and runs `gemini-2.5-flash` root-cause diagnosis with optional 1-click safe auto-remediation.
 */

import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { collectMissionControlTelemetry } from './telemetryService.ts';
import { executeOpsAction } from './serviceController.ts';

const execAsync = promisify(exec);
const IS_LINUX = process.platform === 'linux';

const ALLOWED_LOG_SERVICES = new Set([
  'sarah-server',
  'sarah-daemon',
  'erica-daemon',
  'iwg-social-scheduler',
  'iwg-overlord',
  'caddy',
  'postgresql',
]);

const SAFE_AUTO_FIX_ACTIONS = new Set([
  'heal_pulseaudio_now',
  'hard_reset_voice_browser',
  'vault_control',
  'pm2_control',
  'run_overlord_sweep',
]);

function tailFileLines(filePath: string, maxLines: number): string {
  try {
    if (!fs.existsSync(filePath)) return '';
    const stat = fs.statSync(filePath);
    const readBytes = Math.min(stat.size, 128 * 1024);
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(readBytes);
    fs.readSync(fd, buf, 0, readBytes, Math.max(0, stat.size - readBytes));
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split(/\r?\n/);
    return lines.slice(-maxLines).join('\n').trim();
  } catch {
    return '';
  }
}

function findLatestPm2Log(service: string, stream: 'out' | 'error'): string | null {
  const dir = '/home/king/.pm2/logs';
  try {
    if (!fs.existsSync(dir)) return null;
    const prefix = `${service}-${stream}`;
    const matches = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith(prefix) && f.endsWith('.log'))
      .map((f) => {
        const full = path.join(dir, f);
        return { full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
    return matches[0]?.full || null;
  } catch {
    return null;
  }
}

export async function getServiceLogs(service: string, requestedLines = 150): Promise<{
  ok: boolean;
  service: string;
  lines: number;
  stdout: string;
  stderr: string;
  combined: string;
  source: string;
}> {
  const cleanService = String(service || '').trim();
  if (!ALLOWED_LOG_SERVICES.has(cleanService)) {
    throw new Error(`Unsupported log service "${cleanService}"`);
  }
  const lines = Math.max(10, Math.min(500, Number(requestedLines) || 150));

  if (!IS_LINUX) {
    return {
      ok: true,
      service: cleanService,
      lines,
      stdout: `[Local dev ${process.platform}] Live PM2/journalctl logs stream on production VM 35.202.66.108.`,
      stderr: '',
      combined: `[Local dev ${process.platform}] Live PM2/journalctl logs stream on production VM 35.202.66.108.`,
      source: 'local-dev',
    };
  }

  if (cleanService === 'iwg-overlord' || cleanService === 'caddy' || cleanService === 'postgresql') {
    try {
      const { stdout } = await execAsync(`journalctl -u ${cleanService} -n ${lines} --no-pager 2>&1`, {
        timeout: 6000,
        maxBuffer: 4 * 1024 * 1024,
      });
      const text = String(stdout || '').trim();
      return {
        ok: true,
        service: cleanService,
        lines,
        stdout: text,
        stderr: '',
        combined: text,
        source: `journalctl:${cleanService}`,
      };
    } catch (err: any) {
      const fallback = String(err?.stdout || err?.stderr || err?.message || 'journalctl unavailable').trim();
      return {
        ok: true,
        service: cleanService,
        lines,
        stdout: fallback,
        stderr: '',
        combined: fallback,
        source: `journalctl:${cleanService}`,
      };
    }
  }

  // PM2 logs
  const outPath = findLatestPm2Log(cleanService, 'out');
  const errPath = findLatestPm2Log(cleanService, 'error');
  const stdout = outPath ? tailFileLines(outPath, lines) : '';
  const stderr = errPath ? tailFileLines(errPath, Math.min(lines, 100)) : '';
  const combined = [
    stdout ? `=== STDOUT (${path.basename(outPath || '')}) ===\n${stdout}` : '',
    stderr ? `=== STDERR (${path.basename(errPath || '')}) ===\n${stderr}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    ok: true,
    service: cleanService,
    lines,
    stdout,
    stderr,
    combined: combined || '(No recent log lines found)',
    source: 'pm2-logs',
  };
}

export async function diagnoseAndAutoFixService(params: {
  service: string;
  autoFix?: boolean;
  actorEmail?: string;
}): Promise<any> {
  const logs = await getServiceLogs(params.service, 100);
  const telemetry = await collectMissionControlTelemetry();

  const geminiKey = String(process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY || '').trim();

  let diagnosis = {
    severity: 'info',
    rootCause: 'No critical errors detected in the last 100 log lines.',
    plainEnglishSummary: `${params.service} appears operational based on recent logs and live telemetry.`,
    recommendedAction: 'none',
    recommendedTarget: params.service,
    recommendedParams: {} as Record<string, any>,
  };

  if (geminiKey) {
    try {
      const prompt = `You are the Senior SRE AI Doctor for I Will Global (100% Google Cloud VM + Google Voice + PM2 + 48kHz PulseAudio).
Analyze the last 100 lines of logs and live telemetry for service "${params.service}".

LIVE TELEMETRY SUMMARY:
- globalStatus: ${telemetry.globalStatus}
- RAM: ${telemetry.host.ramUsedMb}/${telemetry.host.ramTotalMb} MB (${telemetry.host.ramUsedPct}%)
- PulseAudio OK: ${telemetry.voiceAndAudio.pulseAudio.ok}
- PM2 Roster: ${JSON.stringify(telemetry.pm2Apps)}

RECENT LOGS (${params.service}):
${logs.combined.slice(-8000)}

Return STRICT JSON ONLY with these exact keys:
{
  "severity": "healthy" | "warning" | "critical",
  "rootCause": "concise technical root cause",
  "plainEnglishSummary": "1-2 clear sentences explaining the state and fix",
  "recommendedAction": "none" | "heal_pulseaudio_now" | "hard_reset_voice_browser" | "vault_control" | "pm2_control" | "run_overlord_sweep",
  "recommendedTarget": "${params.service}",
  "recommendedParams": {}
}`;

      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(
          geminiKey
        )}`,
        {
          method: 'POST',
          signal: AbortSignal.timeout(15_000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
          }),
        }
      );
      const json: any = await resp.json().catch(() => ({}));
      const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (resp.ok && rawText) {
        const parsed = JSON.parse(rawText);
        diagnosis = {
          severity: String(parsed.severity || 'info'),
          rootCause: String(parsed.rootCause || diagnosis.rootCause),
          plainEnglishSummary: String(parsed.plainEnglishSummary || diagnosis.plainEnglishSummary),
          recommendedAction: String(parsed.recommendedAction || 'none'),
          recommendedTarget: String(parsed.recommendedTarget || params.service),
          recommendedParams:
            parsed.recommendedParams && typeof parsed.recommendedParams === 'object' ? parsed.recommendedParams : {},
        };
      }
    } catch (err: any) {
      diagnosis.plainEnglishSummary = `AI diagnosis fallback (${err?.message || 'timeout'}): review logs directly.`;
    }
  }

  let autoFixResult: any = null;
  if (params.autoFix && SAFE_AUTO_FIX_ACTIONS.has(diagnosis.recommendedAction)) {
    autoFixResult = await executeOpsAction({
      action: diagnosis.recommendedAction,
      target: diagnosis.recommendedTarget || params.service,
      params: diagnosis.recommendedParams || {},
      actorEmail: params.actorEmail || 'king@iwillglobal.com',
    });
  }

  return {
    ok: true,
    service: params.service,
    diagnosis,
    autoFixExecuted: Boolean(autoFixResult),
    autoFixResult,
    analyzedAt: new Date().toISOString(),
  };
}
