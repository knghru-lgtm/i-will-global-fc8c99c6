/**
 * IWG UNIVERSAL API TOKEN VAULT & OAUTH BROKER EXPRESS ROUTES
 * (server/src/routes/tokenVault.ts)
 */

import { Router } from 'express';
import type { Request, Response } from 'express';
import { q } from '../db/index.ts';
import {
  verifyUniversalToken,
  mintUniversalClientToken,
  storeProviderCredential,
  getProviderCredential,
  listProviderCredentialsMetadata,
  listUniversalClients,
  seedVaultFromEnv,
  logVaultAudit,
} from '../../../src/token-vault/cryptoVault.ts';
import {
  OAUTH_CALLBACK_DOCS,
  buildOAuthStartUrl,
  handleOAuthCallback,
  proxyProviderRequest,
} from '../../../src/token-vault/oauthBroker.ts';
import { runVaultHealthAndRefreshCycle } from '../../../src/token-vault/autoRefresher.ts';

export const tokenVaultPublicRouter = Router();
export const tokenVaultAdminRouter = Router();

function extractUniversalToken(req: Request): string {
  const h = String(req.headers['x-iwg-universal-token'] || req.headers.authorization || '').trim();
  if (h.toLowerCase().startsWith('bearer ')) return h.slice(7).trim();
  return h;
}

/**
 * GET /api/vault/oauth/:provider/start
 * 1-Click OAuth initiation redirect (Meta, Google Workspace, YouTube)
 */
tokenVaultPublicRouter.get('/oauth/:provider/start', (req: Request, res: Response) => {
  const provider = String(req.params.provider || '').trim();
  const built = buildOAuthStartUrl(provider);
  if (!built.ok || !built.url) {
    return res.status(400).json({ ok: false, error: built.error || 'Unable to start OAuth flow' });
  }
  return res.redirect(built.url);
});

/**
 * GET /api/vault/oauth/:provider/callback
 * OAuth2 code exchange -> encrypted PostgreSQL vault + .env hot-sync
 */
tokenVaultPublicRouter.get('/oauth/:provider/callback', async (req: Request, res: Response) => {
  const provider = String(req.params.provider || '').trim();
  const code = String(req.query.code || '').trim();
  const errDesc = String(req.query.error_description || req.query.error || '').trim();
  if (errDesc) {
    return res.status(400).send(`<h2>OAuth Cancelled (${provider})</h2><p>${errDesc}</p><a href="/vault">Return to IWG Token Manager</a>`);
  }
  const result = await handleOAuthCallback(provider, code);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(result.ok ? 200 : 400).send(
    `<!DOCTYPE html><html><body style="font-family:sans-serif;background:#051039;color:#fff;padding:40px;text-align:center">
      <h2>${result.ok ? '✅ Connected!' : '⚠️ Connection Issue'} (${provider})</h2>
      <p>${result.message}</p>
      <p><a href="/vault" style="color:#ffd88a;font-weight:700">Return to IWG Universal Token Manager →</a></p>
    </body></html>`
  );
});

/**
 * ALL /api/vault/proxy/:provider/*
 * Universal Authenticated Proxy for services holding a scoped `iwg_univ_live_...` token
 * Uses Express 5-safe `.use('/proxy/:provider', ...)` so any nested subpath works cleanly.
 */
tokenVaultPublicRouter.use('/proxy/:provider', async (req: Request, res: Response) => {
  const provider = String(req.params.provider || '').trim();
  const rawToken = extractUniversalToken(req);
  const auth = await verifyUniversalToken(rawToken, provider);
  if (!auth.ok || !auth.client) {
    return res.status(401).json({ ok: false, error: auth.error || 'Unauthorized universal token' });
  }

  const fullPath = String(req.path || '').replace(/^\/+/, '');
  const qIndex = req.originalUrl.indexOf('?');
  const queryString = qIndex >= 0 ? req.originalUrl.slice(qIndex + 1) : '';

  try {
    const proxied = await proxyProviderRequest({
      provider,
      subPath: fullPath,
      method: req.method,
      queryString,
      body: req.body,
      clientId: auth.client.id,
      clientName: auth.client.client_name,
    });
    return res.status(proxied.status).json(proxied.data);
  } catch (err: any) {
    return res.status(502).json({ ok: false, error: err?.message || String(err) });
  }
});

