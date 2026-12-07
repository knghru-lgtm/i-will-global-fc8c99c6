/**
 * IWG UNIVERSAL TOKEN VAULT — 1-CLICK OAUTH BROKER & PROVIDER PROXY
 * (src/token-vault/oauthBroker.ts)
 *
 * - Meta (Facebook Page + Instagram Business): strictly https://graph.facebook.com/v21.0
 * - Google Workspace (Calendar + Gmail): access_type=offline&prompt=consent
 * - YouTube Data API v3: access_type=offline&prompt=consent
 * - Custom API Keys (Gemini, IONOS, GitHub, Webhooks)
 */

import crypto from 'node:crypto';
import {
  PUBLIC_VAULT_BASE_URL,
  getProviderCredential,
  storeProviderCredential,
  logVaultAudit,
} from './cryptoVault.ts';
import { runAiScopeDoctor, refreshGoogleOAuthToken } from './autoRefresher.ts';

const GRAPH_FB = 'https://graph.facebook.com/v21.0';

export const OAUTH_CALLBACK_DOCS = {
  meta: `${PUBLIC_VAULT_BASE_URL}/api/vault/oauth/meta/callback`,
  google_workspace: `${PUBLIC_VAULT_BASE_URL}/api/vault/oauth/google_workspace/callback`,
  youtube: `${PUBLIC_VAULT_BASE_URL}/api/vault/oauth/youtube/callback`,
};

