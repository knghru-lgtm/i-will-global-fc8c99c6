/**
 * DUAL-MODE UNIVERSAL API TOKEN VAULT & MULTI-TENANT SAAS ROUTES (v1)
 * (server/src/routes/universalVaultV1.ts)
 */

import { Router } from 'express';
import type { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { config } from '../config.ts';
import { q } from '../db/index.ts';
import {
  PLAN_QUOTAS,
  asRows,
  getTenantById,
  upsertTenantConnection,
  mintTenantUniversalToken,
} from '../../../src/universal-vault/envelopeCrypto.ts';
import {
  createTenantWorkspace,
  bootstrapInternalRootTenant,
} from '../../../src/universal-vault/tenantBootstrap.ts';
import {
  V1_OAUTH_CALLBACKS,
  startTenantOAuthFlow,
  completeTenantOAuthCallback,
} from '../../../src/universal-vault/connectors.ts';
import {
  executeUniversalProxy,
  handleUniversalMcpRequest,
} from '../../../src/universal-vault/proxyGateway.ts';
import { runMultiTenantRefreshCycle } from '../../../src/universal-vault/refresherWorker.ts';

export const universalVaultV1Router = Router();
export const universalProxyV1Router = Router();
export const vaultMagicReconnectRouter = Router();

function extractBearer(req: Request): string {
  const h = String(req.headers['x-universal-token'] || req.headers.authorization || '').trim();
  if (h.toLowerCase().startsWith('bearer ')) return h.slice(7).trim();
  return h;
}

/**
 * Resolves the authenticated Tenant ID from EITHER:
 * - A SaaS Workspace JWT (`{ kind: 'vault_saas', tenantId, memberId, email }`), OR
 * - An IWG CRM Admin JWT (`{ sub: 'u_principal' | ... }`) -> maps automatically to Tenant #0 (`tenant_0_iwg_internal`).
 */
async function resolveAuthenticatedTenantId(req: Request): Promise<{ tenantId: string; email?: string } | null> {
  const tok = extractBearer(req) || String(req.query.token || '').trim();
  if (!tok) return null;
  try {
    const payload = jwt.verify(tok, config.jwtSecret) as any;
    if (payload?.kind === 'vault_saas' && payload?.tenantId) {
      return { tenantId: String(payload.tenantId), email: payload.email };
    }
    if (payload?.sub) {
      // IWG CRM user -> Tenant #0 (`iwg-internal`)
      await bootstrapInternalRootTenant(false);
      return { tenantId: 'tenant_0_iwg_internal', email: payload.email || 'king@iwillglobal.com' };
    }
  } catch {}
  return null;
}

// ============================================================================
// MODE B: COMMERCIAL MULTI-TENANT SAAS SELF-SERVE AUTH
// ============================================================================
universalVaultV1Router.post('/auth/signup', async (req: Request, res: Response) => {
  try {
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '').trim();
    const slug = String(req.body?.slug || name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const planTier = (['starter', 'growth', 'enterprise'].includes(String(req.body?.planTier))
      ? String(req.body?.planTier)
      : 'starter') as 'starter' | 'growth' | 'enterprise';

    if (!name || !email || password.length < 6 || !slug) {
      return res.status(400).json({ ok: false, error: 'name, email, slug, and password (6+ chars) are required' });
    }

    const { tenant, member, created } = await createTenantWorkspace({
      slug,
      name,
      planTier,
      ownerEmail: email,
      ownerName: String(req.body?.ownerName || name),
      password,
    });

    if (!created) {
      return res.status(409).json({ ok: false, error: `Workspace slug "${slug}" already exists.` });
    }

    const sessionToken = jwt.sign(
      { kind: 'vault_saas', tenantId: tenant.id, slug: tenant.slug, memberId: member?.id, email },
      config.jwtSecret,
      { expiresIn: '7d' }
    );

    return res.status(201).json({
      ok: true,
      sessionToken,
      tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name, plan_tier: tenant.plan_tier, monthly_quota: tenant.monthly_quota },
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

universalVaultV1Router.post('/auth/login', async (req: Request, res: Response) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '').trim();
    const rows = asRows(await q('SELECT * FROM vault_tenant_members WHERE email = $1 LIMIT 1', [email]).catch(() => []));
    const member = rows[0];
    if (!member || !bcrypt.compareSync(password, member.password_hash)) {
      return res.status(401).json({ ok: false, error: 'Invalid email or password' });
    }
    const tenant = await getTenantById(member.tenant_id);
    const sessionToken = jwt.sign(
      { kind: 'vault_saas', tenantId: tenant.id, slug: tenant.slug, memberId: member.id, email: member.email },
      config.jwtSecret,
      { expiresIn: '7d' }
    );
    return res.json({
      ok: true,
      sessionToken,
      tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name, plan_tier: tenant.plan_tier, monthly_quota: tenant.monthly_quota },
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

// ============================================================================
// WORKSPACE OVERVIEW, CUSTOM CONNECTIONS, TOKEN MINTING & BILLING HOOK
// ============================================================================
universalVaultV1Router.get('/overview', async (req: Request, res: Response) => {
  const ctx = await resolveAuthenticatedTenantId(req);
  if (!ctx) return res.status(401).json({ ok: false, error: 'Unauthorized workspace session' });

  const tenant = await getTenantById(ctx.tenantId);
  if (!tenant) return res.status(404).json({ ok: false, error: 'Tenant not found' });

  const connections = asRows(
    await q(
      `SELECT id, tenant_id, provider, display_name, auth_type, base_url, byo_oauth_client_id, scopes,
              expires_at, health_status, last_verified_at, last_error, ai_diagnosis, reconnect_token, updated_at
       FROM vault_provider_connections WHERE tenant_id = $1 ORDER BY provider ASC`,
      [tenant.id]
    ).catch(() => [])
  ).map((c: any) => ({ ...c, scopes: Array.isArray(c.scopes) ? c.scopes : JSON.parse(String(c.scopes || '[]')) }));

  const tokens = asRows(
    await q(
      `SELECT id, label, environment, token_prefix, allowed_providers, allowed_methods, rate_limit_per_min, active, last_used_at, created_at
       FROM vault_universal_tokens WHERE tenant_id = $1 ORDER BY created_at DESC`,
      [tenant.id]
    ).catch(() => [])
  ).map((t: any) => ({
    ...t,
    allowed_providers: Array.isArray(t.allowed_providers) ? t.allowed_providers : JSON.parse(String(t.allowed_providers || '["*"]')),
    allowed_methods: Array.isArray(t.allowed_methods) ? t.allowed_methods : JSON.parse(String(t.allowed_methods || '["GET","POST"]')),
  }));

  const usage = asRows(
    await q(
      `SELECT id, provider, method, endpoint_path, status_code, latency_ms, error_detail, created_at
       FROM vault_usage_ledger WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 30`,
      [tenant.id]
    ).catch(() => [])
  );

  const monthCount = asRows(
    await q(
      `SELECT COUNT(*)::int AS cnt FROM vault_usage_ledger WHERE tenant_id = $1 AND created_at >= date_trunc('month', now())`,
      [tenant.id]
    ).catch(() => [{ cnt: 0 }])
  );

  return res.json({
    ok: true,
    tenant: {
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      plan_tier: tenant.plan_tier,
      monthly_quota: tenant.monthly_quota,
      rate_limit_per_min: tenant.rate_limit_per_min,
      monthly_used: Number(monthCount[0]?.cnt || 0),
    },
    connections,
    tokens,
    usage,
    oauthCallbacks: V1_OAUTH_CALLBACKS,
    plans: PLAN_QUOTAS,
  });
});

universalVaultV1Router.post('/connections/custom', async (req: Request, res: Response) => {
  const ctx = await resolveAuthenticatedTenantId(req);
  if (!ctx) return res.status(401).json({ ok: false, error: 'Unauthorized workspace session' });

  const provider = String(req.body?.provider || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  const displayName = String(req.body?.displayName || provider.toUpperCase()).trim();
  const baseUrl = String(req.body?.baseUrl || '').trim();
  const apiKey = String(req.body?.apiKey || '').trim();
  const authType = req.body?.authType === 'bearer' ? 'bearer' : 'api_key';
  const headerName = String(req.body?.headerName || 'Authorization').trim();
  const queryParam = String(req.body?.queryParam || '').trim();

  if (!provider || !baseUrl || !apiKey) {
    return res.status(400).json({ ok: false, error: 'provider, baseUrl, and apiKey are required' });
  }

  const saved = await upsertTenantConnection({
    tenantId: ctx.tenantId,
    provider,
    displayName,
    authType,
    baseUrl,
    secretPayload: { api_key: apiKey, header_name: headerName, query_param: queryParam },
    scopes: ['custom_rest_api'],
    healthStatus: 'healthy',
    hotSyncIfInternalRoot: true,
  });

  return res.status(201).json({ ok: true, connectionId: saved.id, provider, baseUrl });
});

universalVaultV1Router.post('/tokens/mint', async (req: Request, res: Response) => {
  const ctx = await resolveAuthenticatedTenantId(req);
  if (!ctx) return res.status(401).json({ ok: false, error: 'Unauthorized workspace session' });

  const label = String(req.body?.label || '').trim();
  if (!label) return res.status(400).json({ ok: false, error: 'label is required' });

  const tenant = await getTenantById(ctx.tenantId);
  const defaultEnv = tenant?.plan_tier === 'internal_root' ? 'iwg' : 'live';
  const environment = (['live', 'test', 'iwg'].includes(String(req.body?.environment))
    ? String(req.body?.environment)
    : defaultEnv) as 'live' | 'test' | 'iwg';

  const minted = await mintTenantUniversalToken({
    tenantId: ctx.tenantId,
    label,
    environment,
    allowedProviders: Array.isArray(req.body?.allowedProviders) ? req.body.allowedProviders.map(String) : ['*'],
    allowedMethods: Array.isArray(req.body?.allowedMethods)
      ? req.body.allowedMethods.map((m: any) => String(m).toUpperCase())
      : ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    rateLimitPerMin: Number(req.body?.rateLimitPerMin || tenant?.rate_limit_per_min || 120),
    rotateIfExists: Boolean(req.body?.rotateIfExists ?? true),
  });

  return res.status(201).json({ ok: true, ...minted });
});

universalVaultV1Router.post('/bootstrap-iwg', async (req: Request, res: Response) => {
  const ctx = await resolveAuthenticatedTenantId(req);
  if (!ctx || ctx.tenantId !== 'tenant_0_iwg_internal') {
    return res.status(403).json({ ok: false, error: 'Only Tenant #0 (IWG Internal Admin) can bootstrap internal root' });
  }
  const result = await bootstrapInternalRootTenant(Boolean(req.body?.rotateMasterToken));
  const health = await runMultiTenantRefreshCycle();
  return res.json({ ok: true, ...result, health });
});

// SaaS Stripe Checkout / Plan Upgrade Webhook Hook
universalVaultV1Router.post('/billing/stripe-webhook', async (req: Request, res: Response) => {
  const tenantSlug = String(req.body?.data?.object?.metadata?.tenant_slug || req.body?.tenant_slug || '').trim();
  const planTier = String(req.body?.data?.object?.metadata?.plan_tier || req.body?.plan_tier || 'growth').trim();
  const limits = PLAN_QUOTAS[planTier];
  if (tenantSlug && limits) {
    await q(
      'UPDATE vault_tenants SET plan_tier = $2, monthly_quota = $3, rate_limit_per_min = $4, updated_at = now() WHERE slug = $1',
      [tenantSlug, planTier, limits.monthlyQuota, limits.ratePerMin]
    ).catch(() => {});
  }
  return res.json({ ok: true, received: true });
});

// ============================================================================
// OAUTH2 CONNECTORS (PLATFORM & BYO CLIENT) + MAGIC RECONNECT LINK
// ============================================================================
universalVaultV1Router.get('/oauth/:provider/start', async (req: Request, res: Response) => {
  const provider = String(req.params.provider || '').trim();
  const ctx = await resolveAuthenticatedTenantId(req);
  const tenantId = ctx?.tenantId || String(req.query.tenantId || 'tenant_0_iwg_internal');
  const built = startTenantOAuthFlow({
    tenantId,
    provider,
    byoClientId: req.query.byoClientId ? String(req.query.byoClientId) : undefined,
    byoClientSecret: req.query.byoClientSecret ? String(req.query.byoClientSecret) : undefined,
  });
  if (!built.ok || !built.url) return res.status(400).json({ ok: false, error: built.error });
  return res.redirect(built.url);
});

universalVaultV1Router.get('/oauth/:provider/callback', async (req: Request, res: Response) => {
  const provider = String(req.params.provider || '').trim();
  const code = String(req.query.code || '').trim();
  const state = String(req.query.state || '').trim();
  const result = await completeTenantOAuthCallback(provider, code, state);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(result.ok ? 200 : 400).send(
    `<!DOCTYPE html><html><body style="font-family:sans-serif;background:#051039;color:#fff;padding:48px;text-align:center">
      <h2>${result.ok ? '✅ Provider Connected!' : '⚠️ OAuth Error'} (${provider})</h2>
      <p>${result.message}</p>
      <p><a href="/vault" style="color:#ffd88a;font-weight:800">Return to Universal Token Cloud →</a></p>
    </body></html>`
  );
});

vaultMagicReconnectRouter.get('/reconnect/:signedToken', async (req: Request, res: Response) => {
  const signed = String(req.params.signedToken || '').trim();
  const rows = asRows(
    await q('SELECT tenant_id, provider FROM vault_provider_connections WHERE reconnect_token = $1 LIMIT 1', [signed]).catch(
      () => []
    )
  );
  if (!rows[0]) {
    return res.status(404).send('<h3>Reconnect link expired or invalid. Please sign in at /vault.</h3>');
  }
  const built = startTenantOAuthFlow({ tenantId: rows[0].tenant_id, provider: rows[0].provider });
  if (!built.ok || !built.url) return res.status(400).json({ ok: false, error: built.error });
  return res.redirect(built.url);
});

// ============================================================================
// HIGH-SPEED UNIVERSAL PROXY GATEWAY & MCP SERVER (`/api/v1/universal/*`)
// ============================================================================
universalProxyV1Router.use('/proxy/:provider', async (req: Request, res: Response) => {
  const provider = String(req.params.provider || '').trim();
  const rawToken = extractBearer(req);
  const subPath = String(req.path || '').replace(/^\/+/, '');
  const qIdx = req.originalUrl.indexOf('?');
  const queryString = qIdx >= 0 ? req.originalUrl.slice(qIdx + 1) : '';
  const requestedConnectionId = String(
    req.headers['x-vault-connection-id'] || req.query.connectionId || ''
  ).trim() || null;

  try {
    const result = await executeUniversalProxy({
      rawToken,
      provider,
      subPath,
      method: req.method,
      queryString,
      body: req.body,
      requestedConnectionId,
    });
    return res.status(result.status).json(result.data);
  } catch (err: any) {
    return res.status(502).json({ ok: false, error: err?.message || String(err) });
  }
});

universalProxyV1Router.post('/mcp', async (req: Request, res: Response) => {
  const rawToken = extractBearer(req);
  try {
    const result = await handleUniversalMcpRequest(rawToken, req.body || {});
    return res.status(result.status).json(result.data);
  } catch (err: any) {
    return res.status(500).json({ jsonrpc: '2.0', id: req.body?.id ?? null, error: { code: -32603, message: err?.message } });
  }
});
