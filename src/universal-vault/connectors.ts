/**
 * DUAL-MODE UNIVERSAL VAULT — OAUTH2 CONNECTORS (PLATFORM + BYO) & CUSTOM API ADAPTER
 * (src/universal-vault/connectors.ts)
 */

import crypto from 'node:crypto';
import {
  PUBLIC_CLOUD_BASE_URL,
  getDecryptedTenantConnection,
  upsertTenantConnection,
} from './envelopeCrypto.ts';

const GRAPH_FB = 'https://graph.facebook.com/v21.0';

// Ephemeral OAuth state map (state -> { tenantId, provider, byoClientId, byoClientSecret, createdAt })
const oauthStateStore = new Map<
  string,
  { tenantId: string; provider: string; byoClientId?: string; byoClientSecret?: string; createdAt: number }
>();

export const V1_OAUTH_CALLBACKS = {
  meta: `${PUBLIC_CLOUD_BASE_URL}/api/v1/vault/oauth/meta/callback`,
  instagram: `${PUBLIC_CLOUD_BASE_URL}/api/v1/vault/oauth/instagram/callback`,
  google_workspace: `${PUBLIC_CLOUD_BASE_URL}/api/v1/vault/oauth/google_workspace/callback`,
  youtube: `${PUBLIC_CLOUD_BASE_URL}/api/v1/vault/oauth/youtube/callback`,
};