/**
 * GET /api/vault/credentials/:provider
 * For trusted internal daemons authenticating with a scoped `iwg_univ_live_...` token
 */
tokenVaultPublicRouter.get('/credentials/:provider', async (req: Request, res: Response) => {
  const provider = String(req.params.provider || '').trim();
  const rawToken = extractUniversalToken(req);
  const auth = await verifyUniversalToken(rawToken, provider);
  if (!auth.ok || !auth.client) {
    return res.status(401).json({ ok: false, error: auth.error || 'Unauthorized universal token' });
  }

  const cred = await getProviderCredential(provider);
  if (!cred) {
    return res.status(404).json({ ok: false, error: `Provider "${provider}" not found in vault` });
  }

  await logVaultAudit({
    clientId: auth.client.id,
    clientName: auth.client.client_name,
    provider,
    action: 'fetch_credential',
    statusCode: 200,
    detail: `Fetched by ${auth.client.client_name}`,
  });

  return res.json({
    ok: true,
    provider: cred.provider,
    auth_type: cred.auth_type,
    scopes: cred.scopes,
    expires_at: cred.expires_at,
    health_status: cred.health_status,
    credentials: cred.payload,
  });
});

/**
 * GET /api/vault/overview (CRM Authenticated)
 */
tokenVaultAdminRouter.get('/overview', async (_req: Request, res: Response) => {
  try {
    const providers = await listProviderCredentialsMetadata();
    const clients = await listUniversalClients();
    const auditsRaw = await q('SELECT * FROM universal_token_audit_log ORDER BY created_at DESC LIMIT 30').catch(() => []);
    const audits = Array.isArray(auditsRaw) ? auditsRaw : (auditsRaw as any)?.rows || [];
    return res.json({
      ok: true,
      providers,
      clients,
      audits,
      oauthCallbacks: OAUTH_CALLBACK_DOCS,
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

/**
 * POST /api/vault/mint (CRM Authenticated)
 */
tokenVaultAdminRouter.post('/mint', async (req: Request, res: Response) => {
  try {
    const clientName = String(req.body?.clientName || '').trim();
    const allowedProviders = Array.isArray(req.body?.allowedProviders) ? req.body.allowedProviders.map(String) : ['*'];
    const role = String(req.body?.role || 'service');
    if (!clientName) return res.status(400).json({ ok: false, error: 'clientName is required' });
    const minted = await mintUniversalClientToken({
      clientName,
      allowedProviders,
      role,
      rotateIfExists: Boolean(req.body?.rotateIfExists ?? true),
    });
    return res.json({ ok: true, ...minted });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

/**
 * POST /api/vault/custom-key (CRM Authenticated)
 * Stores raw API keys (Gemini, IONOS, GitHub, Webhooks) encrypted in PostgreSQL
 */
tokenVaultAdminRouter.post('/custom-key', async (req: Request, res: Response) => {
  try {
    const provider = String(req.body?.provider || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
    const displayName = String(req.body?.displayName || provider.toUpperCase()).trim();
    const apiKey = String(req.body?.apiKey || '').trim();
    if (!provider || !apiKey) return res.status(400).json({ ok: false, error: 'provider and apiKey are required' });

    await storeProviderCredential({
      provider,
      displayName,
      authType: 'api_key',
      payload: { api_key: apiKey, extra: req.body?.extra || {} },
      scopes: Array.isArray(req.body?.scopes) ? req.body.scopes : ['api_key'],
      healthStatus: 'healthy',
      hotSyncEnv: true,
    });
    await logVaultAudit({ provider, action: 'store_custom_api_key', detail: `Stored encrypted key for ${displayName}` });
    return res.json({ ok: true, provider, displayName });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

/**
 * POST /api/vault/refresh-now (CRM Authenticated)
 */
tokenVaultAdminRouter.post('/refresh-now', async (_req: Request, res: Response) => {
  try {
    const seeded = await seedVaultFromEnv();
    const health = await runVaultHealthAndRefreshCycle();
    return res.json({ ok: true, seededProviders: seeded.seededProviders, health });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});