export function buildOAuthStartUrl(provider: string): { ok: boolean; url?: string; error?: string } {
  const state = crypto.randomBytes(12).toString('hex');

  if (provider === 'meta') {
    const appId = String(process.env.META_APP_ID || '1691454712578082').trim();
    const scopes = [
      'pages_show_list',
      'pages_read_engagement',
      'pages_manage_posts',
      'instagram_basic',
      'instagram_content_publish',
      'leads_retrieval',
    ].join(',');
    const url =
      `https://www.facebook.com/v21.0/dialog/oauth?client_id=${encodeURIComponent(appId)}` +
      `&redirect_uri=${encodeURIComponent(OAUTH_CALLBACK_DOCS.meta)}` +
      `&state=${state}&scope=${encodeURIComponent(scopes)}&response_type=code`;
    return { ok: true, url };
  }

  if (provider === 'google_workspace' || provider === 'youtube') {
    const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
    if (!clientId) {
      return { ok: false, error: 'GOOGLE_CLIENT_ID is not configured in .env yet.' };
    }
    const scopes =
      provider === 'youtube'
        ? ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly']
        : ['https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/gmail.send'];
    const redirectUri = provider === 'youtube' ? OAUTH_CALLBACK_DOCS.youtube : OAUTH_CALLBACK_DOCS.google_workspace;
    const url =
      `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(clientId)}` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&response_type=code&scope=${encodeURIComponent(scopes.join(' '))}` +
      `&access_type=offline&prompt=consent&state=${state}`;
    return { ok: true, url };
  }

  return { ok: false, error: `Unsupported OAuth provider: ${provider}` };
}

export async function handleOAuthCallback(provider: string, code: string): Promise<{ ok: boolean; message: string }> {
  if (!code) return { ok: false, message: 'Missing OAuth authorization code.' };

  if (provider === 'meta') {
    const appId = String(process.env.META_APP_ID || '1691454712578082').trim();
    const appSecret = String(process.env.META_APP_SECRET || '').trim();
    if (!appSecret) return { ok: false, message: 'META_APP_SECRET missing in .env' };

    // 1. Exchange code -> short-lived user token
    const tokenRes = await fetch(
      `${GRAPH_FB}/oauth/access_token?client_id=${encodeURIComponent(appId)}&redirect_uri=${encodeURIComponent(
        OAUTH_CALLBACK_DOCS.meta
      )}&client_secret=${encodeURIComponent(appSecret)}&code=${encodeURIComponent(code)}`
    );
    const tokenData: any = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenData?.access_token) {
      return { ok: false, message: tokenData?.error?.message || 'Meta OAuth code exchange failed' };
    }

    // 2. Exchange short-lived -> long-lived user token via fb_exchange_token
    const llRes = await fetch(
      `${GRAPH_FB}/oauth/access_token?grant_type=fb_exchange_token&client_id=${encodeURIComponent(
        appId
      )}&client_secret=${encodeURIComponent(appSecret)}&fb_exchange_token=${encodeURIComponent(tokenData.access_token)}`
    );
    const llData: any = await llRes.json().catch(() => ({}));
    const longLivedUserToken = String(llData?.access_token || tokenData.access_token);

    // 3. Derive permanent Page token (expires_at: 0) via /v21.0/me/accounts
    const accRes = await fetch(
      `${GRAPH_FB}/me/accounts?fields=id,name,access_token,instagram_business_account&access_token=${encodeURIComponent(
        longLivedUserToken
      )}`
    );
    const accData: any = await accRes.json().catch(() => ({}));
    const targetPageId = String(process.env.FACEBOOK_PAGE_ID || '107201877374484');
    const page =
      (accData?.data || []).find((p: any) => String(p.id) === targetPageId) || (accData?.data || [])[0];
    const permanentPageToken = String(page?.access_token || longLivedUserToken);
    const igId = String(page?.instagram_business_account?.id || process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID || '17841422862447554');

    await storeProviderCredential({
      provider: 'meta',
      displayName: 'Meta (Facebook Page + Instagram Business)',
      authType: 'oauth2',
      payload: {
        access_token: permanentPageToken,
        page_id: String(page?.id || targetPageId),
        ig_account_id: igId,
        app_id: appId,
        app_secret: appSecret,
      },
      scopes: [
        'pages_show_list',
        'pages_read_engagement',
        'pages_manage_posts',
        'instagram_basic',
        'instagram_content_publish',
        'leads_retrieval',
      ],
      expiresAt: null,
      healthStatus: 'healthy',
      hotSyncEnv: true,
    });
    await logVaultAudit({ provider: 'meta', action: 'oauth_callback_success', detail: `Derived permanent Page token for ${page?.id || targetPageId}` });
    return { ok: true, message: 'Meta permanent Page & Instagram token vaulted and hot-synced!' };
  }

  if (provider === 'google_workspace' || provider === 'youtube') {
    const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
    const clientSecret = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
    const redirectUri = provider === 'youtube' ? OAUTH_CALLBACK_DOCS.youtube : OAUTH_CALLBACK_DOCS.google_workspace;
    const tRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }).toString(),
    });
    const tData: any = await tRes.json().catch(() => ({}));
    if (!tRes.ok || !tData?.access_token) {
      return { ok: false, message: tData?.error_description || tData?.error || 'Google OAuth exchange failed' };
    }

    const expiresAt = new Date(Date.now() + Number(tData.expires_in || 3500) * 1000).toISOString();
    const existing = await getProviderCredential(provider);
    const refreshToken = String(tData.refresh_token || existing?.payload?.refresh_token || '');
    const scopes = String(tData.scope || '').split(/\s+/).filter(Boolean);

    await storeProviderCredential({
      provider,
      displayName:
        provider === 'youtube' ? 'YouTube Data API v3 (Shorts & Channel)' : 'Google Workspace (Calendar & Gmail)',
      authType: 'oauth2',
      payload: {
        client_id: clientId,
        client_secret: clientSecret,
        access_token: String(tData.access_token),
        refresh_token: refreshToken,
      },
      scopes: scopes.length > 0 ? scopes : existing?.scopes || [],
      expiresAt,
      healthStatus: 'healthy',
      hotSyncEnv: true,
    });
    await logVaultAudit({ provider, action: 'oauth_callback_success', detail: `Stored offline refresh token=${Boolean(refreshToken)}` });
    return { ok: true, message: `${provider} OAuth credentials vaulted and hot-synced!` };
  }

  return { ok: false, message: `Unsupported provider: ${provider}` };
}

/**
 * Universal Authenticated Proxy: routes `/api/vault/proxy/:provider/*`
 * automatically injecting the decrypted credential & running AI Scope Doctor on 401/190 errors.
 */
export async function proxyProviderRequest(opts: {
  provider: string;
  subPath: string;
  method: string;
  queryString: string;
  body?: any;
  clientId?: string;
  clientName?: string;
}): Promise<{ status: number; data: any }> {
  let cred = await getProviderCredential(opts.provider);
  if (!cred) {
    return { status: 404, data: { ok: false, error: `Provider "${opts.provider}" not found in vault.` } };
  }

  // Proactive refresh for Google/YouTube if expiring or missing access_token
  if ((opts.provider === 'google_workspace' || opts.provider === 'youtube') && cred.payload.refresh_token) {
    const expMs = cred.expires_at ? new Date(cred.expires_at).getTime() : 0;
    if (!cred.payload.access_token || (expMs > 0 && expMs - Date.now() < 20 * 60 * 1000)) {
      await refreshGoogleOAuthToken(opts.provider);
      cred = (await getProviderCredential(opts.provider)) || cred;
    }
  }

  const cleanSub = String(opts.subPath || '').replace(/^\/+/, '');
  const qs = opts.queryString ? (opts.queryString.startsWith('?') ? opts.queryString : `?${opts.queryString}`) : '';
  let targetUrl = '';
  const headers: Record<string, string> = { Accept: 'application/json' };

  if (opts.provider === 'meta') {
    const token = cred.payload.access_token || '';
    if (!token) return { status: 401, data: { ok: false, error: 'Meta access token missing in vault.' } };
    const sep = qs ? '&' : '?';
    targetUrl = `${GRAPH_FB}/${cleanSub}${qs}${sep}access_token=${encodeURIComponent(token)}`;
  } else if (opts.provider === 'google_workspace') {
    const token = cred.payload.access_token || '';
    if (!token) {
      const diag = await runAiScopeDoctor('google_workspace', 401, 'Google Workspace access/refresh token not authorized yet.');
      return { status: 401, data: { ok: false, error: 'Google Workspace OAuth not connected yet.', diagnosis: diag } };
    }
    targetUrl = `https://www.googleapis.com/${cleanSub}${qs}`;
    headers.Authorization = `Bearer ${token}`;
  } else if (opts.provider === 'youtube') {
    const token = cred.payload.access_token || '';
    if (!token) {
      const diag = await runAiScopeDoctor('youtube', 401, 'YouTube OAuth token not authorized yet.');
      return { status: 401, data: { ok: false, error: 'YouTube OAuth not connected yet.', diagnosis: diag } };
    }
    targetUrl = `https://www.googleapis.com/youtube/v3/${cleanSub}${qs}`;
    headers.Authorization = `Bearer ${token}`;
  } else if (opts.provider === 'gemini') {
    const apiKey = cred.payload.api_key || '';
    if (!apiKey) return { status: 401, data: { ok: false, error: 'Gemini API key missing in vault.' } };
    const sep = qs ? '&' : '?';
    targetUrl = `https://generativelanguage.googleapis.com/v1beta/${cleanSub}${qs}${sep}key=${encodeURIComponent(apiKey)}`;
  } else {
    return { status: 400, data: { ok: false, error: `Proxy not configured for provider "${opts.provider}"` } };
  }

  const init: RequestInit = { method: opts.method.toUpperCase(), headers, signal: AbortSignal.timeout(20000) };
  if (init.method !== 'GET' && init.method !== 'HEAD' && opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
  }

  const res = await fetch(targetUrl, init);
  const data: any = await res.json().catch(async () => ({ raw: await res.text().catch(() => '') }));

  const metaErrCode = Number(data?.error?.code || 0);
  const isAuthOrScopeError = res.status === 401 || res.status === 403 || metaErrCode === 190 || metaErrCode === 10 || metaErrCode === 200;

  if (isAuthOrScopeError) {
    const errMsg = data?.error?.message || `HTTP ${res.status}`;
    const diagnosis = await runAiScopeDoctor(opts.provider, res.status, errMsg);
    await logVaultAudit({
      clientId: opts.clientId,
      clientName: opts.clientName,
      provider: opts.provider,
      action: `proxy_${opts.method.toLowerCase()}_error`,
      statusCode: res.status,
      detail: `${cleanSub} -> ${errMsg}`,
    });
    return { status: res.status, data: { ...data, ai_scope_doctor: diagnosis } };
  }

  await logVaultAudit({
    clientId: opts.clientId,
    clientName: opts.clientName,
    provider: opts.provider,
    action: `proxy_${opts.method.toLowerCase()}`,
    statusCode: res.status,
    detail: cleanSub,
  });

  return { status: res.status, data };
}
