/**
 * DUAL-MODE UNIVERSAL VAULT — 10-MIN AUTONOMOUS REFRESHER & AI SCOPE DOCTOR (gemini-2.5-flash)
 * (src/universal-vault/refresherWorker.ts)
 */

import crypto from 'node:crypto';
import { q } from '../../server/src/db/index.ts';
import {
  PUBLIC_CLOUD_BASE_URL,
  asRows,
  getDecryptedTenantConnection,
  upsertTenantConnection,
} from './envelopeCrypto.ts';

const GRAPH_FB = 'https://graph.facebook.com/v21.0';

export async function runTenantScopeDoctor(params: {
  tenantId: string;
  connectionId: string;
  provider: string;
  statusCode: number;
  errorMessage: string;
}): Promise<{ diagnosis: string; missingScope: string; reconnectUrl: string }> {
  const signedToken = crypto.randomBytes(20).toString('hex');
  const reconnectUrl = `${PUBLIC_CLOUD_BASE_URL}/vault/reconnect/${signedToken}`;
  let diagnosis = `Provider "${params.provider}" returned HTTP ${params.statusCode}: ${params.errorMessage}. Click the 1-click reconnect link to restore permissions.`;
  let missingScope = 'reauthorization_required';

  const geminiKey = String(process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY || '').trim();
  if (geminiKey) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(
          geminiKey
        )}`,
        {
          method: 'POST',
          signal: AbortSignal.timeout(12000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: `You are an OAuth2 & API Scope Doctor for a Multi-Tenant SaaS Token Vault.
Provider: "${params.provider}" | HTTP Status: ${params.statusCode} | Error: "${params.errorMessage}"
Return STRICT JSON: {"missingScope": "exact_scope_or_reason", "diagnosis": "1 crisp plain-English fix sentence"}`,
                  },
                ],
              },
            ],
            generationConfig: { responseMimeType: 'application/json' },
          }),
        }
      );
      const data: any = await res.json().catch(() => ({}));
      const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (res.ok && raw) {
        const p = JSON.parse(raw);
        if (p.diagnosis) diagnosis = String(p.diagnosis);
        if (p.missingScope) missingScope = String(p.missingScope);
      }
    } catch {}
  }

  await q(
    `UPDATE vault_provider_connections
     SET health_status = 'needs_reauth', last_error = $2, ai_diagnosis = $3, reconnect_token = $4, updated_at = now()
     WHERE id = $1`,
    [params.connectionId, params.errorMessage.slice(0, 400), diagnosis, signedToken]
  ).catch(() => {});

  return { diagnosis, missingScope, reconnectUrl };
}

export async function refreshTenantOAuthConnection(tenantId: string, provider: string): Promise<boolean> {
  const conn = await getDecryptedTenantConnection(tenantId, provider);
  if (!conn?.secret?.refresh_token) return false;
  const clientId = String(conn.secret.client_id || process.env.GOOGLE_CLIENT_ID || '');
  const clientSecret = String(conn.secret.client_secret || process.env.GOOGLE_CLIENT_SECRET || '');
  if (!clientId || !clientSecret) return false;

  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      signal: AbortSignal.timeout(12000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: String(conn.secret.refresh_token),
        grant_type: 'refresh_token',
      }).toString(),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || !data?.access_token) {
      await runTenantScopeDoctor({
        tenantId,
        connectionId: conn.id,
        provider,
        statusCode: res.status,
        errorMessage: data?.error_description || data?.error || 'Refresh token rejected',
      });
      return false;
    }

    const expiresAt = new Date(Date.now() + Number(data.expires_in || 3500) * 1000).toISOString();
    await upsertTenantConnection({
      tenantId,
      provider,
      displayName: conn.display_name,
      authType: 'oauth2',
      baseUrl: conn.base_url,
      secretPayload: {
        ...conn.secret,
        access_token: String(data.access_token),
        refresh_token: String(data.refresh_token || conn.secret.refresh_token),
      },
      scopes: conn.scopes,
      expiresAt,
      healthStatus: 'healthy',
      hotSyncIfInternalRoot: true,
    });
    return true;
  } catch (err: any) {
    await runTenantScopeDoctor({
      tenantId,
      connectionId: conn.id,
      provider,
      statusCode: 500,
      errorMessage: err?.message || 'Refresh network error',
    });
    return false;
  }
}

let workerStarted = false;
let lastDailyProbeMs = 0;

export async function runMultiTenantRefreshCycle(): Promise<{ checked: number; refreshed: number }> {
  const rows = asRows(
    await q('SELECT id, tenant_id, provider, auth_type, expires_at FROM vault_provider_connections').catch(() => [])
  );
  let refreshed = 0;
  const runDailyProbe = Date.now() - lastDailyProbeMs > 24 * 60 * 60 * 1000;
  if (runDailyProbe) lastDailyProbeMs = Date.now();

  for (const r of rows) {
    if (r.auth_type !== 'oauth2') continue;
    if (r.provider === 'google_workspace' || r.provider === 'youtube') {
      const expMs = r.expires_at ? new Date(r.expires_at).getTime() : 0;
      // Perpetual OAuth Heartbeat: refresh 30 minutes before expiry
      if (expMs > 0 && expMs - Date.now() < 30 * 60 * 1000) {
        if (await refreshTenantOAuthConnection(r.tenant_id, r.provider)) refreshed += 1;
      }
    } else if (runDailyProbe && (r.provider === 'meta' || r.provider === 'instagram')) {
      const conn = await getDecryptedTenantConnection(r.tenant_id, r.provider);
      const token = conn?.secret?.access_token;
      if (!token) continue;
      try {
        const res = await fetch(`${GRAPH_FB}/me?fields=id,name&access_token=${encodeURIComponent(token)}`, {
          signal: AbortSignal.timeout(10000),
        });
        const data: any = await res.json().catch(() => ({}));
        if (!res.ok || data?.error) {
          await runTenantScopeDoctor({
            tenantId: r.tenant_id,
            connectionId: r.id,
            provider: r.provider,
            statusCode: res.status || 401,
            errorMessage: data?.error?.message || 'Meta daily probe failed',
          });
        } else {
          await q("UPDATE vault_provider_connections SET health_status = 'healthy', last_verified_at = now(), last_error = NULL WHERE id = $1", [
            r.id,
          ]).catch(() => {});
        }
      } catch {}
    }
  }

  return { checked: rows.length, refreshed };
}

export function startMultiTenantRefresherWorker(): void {
  if (workerStarted || process.env.NODE_ENV === 'test') return;
  workerStarted = true;
  console.log('[Universal Vault v1] Started 10-minute Multi-Tenant Auto-Refresher & AI Scope Doctor.');
  setInterval(() => {
    void runMultiTenantRefreshCycle().catch((err) =>
      console.error('[Universal Vault v1] Refresher error:', err?.message || err)
    );
  }, 10 * 60 * 1000);
}
