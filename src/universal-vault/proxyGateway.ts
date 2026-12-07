/**
 * DUAL-MODE UNIVERSAL VAULT — HIGH-SPEED MULTI-TENANT PROXY GATEWAY & MCP SERVER
 * (src/universal-vault/proxyGateway.ts)
 *
 * - Validates `univ_live_...` / `univ_test_...` / `univ_iwg_...` via SHA-256 hash lookup
 * - Enforces sliding-window per-minute rate limits & monthly plan quotas
 * - Strictly blocks cross-tenant access (403 Forbidden if referencing another tenant's connection ID)
 * - Supports Meta, Instagram, Google Workspace, YouTube, Gemini, AND any Custom REST API (`base_url`)
 * - Inline 401 refresh-and-retry when `refresh_token` is present
 * - Exposes MCP-compatible JSON-RPC 2.0 tool discovery (`tools/list`) & execution (`tools/call`)
 */

import crypto from 'node:crypto';
import { q } from '../../server/src/db/index.ts';
import {
  asRows,
  verifyTenantUniversalToken,
  getDecryptedTenantConnection,
} from './envelopeCrypto.ts';
import {
  getHealthyPoolKeys,
  markPoolKeyCooldown,
  recordPoolKeySuccess,
} from './keyPool.ts';
import { refreshTenantOAuthConnection, runTenantScopeDoctor } from './refresherWorker.ts';

const GRAPH_FB = 'https://graph.facebook.com/v21.0';

// Sliding-window 60-second rate limiter per tokenId
const rateBuckets = new Map<string, number[]>();

function checkRateLimit(tokenId: string, limitPerMin: number): { ok: boolean; remaining: number } {
  const now = Date.now();
  const windowStart = now - 60_000;
  const timestamps = (rateBuckets.get(tokenId) || []).filter((ts) => ts > windowStart);
  if (timestamps.length >= limitPerMin) {
    rateBuckets.set(tokenId, timestamps);
    return { ok: false, remaining: 0 };
  }
  timestamps.push(now);
  rateBuckets.set(tokenId, timestamps);
  return { ok: true, remaining: Math.max(0, limitPerMin - timestamps.length) };
}

async function checkMonthlyQuota(tenant: any): Promise<{ ok: boolean; used: number; limit: number }> {
  if (tenant.plan_tier === 'internal_root') {
    return { ok: true, used: 0, limit: 999_999_999 };
  }
  const rows = asRows(
    await q(
      `SELECT COUNT(*)::int AS cnt FROM vault_usage_ledger
       WHERE tenant_id = $1 AND created_at >= date_trunc('month', now())`,
      [tenant.id]
    ).catch(() => [{ cnt: 0 }])
  );
  const used = Number(rows[0]?.cnt || 0);
  const limit = Number(tenant.monthly_quota || 25_000);
  return { ok: used < limit, used, limit };
}

function logUsageAsync(entry: {
  tenantId: string;
  tokenId: string;
  connectionId?: string | null;
  provider: string;
  method: string;
  endpointPath: string;
  statusCode: number;
  latencyMs: number;
  errorDetail?: string | null;
}): void {
  void q(
    `INSERT INTO vault_usage_ledger
       (id, tenant_id, token_id, connection_id, provider, method, endpoint_path, status_code, latency_ms, error_detail, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())`,
    [
      `ul_${crypto.randomBytes(5).toString('hex')}`,
      entry.tenantId,
      entry.tokenId,
      entry.connectionId || null,
      entry.provider,
      entry.method,
      entry.endpointPath.slice(0, 240),
      entry.statusCode,
      entry.latencyMs,
      entry.errorDetail ? entry.errorDetail.slice(0, 300) : null,
    ]
  ).catch(() => {});
}

