/**
 * IWG MASTER MISSION CONTROL & APP SERVICING ROUTES
 * (server/src/routes/opsControl.ts)
 *
 * Mounted at `/api/ops` behind `requireAuth`.
 * Enforces:
 *   - Admin role only (`req.user.role === 'admin'`)
 *   - `x-ops-master-pin` header verification on all mutating endpoints (`POST /action`, `POST /diagnose/:service` with autoFix)
 *   - Per-minute sliding-window rate limiting
 *   - Real-time 2-second SSE stream (`GET /api/ops/stream`)
 */

import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { q } from '../db/index.ts';
import { asRows } from '../../../src/universal-vault/envelopeCrypto.ts';
import { collectMissionControlTelemetry } from '../../../src/ops/telemetryService.ts';
import {
  verifyOpsPin,
  checkOpsRateLimit,
  executeOpsAction,
} from '../../../src/ops/serviceController.ts';
import { getServiceLogs, diagnoseAndAutoFixService } from '../../../src/ops/logDoctor.ts';

export const opsControlRouter = Router();

function requireOpsAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ ok: false, error: 'Mission Control requires Admin privileges.' });
  }
  next();
}

function requireOpsPinAndRateLimit(req: Request, res: Response, next: NextFunction) {
  const actorKey = `${req.user?.id || 'anon'}:${req.ip || 'local'}`;
  const rl = checkOpsRateLimit(actorKey);
  res.setHeader('X-Ops-RateLimit-Remaining', String(rl.remaining));
  if (!rl.allowed) {
    return res.status(429).json({ ok: false, error: 'Rate limit exceeded (max 30 ops mutations/min).' });
  }

  const suppliedPin = String(
    req.headers['x-ops-master-pin'] || req.body?.opsMasterPin || req.body?.pin || ''
  ).trim();
  if (!verifyOpsPin(suppliedPin)) {
    return res.status(403).json({
      ok: false,
      error: 'Invalid or missing OPS_MASTER_PIN (supply x-ops-master-pin header).',
    });
  }
  next();
}

opsControlRouter.use(requireOpsAdmin);

/**
 * GET /api/ops/overview
 */
opsControlRouter.get('/overview', async (_req: Request, res: Response) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const data = await collectMissionControlTelemetry();
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

/**
 * GET /api/ops/stream
 * 2-second live Server-Sent Events stream of real production telemetry.
 */
opsControlRouter.get('/stream', async (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let closed = false;
  let inFlight = false;

  const pushSnapshot = async () => {
    if (closed || inFlight) return;
    inFlight = true;
    try {
      const snapshot = await collectMissionControlTelemetry();
      if (!closed) {
        res.write(`event: telemetry\ndata: ${JSON.stringify(snapshot)}\n\n`);
      }
    } catch (err: any) {
      if (!closed) {
        res.write(`event: error\ndata: ${JSON.stringify({ error: err?.message || 'telemetry error' })}\n\n`);
      }
    } finally {
      inFlight = false;
    }
  };

  void pushSnapshot();
  const timer = setInterval(() => {
    void pushSnapshot();
  }, 2000);

  req.on('close', () => {
    closed = true;
    clearInterval(timer);
  });
});

/**
 * POST /api/ops/action
 * Execute a real servicing/self-repair mutation (requires Admin JWT + OPS_MASTER_PIN).
 */
opsControlRouter.post('/action', requireOpsPinAndRateLimit, async (req: Request, res: Response) => {
  try {
    const { action, target, params } = req.body || {};
    if (!action || typeof action !== 'string') {
      return res.status(400).json({ ok: false, error: 'Missing required "action" field.' });
    }
    const result = await executeOpsAction({
      action,
      target: typeof target === 'string' ? target : 'system',
      params: params && typeof params === 'object' ? params : {},
      actorEmail: req.user?.email || 'king@iwillglobal.com',
    });
    res.status(result.ok === false ? 422 : 200).json(result);
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

/**
 * GET /api/ops/logs/:service?lines=150
 */
opsControlRouter.get('/logs/:service', async (req: Request, res: Response) => {
  try {
    const service = String(req.params.service || '').trim();
    const lines = Number(req.query.lines || 150);
    const result = await getServiceLogs(service, lines);
    res.setHeader('Cache-Control', 'no-store');
    res.json(result);
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || String(err) });
  }
});

/**
 * POST /api/ops/diagnose/:service
 * Runs gemini-2.5-flash log & telemetry doctor. If `autoFix: true`, requires OPS_MASTER_PIN.
 */
opsControlRouter.post('/diagnose/:service', async (req: Request, res: Response) => {
  try {
    const service = String(req.params.service || '').trim();
    const autoFix = Boolean(req.body?.autoFix);
    if (autoFix) {
      const suppliedPin = String(
        req.headers['x-ops-master-pin'] || req.body?.opsMasterPin || req.body?.pin || ''
      ).trim();
      if (!verifyOpsPin(suppliedPin)) {
        return res.status(403).json({
          ok: false,
          error: 'autoFix=true requires a valid OPS_MASTER_PIN (x-ops-master-pin header).',
        });
      }
    }
    const result = await diagnoseAndAutoFixService({
      service,
      autoFix,
      actorEmail: req.user?.email || 'king@iwillglobal.com',
    });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

/**
 * GET /api/ops/audit
 */
opsControlRouter.get('/audit', async (_req: Request, res: Response) => {
  try {
    const rows = asRows(
      await q('SELECT * FROM ops_service_audit_log ORDER BY created_at DESC LIMIT 50').catch(() => [])
    );
    res.json({ ok: true, audits: rows });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});
