/**
 * IWG UNIVERSAL API TOKEN VAULT — AES-256-GCM CRYPTO & POSTGRESQL STORAGE
 * (src/token-vault/cryptoVault.ts)
 *
 * - Uses 32-byte `VAULT_MASTER_KEY_HEX` from `.env` (auto-generates if absent)
 * - Encrypts all provider secrets with AES-256-GCM (random 12-byte IV + 16-byte Auth Tag)
 * - Mints scoped `iwg_univ_live_...` universal tokens storing ONLY SHA-256 hashes in PostgreSQL
 * - Auto-seeds vault on Minute 1 from existing `.env` credentials (Meta, Gemini, Google Workspace, YouTube, etc.)
 * - Optional `.env` hot-sync bridge when a token rotates
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { q, insert } from '../../server/src/db/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const VAULT_REPO_ROOT =
  path.basename(__dirname) === 'api'
    ? path.resolve(__dirname, '..')
    : path.resolve(__dirname, '..', '..');

export const PUBLIC_VAULT_BASE_URL = 'https://voice.iwillglobal.com';

export interface VaultClientRecord {
  id: string;
  client_name: string;
  token_prefix: string;
  allowed_providers: string[];
  role: string;
  active: boolean;
  last_used_at: string | null;
  created_at: string;
}

export interface ProviderCredentialPayload {
  access_token?: string;
  refresh_token?: string;
  api_key?: string;
  page_id?: string;
  ig_account_id?: string;
  app_id?: string;
  app_secret?: string;
  client_id?: string;
  client_secret?: string;
  extra?: Record<string, any>;
}

export interface DecryptedProviderRecord {
  provider: string;
  display_name: string;
  auth_type: string;
  payload: ProviderCredentialPayload;
  scopes: string[];
  expires_at: string | null;
  health_status: string;
  last_verified_at: string | null;
  last_error: string | null;
  ai_diagnosis: string | null;
  reauth_url: string | null;
  updated_at: string;
}

export function ensureVaultMasterKeyHex(): string {
  const existing = String(process.env.VAULT_MASTER_KEY_HEX || '').trim();
  if (/^[0-9a-fA-F]{64}$/.test(existing)) return existing;

  const envPath = path.join(VAULT_REPO_ROOT, '.env');
  try {
    if (fs.existsSync(envPath)) {
      const raw = fs.readFileSync(envPath, 'utf8');
      const m = raw.match(/^VAULT_MASTER_KEY_HEX=["']?([0-9a-fA-F]{64})["']?$/m);
      if (m) {
        process.env.VAULT_MASTER_KEY_HEX = m[1];
        return m[1];
      }
    }
  } catch {}

  const generated = crypto.randomBytes(32).toString('hex');
  process.env.VAULT_MASTER_KEY_HEX = generated;
  try {
    fs.appendFileSync(envPath, `\nVAULT_MASTER_KEY_HEX="${generated}"\n`, 'utf8');
    try {
      fs.chmodSync(envPath, 0o600);
    } catch {}
  } catch {}
  return generated;
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function encryptJsonPayload(payload: ProviderCredentialPayload): {
  encrypted_payload: string;
  iv_hex: string;
  auth_tag_hex: string;
} {
  const key = Buffer.from(ensureVaultMasterKeyHex(), 'hex');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    encrypted_payload: enc.toString('base64'),
    iv_hex: iv.toString('hex'),
    auth_tag_hex: tag.toString('hex'),
  };
}

export function decryptJsonPayload(encrypted_payload: string, iv_hex: string, auth_tag_hex: string): ProviderCredentialPayload {
  const key = Buffer.from(ensureVaultMasterKeyHex(), 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv_hex, 'hex'));
  decipher.setAuthTag(Buffer.from(auth_tag_hex, 'hex'));
  const dec = Buffer.concat([
    decipher.update(Buffer.from(encrypted_payload, 'base64')),
    decipher.final(),
  ]);
  return JSON.parse(dec.toString('utf8'));
}

export async function logVaultAudit(entry: {
  clientId?: string | null;
  clientName?: string | null;
  provider: string;
  action: string;
  statusCode?: number;
  detail?: string;
}): Promise<void> {
  await insert('universal_token_audit_log', {
    id: `va-${crypto.randomBytes(5).toString('hex')}`,
    client_id: entry.clientId || null,
    client_name: entry.clientName || 'system',
    provider: entry.provider,
    action: entry.action,
    status_code: entry.statusCode ?? 200,
    detail: entry.detail ? String(entry.detail).slice(0, 500) : null,
    created_at: new Date().toISOString(),
  }).catch(() => {});
}

function asRows<T = any>(res: any): T[] {
  if (Array.isArray(res)) return res as T[];
  if (Array.isArray(res?.rows)) return res.rows as T[];
  return [];
}

export async function mintUniversalClientToken(params: {
  clientName: string;
  allowedProviders: string[];
  role?: string;
  rotateIfExists?: boolean;
}): Promise<{ rawToken: string | null; client: VaultClientRecord; alreadyExisted: boolean }> {
  const cleanName = String(params.clientName || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  const existingRows = asRows(
    await q('SELECT * FROM universal_api_clients WHERE client_name = $1 LIMIT 1', [cleanName]).catch(() => [])
  );

  if (existingRows[0] && !params.rotateIfExists) {
    return {
      rawToken: null,
      client: existingRows[0] as VaultClientRecord,
      alreadyExisted: true,
    };
  }

  const rawToken = `iwg_univ_live_${crypto.randomBytes(24).toString('hex')}`;
  const tokenPrefix = rawToken.slice(0, 22);
  const tokenHash = sha256Hex(rawToken);
  const providers = params.allowedProviders.length > 0 ? params.allowedProviders : ['*'];

  if (existingRows[0]) {
    await q(
      `UPDATE universal_api_clients
       SET token_prefix = $2, token_hash = $3, allowed_providers = $4::jsonb, role = $5, active = TRUE
       WHERE client_name = $1`,
      [cleanName, tokenPrefix, tokenHash, JSON.stringify(providers), params.role || 'service']
    );
  } else {
    await insert('universal_api_clients', {
      id: `uac-${crypto.randomBytes(4).toString('hex')}`,
      client_name: cleanName,
      token_prefix: tokenPrefix,
      token_hash: tokenHash,
      allowed_providers: JSON.stringify(providers),
      role: params.role || 'service',
      active: true,
      created_at: new Date().toISOString(),
    });
  }

  const savedRows = asRows(await q('SELECT * FROM universal_api_clients WHERE client_name = $1 LIMIT 1', [cleanName]));
  await logVaultAudit({
    clientId: savedRows[0]?.id,
    clientName: cleanName,
    provider: 'vault',
    action: existingRows[0] ? 'rotate_universal_token' : 'mint_universal_token',
    detail: `Scoped providers: ${providers.join(', ')}`,
  });

  return {
    rawToken,
    client: savedRows[0] as VaultClientRecord,
    alreadyExisted: false,
  };
}

export async function verifyUniversalToken(
  rawToken: string,
  requiredProvider?: string
): Promise<{ ok: boolean; client?: VaultClientRecord; error?: string }> {
  const token = String(rawToken || '').trim();
  if (!token.startsWith('iwg_univ_live_')) {
    return { ok: false, error: 'Invalid universal token format' };
  }
  const hash = sha256Hex(token);
  const rows = asRows(
    await q('SELECT * FROM universal_api_clients WHERE token_hash = $1 AND active = TRUE LIMIT 1', [hash]).catch(() => [])
  );
  const client = rows[0] as VaultClientRecord | undefined;
  if (!client) {
    return { ok: false, error: 'Universal token not found or revoked' };
  }

  const allowed: string[] = Array.isArray(client.allowed_providers)
    ? client.allowed_providers
    : JSON.parse(String(client.allowed_providers || '["*"]'));

  if (requiredProvider && !allowed.includes('*') && !allowed.includes(requiredProvider)) {
    return { ok: false, error: `Client "${client.client_name}" is not scoped for provider "${requiredProvider}"` };
  }

  await q('UPDATE universal_api_clients SET last_used_at = now() WHERE id = $1', [client.id]).catch(() => {});
  return { ok: true, client: { ...client, allowed_providers: allowed } };
}

export async function storeProviderCredential(params: {
  provider: string;
  displayName: string;
  authType: 'oauth2' | 'api_key';
  payload: ProviderCredentialPayload;
  scopes?: string[];
  expiresAt?: string | null;
  healthStatus?: string;
  lastError?: string | null;
  aiDiagnosis?: string | null;
  reauthUrl?: string | null;
  hotSyncEnv?: boolean;
}): Promise<void> {
  const enc = encryptJsonPayload(params.payload);
  const existingRows = asRows(
    await q('SELECT provider FROM provider_credential_vault WHERE provider = $1 LIMIT 1', [params.provider]).catch(() => [])
  );

  const reauth =
    params.reauthUrl !== undefined
      ? params.reauthUrl
      : params.authType === 'oauth2'
        ? `${PUBLIC_VAULT_BASE_URL}/api/vault/oauth/${params.provider}/start`
        : null;

  if (existingRows[0]) {
    await q(
      `UPDATE provider_credential_vault
       SET display_name = $2, auth_type = $3, encrypted_payload = $4, iv_hex = $5, auth_tag_hex = $6,
           scopes = $7::jsonb, expires_at = $8, health_status = $9, last_verified_at = now(),
           last_error = $10, ai_diagnosis = $11, reauth_url = $12, updated_at = now()
       WHERE provider = $1`,
      [
        params.provider,
        params.displayName,
        params.authType,
        enc.encrypted_payload,
        enc.iv_hex,
        enc.auth_tag_hex,
        JSON.stringify(params.scopes || []),
        params.expiresAt || null,
        params.healthStatus || 'healthy',
        params.lastError || null,
        params.aiDiagnosis || null,
        reauth,
      ]
    );
  } else {
    await insert('provider_credential_vault', {
      provider: params.provider,
      display_name: params.displayName,
      auth_type: params.authType,
      encrypted_payload: enc.encrypted_payload,
      iv_hex: enc.iv_hex,
      auth_tag_hex: enc.auth_tag_hex,
      scopes: JSON.stringify(params.scopes || []),
      expires_at: params.expiresAt || null,
      health_status: params.healthStatus || 'healthy',
      last_verified_at: new Date().toISOString(),
      last_error: params.lastError || null,
      ai_diagnosis: params.aiDiagnosis || null,
      reauth_url: reauth,
      updated_at: new Date().toISOString(),
    });
  }

  if (params.hotSyncEnv) {
    hotSyncProviderToEnv(params.provider, params.payload);
  }
}

export async function getProviderCredential(provider: string): Promise<DecryptedProviderRecord | null> {
  const rows = asRows(
    await q('SELECT * FROM provider_credential_vault WHERE provider = $1 LIMIT 1', [provider]).catch(() => [])
  );
  const row = rows[0];
  if (!row) return null;
  try {
    const payload = decryptJsonPayload(row.encrypted_payload, row.iv_hex, row.auth_tag_hex);
    const scopes = Array.isArray(row.scopes) ? row.scopes : JSON.parse(String(row.scopes || '[]'));
    return {
      provider: row.provider,
      display_name: row.display_name,
      auth_type: row.auth_type,
      payload,
      scopes,
      expires_at: row.expires_at ? new Date(row.expires_at).toISOString() : null,
      health_status: row.health_status,
      last_verified_at: row.last_verified_at ? new Date(row.last_verified_at).toISOString() : null,
      last_error: row.last_error,
      ai_diagnosis: row.ai_diagnosis,
      reauth_url: row.reauth_url,
      updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export async function listProviderCredentialsMetadata(): Promise<any[]> {
  const rows = asRows(
    await q(
      `SELECT provider, display_name, auth_type, scopes, expires_at, health_status,
              last_verified_at, last_error, ai_diagnosis, reauth_url, updated_at
       FROM provider_credential_vault
       ORDER BY provider ASC`
    ).catch(() => [])
  );
  return rows.map((r: any) => ({
    ...r,
    scopes: Array.isArray(r.scopes) ? r.scopes : JSON.parse(String(r.scopes || '[]')),
  }));
}

export async function listUniversalClients(): Promise<VaultClientRecord[]> {
  const rows = asRows(
    await q(
      `SELECT id, client_name, token_prefix, allowed_providers, role, active, last_used_at, created_at
       FROM universal_api_clients
       ORDER BY created_at ASC`
    ).catch(() => [])
  );
  return rows.map((r: any) => ({
    ...r,
    allowed_providers: Array.isArray(r.allowed_providers)
      ? r.allowed_providers
      : JSON.parse(String(r.allowed_providers || '["*"]')),
  }));
}

function upsertEnvKey(envPath: string, key: string, value: string): void {
  if (!value) return;
  try {
    let raw = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
    const escaped = value.replace(/"/g, '\\"');
    const line = `${key}="${escaped}"`;
    const re = new RegExp(`^${key}=.*$`, 'm');
    raw = re.test(raw) ? raw.replace(re, line) : `${raw.trimEnd()}\n${line}\n`;
    fs.writeFileSync(envPath, raw, 'utf8');
    try {
      fs.chmodSync(envPath, 0o600);
    } catch {}
    process.env[key] = value;
  } catch {}
}

/**
 * Hot-Sync Bridge: updates `.env` whenever a vaulted token rotates without dropping active calls.
 */