export async function executeUniversalProxy(opts: {
  rawToken: string;
  provider: string;
  subPath: string;
  method: string;
  queryString: string;
  body?: any;
  requestedConnectionId?: string | null;
}): Promise<{ status: number; data: any }> {
  const startedAt = Date.now();
  const auth = await verifyTenantUniversalToken(opts.rawToken);
  if (!auth.ok || !auth.token || !auth.tenant) {
    return { status: 401, data: { ok: false, error: auth.error || 'Unauthorized' } };
  }

  const { token, tenant } = auth;
  const method = opts.method.toUpperCase();

  // 1. Cross-Tenant Isolation Check: if caller explicitly specifies a connectionId, verify it belongs to THIS tenant!
  if (opts.requestedConnectionId) {
    const connCheck = asRows(
      await q('SELECT id, tenant_id FROM vault_provider_connections WHERE id = $1 LIMIT 1', [
        opts.requestedConnectionId,
      ]).catch(() => [])
    );
    if (connCheck[0] && connCheck[0].tenant_id !== tenant.id) {
      logUsageAsync({
        tenantId: tenant.id,
        tokenId: token.id,
        connectionId: opts.requestedConnectionId,
        provider: opts.provider,
        method,
        endpointPath: opts.subPath,
        statusCode: 403,
        latencyMs: Date.now() - startedAt,
        errorDetail: 'Cross-tenant connection reference blocked',
      });
      return {
        status: 403,
        data: {
          ok: false,
          error: 'Forbidden: cross-tenant connection access is strictly blocked by envelope isolation.',
        },
      };
    }
  }

  // 2. Scope checks (provider + HTTP method)
  const allowedProviders: string[] = token.allowed_providers || ['*'];
  if (!allowedProviders.includes('*') && !allowedProviders.includes(opts.provider)) {
    return { status: 403, data: { ok: false, error: `Token is not authorized for provider "${opts.provider}"` } };
  }
  const allowedMethods: string[] = token.allowed_methods || ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
  if (!allowedMethods.includes('*') && !allowedMethods.includes(method)) {
    return { status: 403, data: { ok: false, error: `HTTP method "${method}" is not allowed for this token` } };
  }

  // 3. Sliding-window per-minute rate limit & monthly quota (bypassed for unlimited_quota / eternal internal_root agents)
  const isUnlimited = Boolean(token.unlimited_quota) || tenant.plan_tier === 'internal_root';
  if (!isUnlimited) {
    const rpm = Math.min(Number(token.rate_limit_per_min || 120), Number(tenant.rate_limit_per_min || 120));
    const rl = checkRateLimit(token.id, rpm);
    if (!rl.ok) {
      return { status: 429, data: { ok: false, error: `Rate limit exceeded (${rpm} req/min)` } };
    }
    const quota = await checkMonthlyQuota(tenant);
    if (!quota.ok) {
      return {
        status: 402,
        data: { ok: false, error: `Monthly plan quota exceeded (${quota.used}/${quota.limit}). Upgrade plan tier.` },
      };
    }
  }

  // 4. Decrypt ONLY this tenant's connection using its wrapped DEK
  let conn = await getDecryptedTenantConnection(tenant.id, opts.provider);
  if (!conn) {
    return {
      status: 404,
      data: { ok: false, error: `Provider "${opts.provider}" is not connected for tenant "${tenant.slug}".` },
    };
  }

  const doUpstreamCall = async (connection: NonNullable<typeof conn>, overrideKey?: string) => {
    const cleanSub = String(opts.subPath || '').replace(/^\/+/, '');
    const qs = opts.queryString ? (opts.queryString.startsWith('?') ? opts.queryString : `?${opts.queryString}`) : '';
    const headers: Record<string, string> = { Accept: 'application/json' };
    let targetUrl = '';

    if (connection.provider === 'meta' || connection.provider === 'instagram') {
      const accessToken = overrideKey || String(connection.secret.access_token || '');
      if (!accessToken) return { missingAuth: true, status: 401, data: { ok: false, error: 'Meta token missing' } };
      const sep = qs ? '&' : '?';
      targetUrl = `${GRAPH_FB}/${cleanSub}${qs}${sep}access_token=${encodeURIComponent(accessToken)}`;
    } else if (connection.provider === 'google_workspace' || connection.provider === 'youtube') {
      const accessToken = overrideKey || String(connection.secret.access_token || '');
      if (!accessToken) {
        return { missingAuth: true, status: 401, data: { ok: false, error: `${connection.provider} OAuth not authorized yet` } };
      }
      const base = connection.base_url || (connection.provider === 'youtube' ? 'https://www.googleapis.com/youtube/v3' : 'https://www.googleapis.com');
      targetUrl = `${base.replace(/\/+$/, '')}/${cleanSub}${qs}`;
      headers.Authorization = `Bearer ${accessToken}`;
    } else {
      // Custom REST API / Gemini / Stripe / GitHub / OpenAI
      const base = String(connection.base_url || '').replace(/\/+$/, '');
      if (!base) return { missingAuth: false, status: 400, data: { ok: false, error: 'Connection missing base_url' } };
      targetUrl = cleanSub ? `${base}/${cleanSub}${qs}` : `${base}${qs}`;
      const apiKey = overrideKey || String(connection.secret.api_key || connection.secret.access_token || '');
      const queryParam = String(connection.secret.query_param || '');
      const headerName = String(connection.secret.header_name || 'Authorization');
      if (apiKey) {
        if (queryParam) {
          const sep = targetUrl.includes('?') ? '&' : '?';
          targetUrl = `${targetUrl}${sep}${encodeURIComponent(queryParam)}=${encodeURIComponent(apiKey)}`;
        } else if (headerName.toLowerCase() === 'authorization' && connection.auth_type === 'bearer') {
          headers.Authorization = `Bearer ${apiKey}`;
        } else {
          headers[headerName] = apiKey;
        }
      }
    }

    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(20000) };
    if (method !== 'GET' && method !== 'HEAD' && opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    }

    const res = await fetch(targetUrl, init);
    const data: any = await res.json().catch(async () => ({ raw: await res.text().catch(() => '') }));
    return { missingAuth: false, status: res.status, data };
  };

  // Sub-50ms Multi-Key Pool Auto-Failover on HTTP 429 / 403 / 503
  const poolKeys = await getHealthyPoolKeys(tenant.id, opts.provider);
  let result: { missingAuth: boolean; status: number; data: any };

  if (poolKeys.length > 0) {
    result = { missingAuth: false, status: 503, data: { ok: false, error: 'All pooled keys exhausted' } };
    for (const pk of poolKeys) {
      result = await doUpstreamCall(conn, pk.secretKey);
      if (result.status === 429 || result.status === 403 || result.status === 503) {
        markPoolKeyCooldown(tenant.id, opts.provider, pk.id, 60_000);
        continue;
      }
      if (result.status < 400) {
        recordPoolKeySuccess(tenant.id, opts.provider, pk.id);
      }
      break;
    }
  } else {
    result = await doUpstreamCall(conn);
  }

  // 5. Transparent Inline 401 Refresh-and-Retry once if refresh_token exists
  if (result.status === 401 && conn.secret.refresh_token) {
    const refreshed = await refreshTenantOAuthConnection(tenant.id, opts.provider);
    if (refreshed) {
      conn = (await getDecryptedTenantConnection(tenant.id, opts.provider)) || conn;
      result = await doUpstreamCall(conn);
    }
  }

  // 6. Trigger AI Scope Doctor on 401 / 403 / Meta Code 190
  const metaCode = Number(result.data?.error?.code || 0);
  if (result.status === 401 || result.status === 403 || metaCode === 190) {
    const errMsg = result.data?.error?.message || result.data?.error || `HTTP ${result.status}`;
    const diagnosis = await runTenantScopeDoctor({
      tenantId: tenant.id,
      connectionId: conn.id,
      provider: opts.provider,
      statusCode: result.status,
      errorMessage: String(errMsg),
    });
    result.data = { ...result.data, ai_scope_doctor: diagnosis };
  }

  logUsageAsync({
    tenantId: tenant.id,
    tokenId: token.id,
    connectionId: conn.id,
    provider: opts.provider,
    method,
    endpointPath: opts.subPath,
    statusCode: result.status,
    latencyMs: Date.now() - startedAt,
    errorDetail: result.status >= 400 ? String(result.data?.error?.message || result.data?.error || '') : null,
  });

  return { status: result.status, data: result.data };
}

