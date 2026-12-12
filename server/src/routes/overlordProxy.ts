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
import { queueGvCommand } from '../services/googleVoiceWatchdog.ts';
import { getKingOwnerPhone } from '../services/sarahMorningShiftEngine.ts';
import { generateAndPublishXPost, getXStatusSummary } from '../../../src/media-engine/publishers/xPublisher.ts';
import { generateAndPublishViralPost } from '../../../src/media-engine/publisherPipeline.ts';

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
 * GET /api/overlord/x-status
 * Returns X (@iwillglobal_) connection health, refresh countdown, 5/5 daily count, and KING_OWNER_PHONE.
 */
overlordProxyRouter.get('/x-status', async (_req: Request, res: Response) => {
  try {
    const x = await getXStatusSummary();
    return res.json({
      ok: true,
      kingOwnerPhone: getKingOwnerPhone(),
      x,
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

/**
 * POST /api/overlord/test-call-king
 * Sarah (480-331-9455, Vindemiatrix locked, 48kHz PulseAudio, zero AEP) immediately places a live
 * outbound Google Voice WebRTC test call to King's cell phone.
 */
overlordProxyRouter.post('/test-call-king', async (req: Request, res: Response) => {
  try {
    const phone = String(req.body?.phone || getKingOwnerPhone()).trim();
    const greeting =
      'Hi King, this is Sarah testing outbound audio from Overlord—all 48 kilohertz audio bridges and post-enrollment plan review systems are online and ready.';
    const queued = await queueGvCommand({
      action: 'dial_outbound',
      phone,
      prospectName: 'King Amen-Ra (Overlord Test Call)',
      mode: 'overlord_audio_test',
      voiceProfile: 'Vindemiatrix',
      openingGreeting: greeting,
      systemPrompt:
        'You are Sarah (Vindemiatrix) calling King for a live Overlord 48kHz outbound audio verification test. Deliver the exact greeting warmly and confirm you can hear him clearly. Zero AEP mentions.',
    });
    return res.json({
      ok: true,
      phone,
      fromLine: '(480) 331-9455',
      voiceProfile: 'Vindemiatrix',
      greeting,
      queued,
      message: `Sarah (480-331-9455) is dialing ${phone} right now via Google Voice WebRTC (Vindemiatrix).`,
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

/**
 * POST /api/overlord/publish-all-now
 * Publishes 3 completely distinct dHash-locked posts to X (@iwillglobal_), Facebook, and Instagram.
 */
overlordProxyRouter.post('/publish-all-now', async (_req: Request, res: Response) => {
  try {
    const [xRes, metaRes] = await Promise.all([
      generateAndPublishXPost().catch((e: any) => ({ ok: false, error: e?.message || String(e) })),
      generateAndPublishViralPost({ pillar: 'medicare', format: 'editorial_image' }).catch((e: any) => ({
        ok: false,
        error: e?.message || String(e),
      })),
    ]);
    return res.json({
      ok: Boolean((xRes as any)?.ok || (metaRes as any)?.ok),
      x: xRes,
      facebook: (metaRes as any)?.facebook,
      instagram: (metaRes as any)?.instagram,
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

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