export function hotSyncProviderToEnv(provider: string, payload: ProviderCredentialPayload): void {
  const envPath = path.join(VAULT_REPO_ROOT, '.env');
  if (provider === 'meta' && payload.access_token) {
    upsertEnvKey(envPath, 'FACEBOOK_PAGE_ACCESS_TOKEN', payload.access_token);
    upsertEnvKey(envPath, 'INSTAGRAM_ACCESS_TOKEN', payload.access_token);
  } else if (provider === 'gemini' && payload.api_key) {
    upsertEnvKey(envPath, 'GEMINI_API_KEY', payload.api_key);
    upsertEnvKey(envPath, 'GOOGLE_GENAI_API_KEY', payload.api_key);
  } else if (provider === 'google_workspace') {
    if (payload.access_token) upsertEnvKey(envPath, 'GOOGLE_ACCESS_TOKEN', payload.access_token);
    if (payload.refresh_token) upsertEnvKey(envPath, 'GOOGLE_REFRESH_TOKEN', payload.refresh_token);
  } else if (provider === 'youtube') {
    if (payload.access_token) upsertEnvKey(envPath, 'YOUTUBE_ACCESS_TOKEN', payload.access_token);
    if (payload.refresh_token) upsertEnvKey(envPath, 'YOUTUBE_REFRESH_TOKEN', payload.refresh_token);
  }
}

