/**
 * AUTHENTICATED OVERLORD CONTROL PROXY (/api/overlord/*)
 * (server/src/routes/overlordProxy.ts)
 *
 * Mounted behind `requireAuth` at `/api/overlord`.
 * Enforces Admin role, forwards all control/telemetry calls cleanly to
 * `http://127.0.0.1:4999/*`, and provides `POST /api/overlord/restart-daemon`
 * to bounce `iwg-overlord.service` via systemd if ever needed.
 */

import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';

const execAsync = promisify(exec);
const OVERLORD_BASE = process.env.OVERLORD_URL || 'http://127.0.0.1:4999';

export const overlordProxyRouter = Router();

function requireOverlordAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ ok: false, error: 'Overlord Control requires Admin privileges.' });
  }
  next();
}

overlordProxyRouter.use(requireOverlordAdmin);

/**
 * POST /api/overlord/restart-daemon
 * Executes `sudo systemctl restart iwg-overlord.service` on the Linux production VM.
 */
overlordProxyRouter.post('/restart-daemon', async (_req: Request, res: Response) => {
  if (process.platform !== 'linux') {
    return res.json({
      ok: true,
      simulated: true,
      message: `Local dev (${process.platform}): systemd restart runs on production VM 35.202.66.108.`,
    });
  }
  try {
    const { stdout, stderr } = await execAsync('sudo -n systemctl restart iwg-overlord.service && systemctl is-active iwg-overlord.service', {
      timeout: 15_000,
    });
    return res.json({
      ok: true,
      service: 'iwg-overlord.service',
      status: String(stdout || '').trim() || 'active',
      stderr: String(stderr || '').trim() || undefined,
    });
  } catch (err: any) {
    return res.status(500).json({
      ok: false,
      error: err?.stderr || err?.message || 'Failed to restart iwg-overlord.service',
    });
  }
});

/**
 * Express 5 safe catch-all proxy: forwards /status, /heal-now, /reset-voice,
 * /morning-audit, /logs, /audit-now -> http://127.0.0.1:4999/*
 */
overlordProxyRouter.use(async (req: Request, res: Response) => {
  const upstreamPath = req.url || '/status';
  const targetUrl = `${OVERLORD_BASE}${upstreamPath.startsWith('/') ? upstreamPath : `/${upstreamPath}`}`;

  try {
    const method = req.method.toUpperCase();
    const init: RequestInit = {
      method,
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(25_000),
    };
    if (method !== 'GET' && method !== 'HEAD') {
      init.body = JSON.stringify(req.body || {});
    }

    const upstream = await fetch(targetUrl, init);
    const text = await upstream.text();
    res.setHeader('Cache-Control', 'no-store');
    try {
      const json = JSON.parse(text);
      return res.status(upstream.status).json(json);
    } catch {
      return res.status(upstream.status).type('text/plain').send(text);
    }
  } catch (err: any) {
    return res.status(503).json({
      ok: false,
      offline: true,
      state: 'ATTENTION_NEEDED',
      error: `Overlord daemon (${OVERLORD_BASE}) unreachable: ${err?.message || String(err)}`,
    });
  }
});
