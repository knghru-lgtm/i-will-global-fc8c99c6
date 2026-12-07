/**
 * IWG UNIVERSAL TOKEN VAULT — 10-MIN AUTO-REFRESHER & AI SCOPE DOCTOR (gemini-2.5-flash)
 * (src/token-vault/autoRefresher.ts)
 *
 * - Runs every 10 minutes:
 *   1) Proactively refreshes Google/YouTube OAuth tokens 20 minutes before expiry + hot-syncs .env
 *   2) Verifies Meta tokens via https://graph.facebook.com/v21.0/debug_token daily
 *   3) Runs AI Scope Doctor (`gemini-2.5-flash`) on any 401/190/missing-scope error to log
 *      the exact missing permission and generate a 1-click re-auth link in the CRM dashboard.
 */

import { q } from '../../server/src/db/index.ts';
import {
  PUBLIC_VAULT_BASE_URL,
  getProviderCredential,
  listProviderCredentialsMetadata,
  storeProviderCredential,
  logVaultAudit,
} from './cryptoVault.ts';

const GRAPH_FB = 'https://graph.facebook.com/v21.0';

export async function runAiScopeDoctor(
  provider: string,
  statusCode: number,
  errorMessage: string
): Promise<{ diagnosis: string; missingScope: string; reauthUrl: string }> {
  const reauthUrl = `${PUBLIC_VAULT_BASE_URL}/api/vault/oauth/${provider}/start`;
  let diagnosis = `Provider "${provider}" returned HTTP ${statusCode}: ${errorMessage}. Click Re-Connect in 1 Click to refresh permissions.`;
  let missingScope = 'unknown';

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
                    text: `You are an OAuth2 & API Scope Doctor. Diagnose this credential error for provider "${provider}" (HTTP ${statusCode}): "${errorMessage}".
Return STRICT JSON: {"missingScope": "exact_scope_or_token_issue", "diagnosis": "1 crisp actionable sentence for the admin"}`,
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
    `UPDATE provider_credential_vault
     SET health_status = 'needs_reauth', last_error = $2, ai_diagnosis = $3, reauth_url = $4, updated_at = now()
     WHERE provider = $1`,
    [provider, errorMessage.slice(0, 400), diagnosis, reauthUrl]
  ).catch(() => {});

  await logVaultAudit({
    provider,
    action: 'ai_scope_doctor_diagnosis',
    statusCode,
    detail: `${missingScope}: ${diagnosis}`,
  });

  return { diagnosis, missingScope, reauthUrl };
}

export async function refreshGoogleOAuthToken(provider: 'google_workspace' | 'youtube'): Promise<boolean> {
  const cred = await getProviderCredential(provider);
  if (!cred?.payload?.refresh_token) return false;
  const clientId = cred.payload.client_id || String(process.env.GOOGLE_CLIENT_ID || '');
  const clientSecret = cred.payload.client_secret || String(process.env.GOOGLE_CLIENT_SECRET || '');
  if (!clientId || !clientSecret) return false;

  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      signal: AbortSignal.timeout(12000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: cred.payload.refresh_token,
        grant_type: 'refresh_token',
      }).toString(),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || !data?.access_token) {
      await runAiScopeDoctor(provider, res.status, data?.error_description || data?.error || 'Refresh token rejected');
      return false;
    }

    const expiresAt = new Date(Date.now() + Number(data.expires_in || 3500) * 1000).toISOString();
    await storeProviderCredential({
      provider,
      displayName: cred.display_name,
      authType: 'oauth2',
      payload: {
        ...cred.payload,
        access_token: String(data.access_token),
      },
      scopes: cred.scopes,
      expiresAt,
      healthStatus: 'healthy',
      hotSyncEnv: true,
    });
    await logVaultAudit({ provider, action: 'proactive_token_refresh', detail: `Refreshed until ${expiresAt}` });
    return true;
  } catch (err: any) {
    await runAiScopeDoctor(provider, 500, err?.message || 'Refresh network failure');
    return false;
  }
}

export async function verifyMetaTokenHealth(): Promise<boolean> {
  const cred = await getProviderCredential('meta');
  if (!cred?.payload?.access_token) return false;
  const appAccessToken =
    String(process.env.META_APP_ACCESS_TOKEN || '').trim() ||
    (cred.payload.app_id && cred.payload.app_secret ? `${cred.payload.app_id}|${cred.payload.app_secret}` : '');

  try {
    const url = appAccessToken
      ? `${GRAPH_FB}/debug_token?input_token=${encodeURIComponent(cred.payload.access_token)}&access_token=${encodeURIComponent(appAccessToken)}`
      : `${GRAPH_FB}/me?fields=id,name&access_token=${encodeURIComponent(cred.payload.access_token)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
    const data: any = await res.json().catch(() => ({}));
    const isValid = appAccessToken ? Boolean(data?.data?.is_valid) : Boolean(res.ok && data?.id);

    if (!isValid) {
      const msg = data?.data?.error?.message || data?.error?.message || 'Meta token invalid or expired';
      await runAiScopeDoctor('meta', res.status || 401, msg);
      return false;
    }

    const expUnix = Number(data?.data?.expires_at || 0);
    const expiresAt = expUnix > 0 ? new Date(expUnix * 1000).toISOString() : null;
    await q(
      `UPDATE provider_credential_vault
       SET health_status = 'healthy', expires_at = $2, last_verified_at = now(), last_error = NULL, ai_diagnosis = NULL, updated_at = now()
       WHERE provider = 'meta'`,
      [expiresAt]
    ).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

let refresherStarted = false;
let lastMetaCheckMs = 0;

export async function runVaultHealthAndRefreshCycle(): Promise<{ checked: number; refreshed: number }> {
  const providers = await listProviderCredentialsMetadata();
  let refreshed = 0;

  for (const p of providers) {
    if (p.provider === 'google_workspace' || p.provider === 'youtube') {
      const expMs = p.expires_at ? new Date(p.expires_at).getTime() : 0;
      if (expMs > 0 && expMs - Date.now() < 20 * 60 * 1000) {
        const ok = await refreshGoogleOAuthToken(p.provider);
        if (ok) refreshed += 1;
      }
    }
  }

  // Verify Meta token daily (or on first cycle)
  if (Date.now() - lastMetaCheckMs > 24 * 60 * 60 * 1000) {
    lastMetaCheckMs = Date.now();
    await verifyMetaTokenHealth();
  }

  return { checked: providers.length, refreshed };
}

export function startVaultAutoRefresher(): void {
  if (refresherStarted || process.env.NODE_ENV === 'test') return;
  refresherStarted = true;
  console.log('[Universal Token Vault] Started 10-minute background Auto-Refresher & AI Scope Doctor.');
  setTimeout(() => {
    void runVaultHealthAndRefreshCycle().catch(() => {});
  }, 15_000);
  setInterval(() => {
    void runVaultHealthAndRefreshCycle().catch((err) =>
      console.error('[Universal Token Vault] Refresher error:', err?.message || err)
    );
  }, 10 * 60 * 1000);
}