/**
 * Minute-1 Auto-Seeder:
 * 1. Ensures VAULT_MASTER_KEY_HEX exists.
 * 2. Encrypts & stores active credentials from `.env` (Meta, Gemini, Google Workspace, YouTube).
 * 3. Mints default scoped `iwg_univ_live_...` clients (`sarah-server`, `erica-server`,
 *    `iwg-social-scheduler`, `iwg-crm`, `antigravity-admin`).
 */
export async function seedVaultFromEnv(): Promise<{
  seededProviders: string[];
  mintedClients: Array<{ clientName: string; rawToken: string | null; tokenPrefix: string }>;
}> {
  ensureVaultMasterKeyHex();
  const seededProviders: string[] = [];

  // 1. Meta (Facebook Page + Instagram Business via graph.facebook.com)
  const metaToken = String(process.env.FACEBOOK_PAGE_ACCESS_TOKEN || process.env.INSTAGRAM_ACCESS_TOKEN || '').trim();
  if (metaToken) {
    await storeProviderCredential({
      provider: 'meta',
      displayName: 'Meta (Facebook Page + Instagram Business)',
      authType: 'oauth2',
      payload: {
        access_token: metaToken,
        page_id: String(process.env.FACEBOOK_PAGE_ID || '107201877374484'),
        ig_account_id: String(process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID || '17841422862447554'),
        app_id: String(process.env.META_APP_ID || '1691454712578082'),
        app_secret: String(process.env.META_APP_SECRET || ''),
      },
      scopes: [
        'pages_show_list',
        'pages_read_engagement',
        'pages_manage_posts',
        'instagram_basic',
        'instagram_content_publish',
        'instagram_manage_comments',
      ],
      expiresAt: null, // Permanent Page token (expires_at: 0)
      healthStatus: 'healthy',
    });
    seededProviders.push('meta');
  }

  // 2. Gemini API
  const geminiKey = String(
    process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY || process.env.GOOGLE_API_KEY || ''
  ).trim();
  if (geminiKey) {
    await storeProviderCredential({
      provider: 'gemini',
      displayName: 'Google Gemini AI (2.5 Pro / Flash / Live / Image)',
      authType: 'api_key',
      payload: { api_key: geminiKey },
      scopes: ['gemini.generate', 'gemini.live', 'gemini.tts.vindemiatrix', 'gemini.image'],
      expiresAt: null,
      healthStatus: 'healthy',
    });
    seededProviders.push('gemini');
  }

  // 3. Google Workspace (Calendar + Gmail)
  const gClientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
  const gRefresh = String(process.env.GOOGLE_REFRESH_TOKEN || '').trim();
  const gAccess = String(process.env.GOOGLE_ACCESS_TOKEN || '').trim();
  if (gClientId || gRefresh || gAccess) {
    await storeProviderCredential({
      provider: 'google_workspace',
      displayName: 'Google Workspace (Calendar & Gmail)',
      authType: 'oauth2',
      payload: {
        client_id: gClientId,
        client_secret: String(process.env.GOOGLE_CLIENT_SECRET || ''),
        refresh_token: gRefresh,
        access_token: gAccess,
      },
      scopes: ['https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/gmail.send'],
      expiresAt: gAccess ? new Date(Date.now() + 55 * 60 * 1000).toISOString() : null,
      healthStatus: gRefresh || gAccess ? 'healthy' : 'needs_reauth',
      lastError: gRefresh || gAccess ? null : 'OAuth consent not completed yet — click Connect in 1 Click.',
    });
    seededProviders.push('google_workspace');
  } else {
    // Seed placeholder entry so 1-click OAuth button appears in CRM immediately
    await storeProviderCredential({
      provider: 'google_workspace',
      displayName: 'Google Workspace (Calendar & Gmail)',
      authType: 'oauth2',
      payload: {},
      scopes: ['https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/gmail.send'],
      expiresAt: null,
      healthStatus: 'needs_reauth',
      lastError: 'Click Connect / Repair in 1 Click to authorize Google Calendar & Gmail.',
    });
  }

  // 4. YouTube Data API v3
  const ytRefresh = String(process.env.YOUTUBE_REFRESH_TOKEN || gRefresh || '').trim();
  const ytAccess = String(process.env.YOUTUBE_ACCESS_TOKEN || '').trim();
  await storeProviderCredential({
    provider: 'youtube',
    displayName: 'YouTube Data API v3 (Shorts & Channel)',
    authType: 'oauth2',
    payload: {
      client_id: gClientId,
      client_secret: String(process.env.GOOGLE_CLIENT_SECRET || ''),
      refresh_token: ytRefresh,
      access_token: ytAccess,
    },
    scopes: ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'],
    expiresAt: null,
    healthStatus: ytRefresh || ytAccess ? 'healthy' : 'needs_reauth',
    lastError: ytRefresh || ytAccess ? null : 'Click Connect / Repair in 1 Click to authorize YouTube Shorts uploads.',
  });
  seededProviders.push('youtube');

  // 5. Mint default 5 scoped universal clients
  const defaultClients: Array<{ clientName: string; allowedProviders: string[]; role: string }> = [
    { clientName: 'sarah-server', allowedProviders: ['gemini', 'google_workspace', 'meta'], role: 'voice_agent' },
    { clientName: 'erica-server', allowedProviders: ['gemini', 'google_workspace'], role: 'executive_assistant' },
    { clientName: 'iwg-social-scheduler', allowedProviders: ['meta', 'gemini', 'youtube'], role: 'media_engine' },
    { clientName: 'iwg-crm', allowedProviders: ['meta', 'gemini', 'google_workspace', 'youtube'], role: 'crm_app' },
    { clientName: 'antigravity-admin', allowedProviders: ['*'], role: 'master_admin' },
  ];

  const mintedClients: Array<{ clientName: string; rawToken: string | null; tokenPrefix: string }> = [];
  for (const c of defaultClients) {
    const res = await mintUniversalClientToken(c);
    mintedClients.push({
      clientName: c.clientName,
      rawToken: res.rawToken,
      tokenPrefix: res.client.token_prefix,
    });
  }

  return { seededProviders, mintedClients };
}