/**
 * MCP-Compatible JSON-RPC 2.0 Tool Discovery & Execution (`POST /api/v1/universal/mcp`)
 */
export async function handleUniversalMcpRequest(rawToken: string, rpcBody: any): Promise<{ status: number; data: any }> {
  const auth = await verifyTenantUniversalToken(rawToken);
  if (!auth.ok || !auth.token || !auth.tenant) {
    return {
      status: 401,
      data: { jsonrpc: '2.0', id: rpcBody?.id ?? null, error: { code: -32001, message: auth.error || 'Unauthorized' } },
    };
  }

  const rpcId = rpcBody?.id ?? 1;
  const rpcMethod = String(rpcBody?.method || 'tools/list');
  const { tenant, token } = auth;

  if (rpcMethod === 'tools/list') {
    const conns = asRows(
      await q('SELECT id, provider, display_name, auth_type, health_status FROM vault_provider_connections WHERE tenant_id = $1', [
        tenant.id,
      ]).catch(() => [])
    );
    const allowed: string[] = token.allowed_providers || ['*'];
    const tools = conns
      .filter((c: any) => allowed.includes('*') || allowed.includes(c.provider))
      .map((c: any) => ({
        name: `vault_${c.provider}_request`,
        description: `Execute an authenticated API request against ${c.display_name} (${c.provider}) via Universal Token Vault.`,
        inputSchema: {
          type: 'object',
          properties: {
            method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], default: 'GET' },
            path: { type: 'string', description: 'Relative upstream API path (e.g. "me?fields=id,name")' },
            body: { type: 'object', description: 'Optional JSON request payload' },
          },
          required: ['path'],
        },
      }));

    return {
      status: 200,
      data: {
        jsonrpc: '2.0',
        id: rpcId,
        result: { tenant: tenant.slug, plan_tier: tenant.plan_tier, tools },
      },
    };
  }

  if (rpcMethod === 'tools/call') {
    const toolName = String(rpcBody?.params?.name || '');
    const args = rpcBody?.params?.arguments || {};
    const m = toolName.match(/^vault_([a-z0-9_-]+)_request$/i);
    if (!m) {
      return {
        status: 400,
        data: { jsonrpc: '2.0', id: rpcId, error: { code: -32602, message: `Unknown MCP tool "${toolName}"` } },
      };
    }
    const provider = m[1];
    const rawPath = String(args.path || '');
    const [subPath, qs = ''] = rawPath.split('?');
    const proxied = await executeUniversalProxy({
      rawToken,
      provider,
      subPath,
      method: String(args.method || 'GET'),
      queryString: qs,
      body: args.body,
    });
    return {
      status: 200,
      data: {
        jsonrpc: '2.0',
        id: rpcId,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ httpStatus: proxied.status, data: proxied.data }) }],
          isError: proxied.status >= 400,
        },
      },
    };
  }

  return {
    status: 400,
    data: { jsonrpc: '2.0', id: rpcId, error: { code: -32601, message: `Unsupported MCP method "${rpcMethod}"` } },
  };
}
