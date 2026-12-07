import React, { useEffect, useState } from 'react';

interface TenantMeta {
  id: string;
  slug: string;
  name: string;
  plan_tier: string;
  monthly_quota: number;
  rate_limit_per_min: number;
  monthly_used: number;
}

interface ConnectionMeta {
  id: string;
  provider: string;
  display_name: string;
  auth_type: string;
  base_url: string | null;
  scopes: string[];
  expires_at: string | null;
  health_status: string;
  last_error: string | null;
  ai_diagnosis: string | null;
}

interface TokenMeta {
  id: string;
  label: string;
  environment: string;
  token_prefix: string;
  allowed_providers: string[];
  allowed_methods: string[];
  rate_limit_per_min: number | null;
  is_eternal?: boolean;
  expires_at?: string | null;
  unlimited_quota?: boolean;
  last_used_at: string | null;
}

interface PoolKeyMeta {
  id: string;
  provider: string;
  label: string;
  priority: number;
  rpm_limit: number;
  total_calls: number;
  failover_count: number;
  status: string;
  cooldown_remaining_sec: number;
}

interface UsageRow {
  id: string;
  provider: string;
  method: string;
  endpoint_path: string;
  status_code: number;
  latency_ms: number;
  error_detail: string | null;
  created_at: string;
}

const PROVIDER_CHOICES = ['meta', 'instagram', 'google_workspace', 'youtube', 'gemini', 'custom'];
const METHOD_CHOICES = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

