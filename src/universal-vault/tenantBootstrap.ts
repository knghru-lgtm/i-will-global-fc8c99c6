/**
 * DUAL-MODE UNIVERSAL VAULT — TENANT #0 (IWG-INTERNAL) BOOTSTRAP & SAAS SIGNUP
 * (src/universal-vault/tenantBootstrap.ts)
 */

import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { q } from '../../server/src/db/index.ts';
import {
  PLAN_QUOTAS,
  asRows,
  ensureMasterKekHex,
  ensureInternalHmacSecret,
  generateWrappedTenantDek,
  getTenantBySlug,
  upsertTenantConnection,
  mintTenantUniversalToken,
} from './envelopeCrypto.ts';
import { seedDefaultUpstreamKeyPool } from './keyPool.ts';

export const INTERNAL_ROOT_SLUG = 'iwg-internal';

export async function createTenantWorkspace(params: {
  slug: string;
  name: string;
  planTier?: 'starter' | 'growth' | 'enterprise' | 'internal_root';
  ownerEmail: string;
  ownerName?: string;
  password?: string;
}): Promise<{ tenant: any; member: any | null; created: boolean }> {
  ensureMasterKekHex();
  const cleanSlug = params.slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-');
  const existing = await getTenantBySlug(cleanSlug);
  if (existing) {
    return { tenant: existing, member: null, created: false };
  }

  const tier = params.planTier || 'starter';
  const limits = PLAN_QUOTAS[tier] || PLAN_QUOTAS.starter;
  const wrapped = generateWrappedTenantDek();
  const tenantId = cleanSlug === INTERNAL_ROOT_SLUG ? 'tenant_0_iwg_internal' : `ten_${crypto.randomBytes(5).toString('hex')}`;

  await q(
    `INSERT INTO vault_tenants
       (id, slug, name, plan_tier, monthly_quota, rate_limit_per_min, encrypted_dek, dek_iv_hex, dek_tag_hex, owner_email, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())`,
    [
      tenantId,
      cleanSlug,
      params.name,
      tier,
      limits.monthlyQuota,
      limits.ratePerMin,
      wrapped.encrypted_dek,
      wrapped.dek_iv_hex,
      wrapped.dek_tag_hex,
      params.ownerEmail.toLowerCase(),
    ]
  );

  let member: any = null;
  if (params.ownerEmail && params.password) {
    const memberId = `vmem_${crypto.randomBytes(5).toString('hex')}`;
    const passHash = bcrypt.hashSync(params.password, 10);
    await q(
      `INSERT INTO vault_tenant_members (id, tenant_id, email, password_hash, name, role, created_at)
       VALUES ($1,$2,$3,$4,$5,'owner',now())
       ON CONFLICT (email) DO NOTHING`,
      [memberId, tenantId, params.ownerEmail.toLowerCase(), passHash, params.ownerName || params.name]
    );
    const mRows = asRows(await q('SELECT id, tenant_id, email, name, role FROM vault_tenant_members WHERE email = $1', [params.ownerEmail.toLowerCase()]));
    member = mRows[0] || null;
  }

  const tenant = await getTenantBySlug(cleanSlug);
  return { tenant, member, created: true };
}

/**
 * Mode A: Idempotent Auto-Bootstrap for Tenant #0 (`iwg-internal`)
 * - Creates Tenant #0 (`I Will Global LLC`, `plan_tier = 'internal_root'`)
 * - Imports all active Meta, Instagram, Gemini, Google Workspace, and YouTube credentials from `.env`
 * - Mints dedicated `univ_iwg_...` internal tokens for sarah-server, erica-server, iwg-social-scheduler, and iwg-master-admin
 */