export function startTenantOAuthFlow(params: {
  tenantId: string;
  provider: string;
  byoClientId?: string;
  byoClientSecret?: string;
}): { ok: boolean; url?: string; error?: string } {
  const state = crypto.randomBytes(16).toString('hex');
  oauthStateStore.set(state, {
    tenantId: params.tenantId,
    provider: params.provider,
    byoClientId: params.byoClientId,
    byoClientSecret: params.byoClientSecret,
    createdAt: Date.now(),
  });

  if (params.provider === 'meta' || params.provider === 'instagram') {
    const appId = params.byoClientId || String(process.env.META_APP_ID || '1691454712578082').trim();
    const redirectUri = params.provider === 'instagram' ? V1_OAUTH_CALLBACKS.instagram : V1_OAUTH_CALLBACKS.meta;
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
      `&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&state=${state}&scope=${encodeURIComponent(scopes)}&response_type=code`;
    return { ok: true, url };
  }

  if (params.provider === 'google_workspace' || params.provider === 'youtube') {
    const clientId = params.byoClientId || String(process.env.GOOGLE_CLIENT_ID || '').trim();
    if (!clientId) return { ok: false, error: 'GOOGLE_CLIENT_ID not configured (or supply BYO OAuth client_id).' };
    const redirectUri =
      params.provider === 'youtube' ? V1_OAUTH_CALLBACKS.youtube : V1_OAUTH_CALLBACKS.google_workspace;
    const scopes =
      params.provider === 'youtube'
        ? ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly']
        : ['https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/gmail.send'];
    const url =
      `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(clientId)}` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&response_type=code&scope=${encodeURIComponent(scopes.join(' '))}` +
      `&access_type=offline&prompt=consent&state=${state}`;
    return { ok: true, url };
  }

  return { ok: false, error: `Provider "${params.provider}" uses API key / Bearer auth, not OAuth2.` };
}

export async function completeTenantOAuthCallback(
  provider: string,
  code: string,
  state: string
): Promise<{ ok: boolean; tenantId?: string; message: string }> {
  const st = oauthStateStore.get(state);
  oauthStateStore.delete(state);
  const tenantId = st?.tenantId || 'tenant_0_iwg_internal';
  if (!code) return { ok: false, tenantId, message: 'Missing OAuth code.' };

  if (provider === 'meta' || provider === 'instagram') {
    const appId = st?.byoClientId || String(process.env.META_APP_ID || '1691454712578082').trim();
    const appSecret = st?.byoClientSecret || String(process.env.META_APP_SECRET || '').trim();
    if (!appSecret) return { ok: false, tenantId, message: 'META_APP_SECRET missing.' };
    const redirectUri = provider === 'instagram' ? V1_OAUTH_CALLBACKS.instagram : V1_OAUTH_CALLBACKS.meta;

    const tRes = await fetch(
      `${GRAPH_FB}/oauth/access_token?client_id=${encodeURIComponent(appId)}&redirect_uri=${encodeURIComponent(
        redirectUri
      )}&client_secret=${encodeURIComponent(appSecret)}&code=${encodeURIComponent(code)}`
    );
    const tData: any = await tRes.json().catch(() => ({}));
    if (!tRes.ok || !tData?.access_token) {
      return { ok: false, tenantId, message: tData?.error?.message || 'Meta token exchange failed' };
    }

    const llRes = await fetch(
      `${GRAPH_FB}/oauth/access_token?grant_type=fb_exchange_token&client_id=${encodeURIComponent(
        appId
      )}&client_secret=${encodeURIComponent(appSecret)}&fb_exchange_token=${encodeURIComponent(tData.access_token)}`
    );
    const llData: any = await llRes.json().catch(() => ({}));
    const userToken = String(llData?.access_token || tData.access_token);

    const accRes = await fetch(
      `${GRAPH_FB}/me/accounts?fields=id,name,access_token,instagram_business_account&access_token=${encodeURIComponent(
        userToken
      )}`
    );
    const accData: any = await accRes.json().catch(() => ({}));
    const page = (accData?.data || [])[0];
    const permPageToken = String(page?.access_token || userToken);

    await upsertTenantConnection({
      tenantId,
      provider,
      displayName: provider === 'instagram' ? 'Instagram Business' : 'Meta Graph API (Facebook Page + IG)',
      authType: 'oauth2',
      baseUrl: GRAPH_FB,
      byoOauthClientId: st?.byoClientId || null,
      secretPayload: {
        access_token: permPageToken,
        page_id: String(page?.id || ''),
        ig_account_id: String(page?.instagram_business_account?.id || ''),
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
      hotSyncIfInternalRoot: true,
    });
    return { ok: true, tenantId, message: `Permanent Meta (${provider}) Page token encrypted & stored.` };
  }

  if (provider === 'google_workspace' || provider === 'youtube') {
    const clientId = st?.byoClientId || String(process.env.GOOGLE_CLIENT_ID || '').trim();
    const clientSecret = st?.byoClientSecret || String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
    const redirectUri = provider === 'youtube' ? V1_OAUTH_CALLBACKS.youtube : V1_OAUTH_CALLBACKS.google_workspace;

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
      return { ok: false, tenantId, message: tData?.error_description || tData?.error || 'Google exchange failed' };
    }

    const existing = await getDecryptedTenantConnection(tenantId, provider);
    const expiresAt = new Date(Date.now() + Number(tData.expires_in || 3500) * 1000).toISOString();
    await upsertTenantConnection({
      tenantId,
      provider,
      displayName: provider === 'youtube' ? 'YouTube Data API v3' : 'Google Workspace (Calendar & Gmail)',
      authType: 'oauth2',
      baseUrl: provider === 'youtube' ? 'https://www.googleapis.com/youtube/v3' : 'https://www.googleapis.com',
      byoOauthClientId: st?.byoClientId || null,
      secretPayload: {
        client_id: clientId,
        client_secret: clientSecret,
        access_token: String(tData.access_token),
        refresh_token: String(tData.refresh_token || existing?.secret?.refresh_token || ''),
      },
      scopes: String(tData.scope || '').split(/\s+/).filter(Boolean),
      expiresAt,
      healthStatus: 'healthy',
      hotSyncIfInternalRoot: true,
    });
    return { ok: true, tenantId, message: `${provider} offline refresh token encrypted & stored.` };
  }

  return { ok: false, tenantId, message: `Unsupported OAuth provider: ${provider}` };
}