export const UniversalTokenVaultPage: React.FC = () => {
  const [saasToken, setSaasToken] = useState<string>(
    () => localStorage.getItem('iwg_vault_saas_token') || localStorage.getItem('iwg_token') || ''
  );
  const [tenant, setTenant] = useState<TenantMeta | null>(null);
  const [connections, setConnections] = useState<ConnectionMeta[]>([]);
  const [tokens, setTokens] = useState<TokenMeta[]>([]);
  const [keyPool, setKeyPool] = useState<PoolKeyMeta[]>([]);
  const [usage, setUsage] = useState<UsageRow[]>([]);
  const [callbacks, setCallbacks] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState('');

  // Eternal Batch Factory & Pool State
  const [batchBaseName, setBatchBaseName] = useState('iwg-swarm-agent');
  const [batchCount, setBatchCount] = useState(10);
  const [batchOutput, setBatchOutput] = useState<Array<{ label: string; rawToken: string | null }>>([]);
  const [poolProvider, setPoolProvider] = useState('gemini');
  const [poolLabel, setPoolLabel] = useState('');
  const [poolKeyInput, setPoolKeyInput] = useState('');

  // Mode B Self-Serve SaaS Auth State
  const [authMode, setAuthMode] = useState<'signup' | 'login'>('signup');
  const [orgName, setOrgName] = useState('');
  const [orgSlug, setOrgSlug] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Mint Wizard State
  const [showMintModal, setShowMintModal] = useState(false);
  const [mintLabel, setMintLabel] = useState('');
  const [mintEnv, setMintEnv] = useState<'live' | 'test' | 'iwg'>('live');
  const [mintProviders, setMintProviders] = useState<string[]>(['meta', 'gemini']);
  const [mintMethods, setMintMethods] = useState<string[]>(['GET', 'POST']);
  const [mintRpm, setMintRpm] = useState(120);
  const [mintedSecret, setMintedSecret] = useState<string | null>(null);
  const [snippetTab, setSnippetTab] = useState<'curl' | 'ts' | 'py' | 'mcp'>('curl');

  // Custom REST API Connector State
  const [customProvider, setCustomProvider] = useState('stripe');
  const [customBaseUrl, setCustomBaseUrl] = useState('https://api.stripe.com/v1');
  const [customKey, setCustomKey] = useState('');
  const [customAuthType, setCustomAuthType] = useState<'bearer' | 'api_key'>('bearer');

  const loadWorkspace = async (tokenOverride?: string) => {
    const activeTok = tokenOverride ?? saasToken;
    if (!activeTok) {
      setTenant(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/v1/vault/overview', {
        headers: { Authorization: `Bearer ${activeTok}` },
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok) {
        setTenant(data.tenant);
        setConnections(data.connections || []);
        setTokens(data.tokens || []);
        setKeyPool(data.keyPool || []);
        setUsage(data.usage || []);
        setCallbacks(data.oauthCallbacks || {});
      } else {
        setTenant(null);
      }
    } catch {
      setTenant(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadWorkspace();
  }, [saasToken]);

  const handleSaasAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner('');
    const endpoint = authMode === 'signup' ? '/api/v1/vault/auth/signup' : '/api/v1/vault/auth/login';
    const body =
      authMode === 'signup'
        ? { name: orgName, slug: orgSlug || orgName, email, password, planTier: 'starter' }
        : { email, password };
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.sessionToken) {
      localStorage.setItem('iwg_vault_saas_token', data.sessionToken);
      setSaasToken(data.sessionToken);
      setBanner(`Signed into workspace "${data.tenant?.name}" (${data.tenant?.slug})!`);
    } else {
      setBanner(data?.error || 'Authentication failed');
    }
  };

  const handleSaveCustomConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customProvider || !customBaseUrl || !customKey) return;
    const res = await fetch('/api/v1/vault/connections/custom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${saasToken}` },
      body: JSON.stringify({
        provider: customProvider,
        displayName: `${customProvider.toUpperCase()} Custom REST API`,
        baseUrl: customBaseUrl,
        apiKey: customKey,
        authType: customAuthType,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.ok) {
      setCustomKey('');
      setBanner(`Encrypted "${customProvider}" under your tenant's unique AES-256-GCM DEK!`);
      await loadWorkspace();
    } else {
      setBanner(data?.error || 'Failed to save custom connection');
    }
  };

  const handleMintToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mintLabel.trim()) return;
    const res = await fetch('/api/v1/vault/tokens/mint', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${saasToken}` },
      body: JSON.stringify({
        label: mintLabel.trim(),
        environment: tenant?.plan_tier === 'internal_root' ? 'iwg' : mintEnv,
        allowedProviders: mintProviders.length ? mintProviders : ['*'],
        allowedMethods: mintMethods.length ? mintMethods : ['GET', 'POST'],
        rateLimitPerMin: mintRpm,
        rotateIfExists: true,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.rawToken) {
      setMintedSecret(data.rawToken);
      setBanner(`Minted ${data.record?.token_prefix}... — copy it now (only the SHA-256 hash is stored)!`);
      await loadWorkspace();
    } else {
      setBanner(data?.error || 'Mint failed');
    }
  };

  const handleBatchMintEternal = async (countOverride?: number) => {
    const qty = countOverride ?? batchCount;
    const res = await fetch('/api/v1/vault/factory/mint', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${saasToken}` },
      body: JSON.stringify({
        agentName: batchBaseName.trim() || 'iwg-agent',
        count: qty,
        allowedProviders: ['*'],
        rotateIfExists: true,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.ok) {
      setBatchOutput(data.tokens || []);
      setBanner(`Minted ${data.count} ETERNAL (never-expiring, unlimited-quota) agent token(s)!`);
      await loadWorkspace();
    } else {
      setBanner(data?.error || 'Factory mint failed');
    }
  };

  const handleAddPoolKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!poolKeyInput.trim()) return;
    const res = await fetch('/api/v1/vault/pool/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${saasToken}` },
      body: JSON.stringify({
        provider: poolProvider,
        label: poolLabel.trim() || `${poolProvider}-backup-${Date.now().toString(36)}`,
        apiKey: poolKeyInput.trim(),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.ok) {
      setPoolKeyInput('');
      setPoolLabel('');
      setBanner(`Added backup key "${data.label}" to ${data.provider.toUpperCase()} Zero-Exhaustion Failover Pool!`);
      await loadWorkspace();
    } else {
      setBanner(data?.error || 'Failed to add pool key');
    }
  };

  const handleTest429Failover = async () => {
    const res = await fetch('/api/v1/vault/pool/test-failover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${saasToken}` },
      body: JSON.stringify({ provider: 'gemini' }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.ok) {
      setBanner(
        `429 Failover PASSED in ${data.failoverLatencyMs} ms (<50ms): swapped "${data.primaryLabel}" -> "${data.backupLabel}"!`
      );
      await loadWorkspace();
    } else {
      setBanner(data?.error || 'Failover test failed');
    }
  };

  const buildSnippet = (tok: string) => {
    const sampleProvider = mintProviders[0] || 'meta';
    if (snippetTab === 'curl') {
      return `curl -H "Authorization: Bearer ${tok}" \\\n  "https://voice.iwillglobal.com/api/v1/universal/proxy/${sampleProvider}/me"`;
    }
    if (snippetTab === 'ts') {
      return `const res = await fetch("https://voice.iwillglobal.com/api/v1/universal/proxy/${sampleProvider}/me", {\n  headers: { Authorization: "Bearer ${tok}" }\n});\nconsole.log(await res.json());`;
    }
    if (snippetTab === 'py') {
      return `import requests\nr = requests.get(\n  "https://voice.iwillglobal.com/api/v1/universal/proxy/${sampleProvider}/me",\n  headers={"Authorization": "Bearer ${tok}"}\n)\nprint(r.json())`;
    }
    return JSON.stringify(
      {
        mcpServers: {
          'iwg-universal-vault': {
            url: 'https://voice.iwillglobal.com/api/v1/universal/mcp',
            headers: { Authorization: `Bearer ${tok}` },
          },
        },
      },
      null,
      2
    );
  };

  // Public SaaS Landing / Signup View when unauthenticated
  if (!loading && !tenant) {
    return (
      <div style={{ minHeight: '100vh', background: '#050b1f', color: '#f8fafc', padding: '2.5rem 1.25rem' }}>
        <div style={{ maxWidth: '1040px', margin: '0 auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '2rem', alignItems: 'center' }}>
          <div>
            <div style={{ display: 'inline-block', padding: '0.35rem 0.85rem', borderRadius: '999px', background: 'rgba(200,150,62,0.18)', border: '1px solid #c8963e', color: '#ffd88a', fontSize: '0.76rem', fontWeight: 800, marginBottom: '1rem' }}>
              UNIVERSAL TOKEN CLOUD · AES-256-GCM ENVELOPE VAULT
            </div>
            <h1 style={{ fontSize: '2.35rem', lineHeight: 1.12, fontWeight: 900, margin: '0 0 1rem' }}>
              One Universal API Token for Every OAuth App &amp; AI Agent.
            </h1>
            <p style={{ color: '#94a3b8', fontSize: '1.02rem', lineHeight: 1.6, marginBottom: '1.5rem' }}>
              Connect Meta, Instagram, Google Calendar, Gmail, YouTube, and custom REST APIs once. Mint scoped <code>univ_live_...</code> keys with automatic token refresh, Gemini AI Scope Doctor, and native MCP tool discovery.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0.75rem' }}>
              {[
                { name: 'Starter', price: '$29/mo', quota: '25k req/mo' },
                { name: 'Growth', price: '$99/mo', quota: '250k req/mo' },
                { name: 'Enterprise', price: '$399/mo', quota: '2M+ req/mo' },
              ].map((pl) => (
                <div key={pl.name} style={{ background: '#0e1736', border: '1px solid #1e3163', borderRadius: '12px', padding: '0.9rem' }}>
                  <div style={{ fontSize: '0.78rem', color: '#38bdf8', fontWeight: 800 }}>{pl.name}</div>
                  <div style={{ fontSize: '1.2rem', fontWeight: 900, color: '#fff', margin: '0.2rem 0' }}>{pl.price}</div>
                  <div style={{ fontSize: '0.74rem', color: '#94a3b8' }}>{pl.quota}</div>
                </div>
              ))}
            </div>
          </div>

          <div style={{ background: '#0e1736', border: '1.5px solid #243566', borderRadius: '16px', padding: '1.75rem' }}>
            <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.25rem' }}>
              <button type="button" onClick={() => setAuthMode('signup')} style={{ flex: 1, padding: '0.55rem', borderRadius: '8px', border: 'none', fontWeight: 800, cursor: 'pointer', background: authMode === 'signup' ? '#c8963e' : '#16245c', color: authMode === 'signup' ? '#051039' : '#cbd5e1' }}>
                Create Tenant Workspace
              </button>
              <button type="button" onClick={() => setAuthMode('login')} style={{ flex: 1, padding: '0.55rem', borderRadius: '8px', border: 'none', fontWeight: 800, cursor: 'pointer', background: authMode === 'login' ? '#c8963e' : '#16245c', color: authMode === 'login' ? '#051039' : '#cbd5e1' }}>
                Sign In
              </button>
            </div>
            {banner && <div style={{ marginBottom: '0.9rem', padding: '0.65rem', borderRadius: '8px', background: 'rgba(239,68,68,0.16)', color: '#fecaca', fontSize: '0.84rem' }}>{banner}</div>}
            <form onSubmit={handleSaasAuth} style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
              {authMode === 'signup' && (
                <>
                  <input required placeholder="Organization Name (e.g. Acme AI Labs)" value={orgName} onChange={(e) => setOrgName(e.target.value)} style={{ padding: '0.7rem', borderRadius: '8px', background: '#070e26', border: '1px solid #2c3e75', color: '#fff' }} />
                  <input placeholder="Workspace Slug (e.g. acme-ai)" value={orgSlug} onChange={(e) => setOrgSlug(e.target.value)} style={{ padding: '0.7rem', borderRadius: '8px', background: '#070e26', border: '1px solid #2c3e75', color: '#fff' }} />
                </>
              )}
              <input required type="email" placeholder="Work Email" value={email} onChange={(e) => setEmail(e.target.value)} style={{ padding: '0.7rem', borderRadius: '8px', background: '#070e26', border: '1px solid #2c3e75', color: '#fff' }} />
              <input required type="password" placeholder="Password (6+ chars)" value={password} onChange={(e) => setPassword(e.target.value)} style={{ padding: '0.7rem', borderRadius: '8px', background: '#070e26', border: '1px solid #2c3e75', color: '#fff' }} />
              <button type="submit" style={{ padding: '0.75rem', borderRadius: '10px', border: 'none', background: 'linear-gradient(135deg,#c8963e,#f3cf7a)', color: '#051039', fontWeight: 900, cursor: 'pointer' }}>
                {authMode === 'signup' ? 'Provision Isolated Envelope Vault →' : 'Open Developer Console →'}
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ padding: '1.5rem', color: '#f8fafc', maxWidth: '1420px', margin: '0 auto' }}>
      {/* Header & Tenant Switcher */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', marginBottom: '1.4rem' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
            <h1 style={{ margin: 0, fontSize: '1.6rem', fontWeight: 900 }}>🔐 Universal Token Cloud</h1>
            {tenant && (
              <span style={{ padding: '0.25rem 0.7rem', borderRadius: '999px', fontSize: '0.74rem', fontWeight: 800, background: tenant.plan_tier === 'internal_root' ? 'rgba(200,150,62,0.22)' : 'rgba(56,189,248,0.18)', border: `1px solid ${tenant.plan_tier === 'internal_root' ? '#c8963e' : '#38bdf8'}`, color: tenant.plan_tier === 'internal_root' ? '#ffd88a' : '#7dd3fc' }}>
                {tenant.name} ({tenant.slug}) · {tenant.plan_tier.toUpperCase()}
              </span>
            )}
          </div>
          <p style={{ margin: '0.3rem 0 0', color: '#94a3b8', fontSize: '0.88rem' }}>
            Per-Tenant AES-256-GCM Envelope Encryption · Auto-Refreshing Proxy Gateway · MCP Agent Server
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => {
              setMintedSecret(null);
              setShowMintModal(true);
            }}
            style={{ padding: '0.65rem 1.2rem', borderRadius: '8px', border: 'none', background: 'linear-gradient(135deg,#c8963e,#f3cf7a)', color: '#051039', fontWeight: 900, cursor: 'pointer' }}
          >
            + Mint Universal Token
          </button>
          <button
            type="button"
            onClick={() => {
              localStorage.removeItem('iwg_vault_saas_token');
              setSaasToken('');
            }}
            style={{ padding: '0.65rem 0.95rem', borderRadius: '8px', border: '1px solid #334155', background: '#0f172a', color: '#cbd5e1', fontWeight: 700, cursor: 'pointer' }}
          >
            Switch Tenant
          </button>
        </div>
      </div>

      {banner && (
        <div style={{ padding: '0.85rem 1.1rem', borderRadius: '10px', background: 'rgba(200,150,62,0.16)', border: '1px solid #c8963e', color: '#fef3c7', marginBottom: '1.25rem', fontSize: '0.88rem' }}>
          {banner}
        </div>
      )}

      {/* KPI Strip */}
      {tenant && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.9rem', marginBottom: '1.5rem' }}>
          {[
            { label: 'Connected Providers', val: connections.length, color: '#34d399' },
            { label: 'Active Universal Tokens', val: tokens.length, color: '#ffd88a' },
            { label: 'Monthly API Calls', val: `${tenant.monthly_used.toLocaleString()} / ${tenant.plan_tier === 'internal_root' ? '∞' : tenant.monthly_quota.toLocaleString()}`, color: '#38bdf8' },
            { label: 'Rate Limit', val: `${tenant.rate_limit_per_min} req/min`, color: '#c084fc' },
          ].map((k) => (
            <div key={k.label} style={{ background: '#111c3a', border: '1px solid #243566', borderRadius: '12px', padding: '1rem' }}>
              <div style={{ fontSize: '0.74rem', color: '#94a3b8', textTransform: 'uppercase', fontWeight: 700 }}>{k.label}</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 900, color: k.color, marginTop: '0.3rem' }}>{k.val}</div>
            </div>
          ))}
        </div>
      )}

      {/* 1-Click Provider Connection Cards */}
      <h2 style={{ fontSize: '1.08rem', fontWeight: 800, color: '#ffd88a', marginBottom: '0.85rem' }}>
        1-Click Provider Connections (Encrypted Under Tenant DEK)
      </h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(310px, 1fr))', gap: '1rem', marginBottom: '1.75rem' }}>
        {connections.map((c) => {
          const healthy = c.health_status === 'healthy';
          return (
            <div key={c.id} style={{ background: '#111c3a', border: `1px solid ${healthy ? '#10b981' : '#f59e0b'}`, borderRadius: '12px', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: '0.96rem' }}>{c.display_name}</strong>
                <span style={{ fontSize: '0.7rem', fontWeight: 800, padding: '0.2rem 0.55rem', borderRadius: '999px', background: healthy ? 'rgba(16,185,129,0.2)' : 'rgba(245,158,11,0.2)', color: healthy ? '#34d399' : '#fcd34d', textTransform: 'uppercase' }}>
                  {healthy ? '● Healthy' : '● Needs Auth'}
                </span>
              </div>
              <div style={{ fontSize: '0.76rem', color: '#94a3b8' }}>
                ID: <code style={{ color: '#7dd3fc' }}>{c.id}</code> · {c.expires_at ? `Expires ${new Date(c.expires_at).toLocaleString()}` : 'Permanent'}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
                {(c.scopes || []).slice(0, 5).map((s) => (
                  <span key={s} style={{ fontSize: '0.68rem', padding: '0.16rem 0.45rem', borderRadius: '6px', background: '#0b1430', border: '1px solid #243566', color: '#cbd5e1' }}>
                    {s.replace('https://www.googleapis.com/auth/', '')}
                  </span>
                ))}
              </div>
              {(c.ai_diagnosis || c.last_error) && (
                <div style={{ fontSize: '0.75rem', padding: '0.5rem', borderRadius: '8px', background: 'rgba(245,158,11,0.12)', color: '#fde68a' }}>
                  <strong>AI Scope Doctor:</strong> {c.ai_diagnosis || c.last_error}
                </div>
              )}
              {c.auth_type === 'oauth2' && (
                <a href={`/api/v1/vault/oauth/${c.provider}/start?token=${encodeURIComponent(saasToken)}`} style={{ marginTop: 'auto', textAlign: 'center', padding: '0.5rem', borderRadius: '8px', background: healthy ? 'rgba(56,189,248,0.16)' : '#c8963e', color: healthy ? '#7dd3fc' : '#051039', fontWeight: 800, fontSize: '0.8rem', textDecoration: 'none' }}>
                  {healthy ? 'Re-Connect in 1 Click ↗' : '⚡ Connect / Repair in 1 Click ↗'}
                </a>
              )}
            </div>
          );
        })}
      </div>

      {/* Unlimited Eternal Agent Token Factory + Zero-Exhaustion Key Pool */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '1.25rem', marginBottom: '1.75rem' }}>
        <div style={{ background: '#111c3a', border: '1.5px solid #c8963e', borderRadius: '14px', padding: '1.2rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.85rem' }}>
            <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 900, color: '#ffd88a' }}>⚡ Unlimited Eternal Agent Token Factory</h2>
            <div style={{ display: 'flex', gap: '0.35rem' }}>
              <span style={{ fontSize: '0.68rem', fontWeight: 900, padding: '0.2rem 0.55rem', borderRadius: '999px', background: 'rgba(16,185,129,0.2)', color: '#34d399' }}>EXPIRATION: NEVER (ETERNAL)</span>
              <span style={{ fontSize: '0.68rem', fontWeight: 900, padding: '0.2rem 0.55rem', borderRadius: '999px', background: 'rgba(56,189,248,0.2)', color: '#7dd3fc' }}>INTERNAL QUOTA: UNLIMITED</span>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '0.55rem', marginBottom: '0.75rem' }}>
            <input value={batchBaseName} onChange={(e) => setBatchBaseName(e.target.value)} placeholder="Agent / Swarm Base Name" style={{ padding: '0.6rem', borderRadius: '8px', background: '#0b1430', border: '1px solid #2c3e75', color: '#fff' }} />
            <input type="number" min={1} max={100} value={batchCount} onChange={(e) => setBatchCount(Number(e.target.value || 1))} placeholder="Count" style={{ padding: '0.6rem', borderRadius: '8px', background: '#0b1430', border: '1px solid #2c3e75', color: '#fff' }} />
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button type="button" onClick={() => void handleBatchMintEternal(1)} style={{ padding: '0.55rem 0.9rem', borderRadius: '8px', border: 'none', background: 'linear-gradient(135deg,#c8963e,#f3cf7a)', color: '#051039', fontWeight: 900, cursor: 'pointer', fontSize: '0.82rem' }}>
              Mint 1 Eternal Token
            </button>
            <button type="button" onClick={() => void handleBatchMintEternal(10)} style={{ padding: '0.55rem 0.85rem', borderRadius: '8px', border: '1px solid #38bdf8', background: 'rgba(2,132,199,0.2)', color: '#7dd3fc', fontWeight: 800, cursor: 'pointer', fontSize: '0.82rem' }}>
              Batch Mint 10
            </button>
            <button type="button" onClick={() => void handleBatchMintEternal(50)} style={{ padding: '0.55rem 0.85rem', borderRadius: '8px', border: '1px solid #c084fc', background: 'rgba(147,51,234,0.2)', color: '#e9d5ff', fontWeight: 800, cursor: 'pointer', fontSize: '0.82rem' }}>
              Batch Mint 50
            </button>
            <button type="button" onClick={() => void handleBatchMintEternal(batchCount)} style={{ padding: '0.55rem 0.85rem', borderRadius: '8px', border: '1px solid #475569', background: '#0f172a', color: '#cbd5e1', fontWeight: 800, cursor: 'pointer', fontSize: '0.82rem' }}>
              Mint Custom ({batchCount})
            </button>
          </div>
          {batchOutput.length > 0 && (
            <div style={{ marginTop: '0.85rem', maxHeight: '150px', overflowY: 'auto', background: '#060c22', border: '1px solid #34d399', borderRadius: '8px', padding: '0.65rem', fontFamily: 'monospace', fontSize: '0.72rem', color: '#6ee7b7' }}>
              {batchOutput.map((b) => (
                <div key={b.label}>{b.label}: {b.rawToken}</div>
              ))}
            </div>
          )}
        </div>

        <div style={{ background: '#111c3a', border: '1px solid #243566', borderRadius: '14px', padding: '1.2rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
            <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 900, color: '#fff' }}>🛡️ Upstream Key Pool &amp; Failover Tank</h2>
            <button type="button" onClick={() => void handleTest429Failover()} style={{ padding: '0.4rem 0.75rem', borderRadius: '8px', border: '1px solid #34d399', background: 'rgba(16,185,129,0.16)', color: '#34d399', fontWeight: 800, fontSize: '0.75rem', cursor: 'pointer' }}>
              Test 429 Failover (&lt;50ms)
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', marginBottom: '0.85rem', maxHeight: '155px', overflowY: 'auto' }}>
            {keyPool.map((pk) => (
              <div key={pk.id} style={{ background: '#0b1430', border: '1px solid #1e3163', borderRadius: '8px', padding: '0.55rem 0.7rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.78rem' }}>
                <div>
                  <strong style={{ color: '#ffd88a' }}>{pk.provider.toUpperCase()}</strong> · {pk.label}
                  <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>RPM Headroom: {pk.rpm_limit}/min · Calls: {pk.total_calls} · Failovers: {pk.failover_count}</div>
                </div>
                <span style={{ fontSize: '0.68rem', fontWeight: 800, color: pk.status === 'healthy' ? '#34d399' : '#fcd34d', textTransform: 'uppercase' }}>
                  {pk.status === 'healthy' ? '● Ready' : `Cooldown ${pk.cooldown_remaining_sec}s`}
                </span>
              </div>
            ))}
          </div>
          <form onSubmit={handleAddPoolKey} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 2fr auto', gap: '0.45rem' }}>
            <select value={poolProvider} onChange={(e) => setPoolProvider(e.target.value)} style={{ padding: '0.5rem', borderRadius: '8px', background: '#0b1430', border: '1px solid #2c3e75', color: '#fff', fontSize: '0.78rem' }}>
              <option value="gemini">Gemini</option>
              <option value="meta">Meta</option>
              <option value="google_workspace">Google</option>
              <option value="youtube">YouTube</option>
            </select>
            <input value={poolLabel} onChange={(e) => setPoolLabel(e.target.value)} placeholder="Backup label" style={{ padding: '0.5rem', borderRadius: '8px', background: '#0b1430', border: '1px solid #2c3e75', color: '#fff', fontSize: '0.78rem' }} />
            <input type="password" value={poolKeyInput} onChange={(e) => setPoolKeyInput(e.target.value)} placeholder="+ Add Backup Key to Pool" style={{ padding: '0.5rem', borderRadius: '8px', background: '#0b1430', border: '1px solid #2c3e75', color: '#fff', fontSize: '0.78rem' }} />
            <button type="submit" style={{ padding: '0.5rem 0.75rem', borderRadius: '8px', border: 'none', background: '#0284c7', color: '#fff', fontWeight: 800, fontSize: '0.78rem', cursor: 'pointer' }}>+ Add</button>
          </form>
        </div>
      </div>

      {/* Tokens + Custom REST API Connector */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '1.25rem', marginBottom: '1.75rem' }}>
        <div style={{ background: '#111c3a', border: '1px solid #243566', borderRadius: '14px', padding: '1.2rem' }}>
          <h2 style={{ margin: '0 0 0.85rem', fontSize: '1.05rem', fontWeight: 800 }}>🔑 Minted Universal Tokens</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            {tokens.map((t) => (
              <div key={t.id} style={{ background: '#0b1430', border: '1px solid #1e3163', borderRadius: '10px', padding: '0.75rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div>
                  <div style={{ fontWeight: 800, fontSize: '0.88rem' }}>
                    {t.label} <span style={{ color: '#94a3b8', fontSize: '0.72rem' }}>({t.environment})</span>
                    {t.is_eternal && <span style={{ marginLeft: '0.4rem', fontSize: '0.64rem', padding: '0.12rem 0.4rem', borderRadius: '999px', background: 'rgba(16,185,129,0.2)', color: '#34d399', fontWeight: 800 }}>ETERNAL</span>}
                    {t.unlimited_quota && <span style={{ marginLeft: '0.3rem', fontSize: '0.64rem', padding: '0.12rem 0.4rem', borderRadius: '999px', background: 'rgba(56,189,248,0.2)', color: '#7dd3fc', fontWeight: 800 }}>UNLIMITED</span>}
                  </div>
                  <div style={{ fontFamily: 'monospace', fontSize: '0.75rem', color: '#7dd3fc' }}>{t.token_prefix}•••••••• · {t.unlimited_quota ? '∞ req/min' : `${t.rate_limit_per_min}/min`}</div>
                </div>
                <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap' }}>
                  {(t.allowed_providers || []).map((p) => (
                    <span key={p} style={{ fontSize: '0.68rem', padding: '0.16rem 0.48rem', borderRadius: '999px', background: 'rgba(200,150,62,0.18)', color: '#ffd88a', fontWeight: 700 }}>{p}</span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div style={{ background: '#111c3a', border: '1px solid #243566', borderRadius: '14px', padding: '1.2rem' }}>
          <h2 style={{ margin: '0 0 0.85rem', fontSize: '1.05rem', fontWeight: 800 }}>🧩 Connect Custom REST API / Bearer Key</h2>
          <form onSubmit={handleSaveCustomConnection} style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.55rem' }}>
              <input value={customProvider} onChange={(e) => setCustomProvider(e.target.value)} placeholder="Provider slug (e.g. stripe, hubspot)" style={{ padding: '0.6rem', borderRadius: '8px', background: '#0b1430', border: '1px solid #2c3e75', color: '#fff' }} />
              <select value={customAuthType} onChange={(e) => setCustomAuthType(e.target.value as any)} style={{ padding: '0.6rem', borderRadius: '8px', background: '#0b1430', border: '1px solid #2c3e75', color: '#fff' }}>
                <option value="bearer">Authorization: Bearer</option>
                <option value="api_key">API Key Header</option>
              </select>
            </div>
            <input value={customBaseUrl} onChange={(e) => setCustomBaseUrl(e.target.value)} placeholder="Upstream Base URL (https://api.example.com/v1)" style={{ padding: '0.6rem', borderRadius: '8px', background: '#0b1430', border: '1px solid #2c3e75', color: '#fff' }} />
            <input type="password" value={customKey} onChange={(e) => setCustomKey(e.target.value)} placeholder="Secret API Key or Bearer Token" style={{ padding: '0.6rem', borderRadius: '8px', background: '#0b1430', border: '1px solid #2c3e75', color: '#fff' }} />
            <button type="submit" style={{ padding: '0.65rem', borderRadius: '8px', border: 'none', background: '#0284c7', color: '#fff', fontWeight: 800, cursor: 'pointer' }}>
              Encrypt &amp; Attach to Universal Proxy
            </button>
          </form>
          <div style={{ marginTop: '0.85rem', fontSize: '0.73rem', color: '#94a3b8' }}>
            <strong>MCP Server Endpoint:</strong> <code style={{ color: '#7dd3fc' }}>POST https://voice.iwillglobal.com/api/v1/universal/mcp</code>
            {Object.entries(callbacks).map(([k, v]) => (
              <div key={k} style={{ marginTop: '0.2rem', wordBreak: 'break-all' }}><span style={{ color: '#ffd88a' }}>{k}:</span> <code>{v}</code></div>
            ))}
          </div>
        </div>
      </div>

      {/* Real-Time Usage & Latency Ledger */}
      <div style={{ background: '#111c3a', border: '1px solid #243566', borderRadius: '14px', padding: '1.2rem' }}>
        <h2 style={{ margin: '0 0 0.85rem', fontSize: '1.05rem', fontWeight: 800 }}>📊 Real-Time Proxy Usage &amp; Latency Ledger</h2>
        {usage.length === 0 ? (
          <div style={{ color: '#94a3b8', fontSize: '0.86rem' }}>No proxy requests recorded yet. Mint a token and run your first proxy or MCP request!</div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
              <thead>
                <tr style={{ textAlign: 'left', color: '#94a3b8', borderBottom: '1px solid #243566' }}>
                  <th style={{ padding: '0.5rem' }}>Provider</th>
                  <th style={{ padding: '0.5rem' }}>Request</th>
                  <th style={{ padding: '0.5rem' }}>Status</th>
                  <th style={{ padding: '0.5rem' }}>Latency</th>
                  <th style={{ padding: '0.5rem' }}>Time</th>
                </tr>
              </thead>
              <tbody>
                {usage.map((u) => (
                  <tr key={u.id} style={{ borderBottom: '1px solid #16245c' }}>
                    <td style={{ padding: '0.5rem', fontWeight: 700, color: '#ffd88a' }}>{u.provider}</td>
                    <td style={{ padding: '0.5rem', fontFamily: 'monospace' }}>{u.method} /{u.endpoint_path}</td>
                    <td style={{ padding: '0.5rem', fontWeight: 800, color: u.status_code < 400 ? '#34d399' : '#fca5a5' }}>{u.status_code}</td>
                    <td style={{ padding: '0.5rem', color: '#7dd3fc' }}>{u.latency_ms} ms</td>
                    <td style={{ padding: '0.5rem', color: '#94a3b8' }}>{new Date(u.created_at).toLocaleTimeString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Mint Universal Token Wizard Modal */}
      {showMintModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(2,6,23,0.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '1rem' }}>
          <div style={{ maxWidth: '560px', width: '100%', background: '#111c3a', border: '1.5px solid #c8963e', borderRadius: '16px', padding: '1.5rem', maxHeight: '90vh', overflowY: 'auto' }}>
            <h3 style={{ margin: '0 0 0.85rem', color: '#ffd88a' }}>Mint Universal Token Wizard</h3>
            <form onSubmit={handleMintToken} style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
              <input required value={mintLabel} onChange={(e) => setMintLabel(e.target.value)} placeholder="Token Label (e.g. claude-mcp-agent)" style={{ padding: '0.65rem', borderRadius: '8px', background: '#0b1430', border: '1px solid #2c3e75', color: '#fff' }} />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
                <select value={mintEnv} onChange={(e) => setMintEnv(e.target.value as any)} style={{ padding: '0.6rem', borderRadius: '8px', background: '#0b1430', border: '1px solid #2c3e75', color: '#fff' }}>
                  <option value="live">Production (univ_live_...)</option>
                  <option value="test">Sandbox (univ_test_...)</option>
                </select>
                <input type="number" value={mintRpm} onChange={(e) => setMintRpm(Number(e.target.value || 120))} placeholder="Rate Limit / min" style={{ padding: '0.6rem', borderRadius: '8px', background: '#0b1430', border: '1px solid #2c3e75', color: '#fff' }} />
              </div>
              <div>
                <div style={{ fontSize: '0.78rem', color: '#cbd5e1', fontWeight: 700, marginBottom: '0.35rem' }}>Allowed Providers:</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                  {PROVIDER_CHOICES.map((p) => (
                    <label key={p} style={{ fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                      <input type="checkbox" checked={mintProviders.includes(p)} onChange={() => setMintProviders((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]))} />
                      {p}
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '0.78rem', color: '#cbd5e1', fontWeight: 700, marginBottom: '0.35rem' }}>Allowed HTTP Methods:</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                  {METHOD_CHOICES.map((m) => (
                    <label key={m} style={{ fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                      <input type="checkbox" checked={mintMethods.includes(m)} onChange={() => setMintMethods((prev) => (prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m]))} />
                      {m}
                    </label>
                  ))}
                </div>
              </div>

              {mintedSecret && (
                <div style={{ background: '#060c22', border: '1px solid #34d399', borderRadius: '10px', padding: '0.85rem' }}>
                  <div style={{ fontSize: '0.75rem', color: '#34d399', fontWeight: 800, marginBottom: '0.35rem' }}>COPY ONCE — UNIVERSAL TOKEN:</div>
                  <div style={{ fontFamily: 'monospace', fontSize: '0.8rem', wordBreak: 'break-all', color: '#fff', marginBottom: '0.75rem' }}>{mintedSecret}</div>
                  <div style={{ display: 'flex', gap: '0.35rem', marginBottom: '0.5rem' }}>
                    {(['curl', 'ts', 'py', 'mcp'] as const).map((tab) => (
                      <button key={tab} type="button" onClick={() => setSnippetTab(tab)} style={{ padding: '0.28rem 0.65rem', borderRadius: '6px', border: 'none', fontSize: '0.72rem', fontWeight: 800, cursor: 'pointer', background: snippetTab === tab ? '#c8963e' : '#16245c', color: snippetTab === tab ? '#051039' : '#cbd5e1' }}>
                        {tab.toUpperCase()}
                      </button>
                    ))}
                  </div>
                  <pre style={{ margin: 0, fontSize: '0.72rem', color: '#7dd3fc', overflowX: 'auto', whiteSpace: 'pre-wrap' }}>{buildSnippet(mintedSecret)}</pre>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem' }}>
                <button type="button" onClick={() => setShowMintModal(false)} style={{ padding: '0.55rem 1rem', borderRadius: '8px', background: '#1e293b', color: '#fff', border: 'none', cursor: 'pointer' }}>Close</button>
                <button type="submit" style={{ padding: '0.55rem 1.1rem', borderRadius: '8px', background: '#c8963e', color: '#051039', fontWeight: 900, border: 'none', cursor: 'pointer' }}>Mint Token</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