export async function bootstrapInternalRootTenant(rotateMasterToken = false): Promise<{
  tenantId: string;
  slug: string;
  seededConnections: string[];
  tokens: Array<{ label: string; tokenPrefix: string; rawToken: string | null }>;
}> {
  const { tenant } = await createTenantWorkspace({
    slug: INTERNAL_ROOT_SLUG,
    name: 'I Will Global LLC',
    planTier: 'internal_root',
    ownerEmail: 'king@iwillglobal.com',
    ownerName: 'King Amen Ra',
  });

  const tenantId = tenant.id;
  const seededConnections: string[] = [];

  // 1. Meta Facebook Page (`107201877374484`)
  const fbToken = String(process.env.FACEBOOK_PAGE_ACCESS_TOKEN || '').trim();
  if (fbToken) {
    await upsertTenantConnection({
      tenantId,
      provider: 'meta',
      displayName: 'Meta Graph API (Facebook Page + IG)',
      authType: 'oauth2',
      baseUrl: 'https://graph.facebook.com/v21.0',
      secretPayload: {
        access_token: fbToken,
        page_id: String(process.env.FACEBOOK_PAGE_ID || '107201877374484'),
        ig_account_id: String(process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID || '17841422862447554'),
        app_id: String(process.env.META_APP_ID || '1691454712578082'),
        app_secret: String(process.env.META_APP_SECRET || ''),
      },
      scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'instagram_basic', 'instagram_content_publish', 'leads_retrieval'],
      expiresAt: null,
      healthStatus: 'healthy',
    });
    seededConnections.push('meta');
  }

  // 2. Instagram Business (`17841422862447554`, routed via graph.facebook.com/v21.0)
  const igToken = String(process.env.INSTAGRAM_ACCESS_TOKEN || fbToken).trim();
  if (igToken) {
    await upsertTenantConnection({
      tenantId,
      provider: 'instagram',
      displayName: 'Instagram Business (@iwillglobal)',
      authType: 'oauth2',
      baseUrl: 'https://graph.facebook.com/v21.0',
      secretPayload: {
        access_token: igToken,
        ig_account_id: String(process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID || '17841422862447554'),
        page_id: String(process.env.FACEBOOK_PAGE_ID || '107201877374484'),
      },
      scopes: ['instagram_basic', 'instagram_content_publish', 'instagram_manage_comments'],
      expiresAt: null,
      healthStatus: 'healthy',
    });
    seededConnections.push('instagram');
  }

  // 3. Gemini AI
  const geminiKey = String(process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY || '').trim();
  if (geminiKey) {
    await upsertTenantConnection({
      tenantId,
      provider: 'gemini',
      displayName: 'Google Gemini AI (2.5 Pro / Flash / Live / Image)',
      authType: 'api_key',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      secretPayload: { api_key: geminiKey, query_param: 'key' },
      scopes: ['gemini.generate', 'gemini.live', 'gemini.tts', 'gemini.image'],
      expiresAt: null,
      healthStatus: 'healthy',
    });
    seededConnections.push('gemini');
  }

  // 4. Google Workspace (Calendar + Gmail)
  const gRefresh = String(process.env.GOOGLE_REFRESH_TOKEN || '').trim();
  const gAccess = String(process.env.GOOGLE_ACCESS_TOKEN || '').trim();
  await upsertTenantConnection({
    tenantId,
    provider: 'google_workspace',
    displayName: 'Google Workspace (Calendar & Gmail)',
    authType: 'oauth2',
    baseUrl: 'https://www.googleapis.com',
    secretPayload: {
      client_id: String(process.env.GOOGLE_CLIENT_ID || ''),
      client_secret: String(process.env.GOOGLE_CLIENT_SECRET || ''),
      refresh_token: gRefresh,
      access_token: gAccess,
    },
    scopes: ['https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/gmail.send'],
    expiresAt: gAccess ? new Date(Date.now() + 55 * 60 * 1000).toISOString() : null,
    healthStatus: gRefresh || gAccess ? 'healthy' : 'needs_reauth',
    lastError: gRefresh || gAccess ? null : 'Click Connect in 1 Click to authorize Google Calendar & Gmail.',
  });
  seededConnections.push('google_workspace');

  // 5. YouTube Data API v3
  const ytRefresh = String(process.env.YOUTUBE_REFRESH_TOKEN || gRefresh).trim();
  const ytAccess = String(process.env.YOUTUBE_ACCESS_TOKEN || '').trim();
  await upsertTenantConnection({
    tenantId,
    provider: 'youtube',
    displayName: 'YouTube Data API v3 (Shorts & Channel)',
    authType: 'oauth2',
    baseUrl: 'https://www.googleapis.com/youtube/v3',
    secretPayload: {
      client_id: String(process.env.GOOGLE_CLIENT_ID || ''),
      client_secret: String(process.env.GOOGLE_CLIENT_SECRET || ''),
      refresh_token: ytRefresh,
      access_token: ytAccess,
    },
    scopes: ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'],
    expiresAt: null,
    healthStatus: ytRefresh || ytAccess ? 'healthy' : 'needs_reauth',
    lastError: ytRefresh || ytAccess ? null : 'Click Connect in 1 Click to authorize YouTube Shorts.',
  });
  seededConnections.push('youtube');

  // Seed zero-exhaustion upstream key pool & internal HMAC secret
  ensureInternalHmacSecret();
  await seedDefaultUpstreamKeyPool(tenantId).catch(() => {});

  // Auto-mint permanent eternal (`univ_iwg_inf_...`) unthrottled tokens for all 7 active IWG agents
  const specs = [
    { label: 'sarah-voice-480', allowedProviders: ['*'], rotate: rotateMasterToken },
    { label: 'erica-voice-602', allowedProviders: ['*'], rotate: rotateMasterToken },
    { label: 'iwg-overlord', allowedProviders: ['*'], rotate: rotateMasterToken },
    { label: 'iwg-social-scheduler', allowedProviders: ['*'], rotate: rotateMasterToken },
    { label: 'iwg-lead-harvester', allowedProviders: ['*'], rotate: rotateMasterToken },
    { label: 'iwg-crm-mobile', allowedProviders: ['*'], rotate: rotateMasterToken },
    { label: 'antigravity-master', allowedProviders: ['*'], rotate: rotateMasterToken },
  ];

  const tokens: Array<{ label: string; tokenPrefix: string; rawToken: string | null; isEternal: boolean; unlimitedQuota: boolean }> = [];
  for (const s of specs) {
    const res = await mintTenantUniversalToken({
      tenantId,
      label: s.label,
      environment: 'iwg_inf',
      allowedProviders: s.allowedProviders,
      rateLimitPerMin: null,
      isEternal: true,
      expiresAt: null,
      unlimitedQuota: true,
      rotateIfExists: s.rotate,
    });
    tokens.push({
      label: s.label,
      tokenPrefix: res.record.token_prefix,
      rawToken: res.rawToken,
      isEternal: Boolean(res.record.is_eternal),
      unlimitedQuota: Boolean(res.record.unlimited_quota),
    });
  }

  return { tenantId, slug: INTERNAL_ROOT_SLUG, seededConnections, tokens };
}
