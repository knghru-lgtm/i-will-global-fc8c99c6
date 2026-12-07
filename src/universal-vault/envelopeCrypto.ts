/**
 * DUAL-MODE UNIVERSAL API TOKEN VAULT — AES-256-GCM ENVELOPE ENCRYPTION ENGINE
 * (src/universal-vault/envelopeCrypto.ts)
 *
 * Hierarchy:
 *   VAULT_MASTER_KEK_HEX (32-byte master Key Encryption Key in .env, chmod 600)
 *     └── wraps each tenant's unique random 32-byte Data Encryption Key (DEK)
 *           └── encrypts every secret in `vault_provider_connections` for ONLY that tenant
 *
 * Cross-tenant decryption is cryptographically impossible without the tenant's own DEK.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { q } from '../../server/src/db/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const UNIVERSAL_VAULT_ROOT =
  path.basename(__dirname) === 'api'
    ? path.resolve(__dirname, '..')
    : path.resolve(__dirname, '..', '..');

export const PUBLIC_CLOUD_BASE_URL = 'https://voice.iwillglobal.com';

export const PLAN_QUOTAS: Record<string, { monthlyQuota: number; ratePerMin: number; priceUsd: number }> = {
  starter: { monthlyQuota: 25_000, ratePerMin: 60, priceUsd: 29 },
  growth: { monthlyQuota: 250_000, ratePerMin: 300, priceUsd: 99 },
  enterprise: { monthlyQuota: 2_000_000, ratePerMin: 2000, priceUsd: 399 },
  internal_root: { monthlyQuota: 999_999_999, ratePerMin: 10_000, priceUsd: 0 },
};

export function asRows<T = any>(res: any): T[] {
  if (Array.isArray(res)) return res as T[];
  if (Array.isArray(res?.rows)) return res.rows as T[];
  return [];
}

export function ensureMasterKekHex(): string {
  const existing = String(process.env.VAULT_MASTER_KEK_HEX || '').trim();
  if (/^[0-9a-fA-F]{64}$/.test(existing)) return existing;

  const envPath = path.join(UNIVERSAL_VAULT_ROOT, '.env');
  try {
    if (fs.existsSync(envPath)) {
      const raw = fs.readFileSync(envPath, 'utf8');
      const m = raw.match(/^VAULT_MASTER_KEK_HEX=["']?([0-9a-fA-F]{64})["']?$/m);
      if (m) {
        process.env.VAULT_MASTER_KEK_HEX = m[1];
        return m[1];
      }
    }
  } catch {}

  const generated = crypto.randomBytes(32).toString('hex');
  process.env.VAULT_MASTER_KEK_HEX = generated;
  try {
    fs.appendFileSync(envPath, `\nVAULT_MASTER_KEK_HEX="${generated}"\n`, 'utf8');
    try {
      fs.chmodSync(envPath, 0o600);
    } catch {}
  } catch {}
  return generated;
}

export function sha256(val: string): string {
  return crypto.createHash('sha256').update(val, 'utf8').digest('hex');
}

function aesGcmEncrypt(plaintext: Buffer, key32: Buffer): { ciphertextB64: string; ivHex: string; tagHex: string } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key32, iv);
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    ciphertextB64: enc.toString('base64'),
    ivHex: iv.toString('hex'),
    tagHex: cipher.getAuthTag().toString('hex'),
  };
}

function aesGcmDecrypt(ciphertextB64: string, ivHex: string, tagHex: string, key32: Buffer): Buffer {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key32, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(ciphertextB64, 'base64')), decipher.final()]);
}

export function generateWrappedTenantDek(): {
  plainDek: Buffer;
  encrypted_dek: string;
  dek_iv_hex: string;
  dek_tag_hex: string;
} {
  const kek = Buffer.from(ensureMasterKekHex(), 'hex');
  const plainDek = crypto.randomBytes(32);
  const wrapped = aesGcmEncrypt(plainDek, kek);
  return {
    plainDek,
    encrypted_dek: wrapped.ciphertextB64,
    dek_iv_hex: wrapped.ivHex,
    dek_tag_hex: wrapped.tagHex,
  };
}

export function unwrapTenantDek(encrypted_dek: string, dek_iv_hex: string, dek_tag_hex: string): Buffer {
  const kek = Buffer.from(ensureMasterKekHex(), 'hex');
  return aesGcmDecrypt(encrypted_dek, dek_iv_hex, dek_tag_hex, kek);
}

export function encryptWithTenantDek(payload: Record<string, any>, plainDek: Buffer): {
  encrypted_secret: string;
  secret_iv_hex: string;
  secret_tag_hex: string;
} {
  const enc = aesGcmEncrypt(Buffer.from(JSON.stringify(payload), 'utf8'), plainDek);
  return {
    encrypted_secret: enc.ciphertextB64,
    secret_iv_hex: enc.ivHex,
    secret_tag_hex: enc.tagHex,
  };
}

export function decryptWithTenantDek(
  encrypted_secret: string,
  secret_iv_hex: string,
  secret_tag_hex: string,
  plainDek: Buffer
): Record<string, any> {
  const buf = aesGcmDecrypt(encrypted_secret, secret_iv_hex, secret_tag_hex, plainDek);
  return JSON.parse(buf.toString('utf8'));
}

export async function getTenantById(tenantId: string): Promise<any | null> {
  const rows = asRows(await q('SELECT * FROM vault_tenants WHERE id = $1 LIMIT 1', [tenantId]).catch(() => []));
  return rows[0] || null;
}

export async function getTenantBySlug(slug: string): Promise<any | null> {
  const rows = asRows(await q('SELECT * FROM vault_tenants WHERE slug = $1 LIMIT 1', [slug]).catch(() => []));
  return rows[0] || null;
}

export async function upsertTenantConnection(params: {
  tenantId: string;
  provider: string;
  displayName: string;
  authType: 'oauth2' | 'api_key' | 'bearer';
  baseUrl?: string | null;
  secretPayload: Record<string, any>;
  byoOauthClientId?: string | null;
  scopes?: string[];
  expiresAt?: string | null;
  healthStatus?: string;
  lastError?: string | null;
  aiDiagnosis?: string | null;
  hotSyncIfInternalRoot?: boolean;
}): Promise<{ id: string }> {
  const tenant = await getTenantById(params.tenantId);
  if (!tenant) throw new Error(`Tenant ${params.tenantId} not found`);

  const dek = unwrapTenantDek(tenant.encrypted_dek, tenant.dek_iv_hex, tenant.dek_tag_hex);
  const enc = encryptWithTenantDek(params.secretPayload, dek);
  const connId = `vconn_${tenant.slug.replace(/[^a-z0-9]/g, '').slice(0, 8)}_${params.provider.replace(/[^a-z0-9]/g, '')}_${crypto
    .randomBytes(3)
    .toString('hex')}`;

  await q(
    `INSERT INTO vault_provider_connections
       (id, tenant_id, provider, display_name, auth_type, base_url, encrypted_secret, secret_iv_hex, secret_tag_hex,
        byo_oauth_client_id, scopes, expires_at, health_status, last_verified_at, last_error, ai_diagnosis, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,now(),$14,$15,now())
     ON CONFLICT (tenant_id, provider) DO UPDATE SET
       display_name = EXCLUDED.display_name,
       auth_type = EXCLUDED.auth_type,
       base_url = COALESCE(EXCLUDED.base_url, vault_provider_connections.base_url),
       encrypted_secret = EXCLUDED.encrypted_secret,
       secret_iv_hex = EXCLUDED.secret_iv_hex,
       secret_tag_hex = EXCLUDED.secret_tag_hex,
       byo_oauth_client_id = COALESCE(EXCLUDED.byo_oauth_client_id, vault_provider_connections.byo_oauth_client_id),
       scopes = EXCLUDED.scopes,
       expires_at = EXCLUDED.expires_at,
       health_status = EXCLUDED.health_status,
       last_verified_at = now(),
       last_error = EXCLUDED.last_error,
       ai_diagnosis = EXCLUDED.ai_diagnosis,
       updated_at = now()`,
    [
      connId,
      params.tenantId,
      params.provider,
      params.displayName,
      params.authType,
      params.baseUrl || null,
      enc.encrypted_secret,
      enc.secret_iv_hex,
      enc.secret_tag_hex,
      params.byoOauthClientId || null,
      JSON.stringify(params.scopes || []),
      params.expiresAt || null,
      params.healthStatus || 'healthy',
      params.lastError || null,
      params.aiDiagnosis || null,
    ]
  );

  const saved = asRows(
    await q('SELECT id FROM vault_provider_connections WHERE tenant_id = $1 AND provider = $2 LIMIT 1', [
      params.tenantId,
      params.provider,
    ])
  );

  // Mode A Hot-Sync: whenever Tenant #0 (`internal_root`) updates a credential, sync back to `.env` (chmod 600)
  if (params.hotSyncIfInternalRoot && tenant.plan_tier === 'internal_root') {
    hotSyncInternalRootEnv(params.provider, params.secretPayload);
  }

  return { id: saved[0]?.id || connId };
}

export async function getDecryptedTenantConnection(tenantId: string, provider: string): Promise<{
  id: string;
  tenant_id: string;
  provider: string;
  display_name: string;
  auth_type: 'oauth2' | 'api_key' | 'bearer';
  base_url: string | null;
  scopes: string[];
  expires_at: string | null;
  health_status: string;
  secret: Record<string, any>;
} | null> {
  const tenant = await getTenantById(tenantId);
  if (!tenant) return null;
  const rows = asRows(
    await q('SELECT * FROM vault_provider_connections WHERE tenant_id = $1 AND provider = $2 LIMIT 1', [
      tenantId,
      provider,
    ]).catch(() => [])
  );
  const row = rows[0];
  if (!row) return null;

  const dek = unwrapTenantDek(tenant.encrypted_dek, tenant.dek_iv_hex, tenant.dek_tag_hex);
  const secret = decryptWithTenantDek(row.encrypted_secret, row.secret_iv_hex, row.secret_tag_hex, dek);
  const scopes = Array.isArray(row.scopes) ? row.scopes : JSON.parse(String(row.scopes || '[]'));

  return {
    id: row.id,
    tenant_id: row.tenant_id,
    provider: row.provider,
    display_name: row.display_name,
    auth_type: row.auth_type,
    base_url: row.base_url,
    scopes,
    expires_at: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    health_status: row.health_status,
    secret,
  };
}

function upsertEnvVar(key: string, value: string): void {
  if (!value) return;
  const envPath = path.join(UNIVERSAL_VAULT_ROOT, '.env');
  try {
    let raw = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
    const line = `${key}="${value.replace(/"/g, '\\"')}"`;
    const re = new RegExp(`^${key}=.*$`, 'm');
    raw = re.test(raw) ? raw.replace(re, line) : `${raw.trimEnd()}\n${line}\n`;
    fs.writeFileSync(envPath, raw, 'utf8');
    try {
      fs.chmodSync(envPath, 0o600);
    } catch {}
    process.env[key] = value;
  } catch {}
}

export function hotSyncInternalRootEnv(provider: string, payload: Record<string, any>): void {
  if (provider === 'meta' && payload.access_token) {
    upsertEnvVar('FACEBOOK_PAGE_ACCESS_TOKEN', String(payload.access_token));
    upsertEnvVar('INSTAGRAM_ACCESS_TOKEN', String(payload.access_token));
  } else if (provider === 'instagram' && payload.access_token) {
    upsertEnvVar('INSTAGRAM_ACCESS_TOKEN', String(payload.access_token));
  } else if (provider === 'gemini' && payload.api_key) {
    upsertEnvVar('GEMINI_API_KEY', String(payload.api_key));
    upsertEnvVar('GOOGLE_GENAI_API_KEY', String(payload.api_key));
  } else if (provider === 'google_workspace') {
    if (payload.access_token) upsertEnvVar('GOOGLE_ACCESS_TOKEN', String(payload.access_token));
    if (payload.refresh_token) upsertEnvVar('GOOGLE_REFRESH_TOKEN', String(payload.refresh_token));
  } else if (provider === 'youtube') {
    if (payload.access_token) upsertEnvVar('YOUTUBE_ACCESS_TOKEN', String(payload.access_token));
    if (payload.refresh_token) upsertEnvVar('YOUTUBE_REFRESH_TOKEN', String(payload.refresh_token));
  }
}

export function ensureInternalHmacSecret(): string {
  const existing = String(process.env.VAULT_INTERNAL_HMAC_SECRET || '').trim();
  if (existing.length >= 32) return existing;
  const envPath = path.join(UNIVERSAL_VAULT_ROOT, '.env');
  try {
    if (fs.existsSync(envPath)) {
      const m = fs.readFileSync(envPath, 'utf8').match(/^VAULT_INTERNAL_HMAC_SECRET=["']?([^"'\r\n]+)["']?$/m);
      if (m) {
        process.env.VAULT_INTERNAL_HMAC_SECRET = m[1];
        return m[1];
      }
    }
  } catch {}
  const generated = crypto.randomBytes(32).toString('hex');
  process.env.VAULT_INTERNAL_HMAC_SECRET = generated;
  try {
    fs.appendFileSync(envPath, `\nVAULT_INTERNAL_HMAC_SECRET="${generated}"\n`, 'utf8');
    try {
      fs.chmodSync(envPath, 0o600);
    } catch {}
  } catch {}
  return generated;
}

export async function mintTenantUniversalToken(params: {
  tenantId: string;
  label: string;
  environment?: 'live' | 'test' | 'iwg' | 'iwg_inf';
  allowedProviders?: string[];
  allowedMethods?: string[];
  rateLimitPerMin?: number | null;
  isEternal?: boolean;
  expiresAt?: string | null;
  unlimitedQuota?: boolean;
  rotateIfExists?: boolean;
}): Promise<{ rawToken: string | null; record: any; alreadyExisted: boolean }> {
  const existing = asRows(
    await q('SELECT * FROM vault_universal_tokens WHERE tenant_id = $1 AND label = $2 AND active = TRUE LIMIT 1', [
      params.tenantId,
      params.label,
    ]).catch(() => [])
  );

  if (existing[0] && !params.rotateIfExists) {
    return { rawToken: null, record: existing[0], alreadyExisted: true };
  }

  const tenant = await getTenantById(params.tenantId);
  const isInternalRoot = tenant?.plan_tier === 'internal_root';
  const envPrefix = params.environment || (isInternalRoot ? 'iwg_inf' : 'live');
  const rawToken = `univ_${envPrefix}_${crypto.randomBytes(24).toString('hex')}`;
  const tokenPrefix = rawToken.slice(0, 22);
  const tokenHash = sha256(rawToken);
  const providers = params.allowedProviders?.length ? params.allowedProviders : ['*'];
  const methods = params.allowedMethods?.length ? params.allowedMethods : ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
  const isEternal = params.isEternal !== undefined ? params.isEternal : true;
  const expiresAt = isEternal ? null : params.expiresAt || null;
  const unlimitedQuota = params.unlimitedQuota !== undefined ? params.unlimitedQuota : isInternalRoot;
  const rpm = unlimitedQuota ? null : params.rateLimitPerMin ?? tenant?.rate_limit_per_min ?? 120;

  if (existing[0]) {
    await q(
      `UPDATE vault_universal_tokens
       SET environment = $2, token_prefix = $3, token_hash = $4, allowed_providers = $5::jsonb,
           allowed_methods = $6::jsonb, rate_limit_per_min = $7, is_eternal = $8,
           expires_at = $9, unlimited_quota = $10, active = TRUE
       WHERE id = $1`,
      [existing[0].id, envPrefix, tokenPrefix, tokenHash, JSON.stringify(providers), JSON.stringify(methods), rpm, isEternal, expiresAt, unlimitedQuota]
    );
    const updated = asRows(await q('SELECT * FROM vault_universal_tokens WHERE id = $1', [existing[0].id]));
    return { rawToken, record: updated[0], alreadyExisted: false };
  }

  const id = `utok_${crypto.randomBytes(5).toString('hex')}`;
  await q(
    `INSERT INTO vault_universal_tokens
       (id, tenant_id, label, environment, token_prefix, token_hash, allowed_providers, allowed_methods, rate_limit_per_min, is_eternal, expires_at, unlimited_quota, active, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12,TRUE,now())`,
    [id, params.tenantId, params.label, envPrefix, tokenPrefix, tokenHash, JSON.stringify(providers), JSON.stringify(methods), rpm, isEternal, expiresAt, unlimitedQuota]
  );
  const inserted = asRows(await q('SELECT * FROM vault_universal_tokens WHERE id = $1', [id]));
  return { rawToken, record: inserted[0], alreadyExisted: false };
}

export async function verifyTenantUniversalToken(rawToken: string): Promise<{
  ok: boolean;
  token?: any;
  tenant?: any;
  error?: string;
}> {
  const clean = String(rawToken || '').trim();
  if (!/^univ_(live|test|iwg|iwg_inf)_[0-9a-f]+$/i.test(clean)) {
    return { ok: false, error: 'Invalid universal token format (expected univ_live_..., univ_test_..., univ_iwg_..., or univ_iwg_inf_...)' };
  }
  const hash = sha256(clean);
  const rows = asRows(
    await q('SELECT * FROM vault_universal_tokens WHERE token_hash = $1 AND active = TRUE LIMIT 1', [hash]).catch(() => [])
  );
  const token = rows[0];
  if (!token) return { ok: false, error: 'Universal token not found or revoked' };

  // Enforce expiration only if not eternal
  if (!token.is_eternal && token.expires_at && new Date(token.expires_at).getTime() < Date.now()) {
    return { ok: false, error: 'Universal token has expired' };
  }

  const tenant = await getTenantById(token.tenant_id);
  if (!tenant) return { ok: false, error: 'Associated tenant not found' };

  await q('UPDATE vault_universal_tokens SET last_used_at = now() WHERE id = $1', [token.id]).catch(() => {});
  return {
    ok: true,
    token: {
      ...token,
      is_eternal: token.is_eternal !== false,
      unlimited_quota: Boolean(token.unlimited_quota) || tenant.plan_tier === 'internal_root',
      allowed_providers: Array.isArray(token.allowed_providers)
        ? token.allowed_providers
        : JSON.parse(String(token.allowed_providers || '["*"]')),
      allowed_methods: Array.isArray(token.allowed_methods)
        ? token.allowed_methods
        : JSON.parse(String(token.allowed_methods || '["GET","POST","PUT","PATCH","DELETE"]')),
    },
    tenant,
  };
}
