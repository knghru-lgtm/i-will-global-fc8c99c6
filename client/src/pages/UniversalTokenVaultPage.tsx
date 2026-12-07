import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';

interface ProviderMeta {
  provider: string;
  display_name: string;
  auth_type: string;
  scopes: string[];
  expires_at: string | null;
  health_status: string;
  last_verified_at: string | null;
  last_error: string | null;
  ai_diagnosis: string | null;
  reauth_url: string | null;
}

interface UniversalClient {
  id: string;
  client_name: string;
  token_prefix: string;
  allowed_providers: string[];
  role: string;
  active: boolean;
  last_used_at: string | null;
  created_at: string;
}

const ALL_PROVIDER_OPTIONS = ['meta', 'gemini', 'google_workspace', 'youtube', 'ionos', 'github'];

export const UniversalTokenVaultPage: React.FC = () => {
  const [providers, setProviders] = useState<ProviderMeta[]>([]);
  const [clients, setClients] = useState<UniversalClient[]>([]);
  const [callbacks, setCallbacks] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState('');

  // Mint Modal state
  const [showMintModal, setShowMintModal] = useState(false);
  const [newClientName, setNewClientName] = useState('');
  const [selectedProviders, setSelectedProviders] = useState<string[]>(['meta', 'gemini']);
  const [mintedTokenResult, setMintedTokenResult] = useState<string | null>(null);

  // Custom API Key state
  const [customProvider, setCustomProvider] = useState('ionos');
  const [customApiKey, setCustomApiKey] = useState('');

  const loadVault = async () => {
    setLoading(true);
    try {
      const data = await api.get('/vault/overview');
      if (data?.ok) {
        setProviders(data.providers || []);
        setClients(data.clients || []);
        setCallbacks(data.oauthCallbacks || {});
      }
    } catch (err: any) {
      setBanner(`Failed to load Universal Token Vault: ${err?.message || err}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadVault();
  }, []);

  const handleRefreshNow = async () => {
    setBanner('Running proactive OAuth refresher, Meta debug_token check, and .env sync...');
    try {
      const res = await api.post('/vault/refresh-now', {});
      setBanner(
        `Vault verified: ${res?.health?.checked || 0} providers checked, ${res?.health?.refreshed || 0} proactively refreshed.`
      );
      await loadVault();
    } catch (err: any) {
      setBanner(`Refresh error: ${err?.message || err}`);
    }
  };

  const toggleProviderScope = (p: string) => {
    setSelectedProviders((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  };

  const handleMintToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newClientName.trim()) return;
    try {
      const res = await api.post('/vault/mint', {
        clientName: newClientName.trim(),
        allowedProviders: selectedProviders.length ? selectedProviders : ['*'],
        role: 'service',
        rotateIfExists: true,
      });
      if (res?.ok && res.rawToken) {
        setMintedTokenResult(res.rawToken);
        setBanner(`Minted scoped universal token for "${res.client?.client_name}". Copy it now — only the SHA-256 hash is stored!`);
        await loadVault();
      }
    } catch (err: any) {
      setBanner(`Mint failed: ${err?.message || err}`);
    }
  };

  const handleSaveCustomKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customApiKey.trim()) return;
    try {
      const res = await api.post('/vault/custom-key', {
        provider: customProvider,
        displayName: `${customProvider.toUpperCase()} API Key`,
        apiKey: customApiKey.trim(),
      });
      if (res?.ok) {
        setCustomApiKey('');
        setBanner(`Encrypted & stored ${customProvider.toUpperCase()} API key in PostgreSQL Vault.`);
        await loadVault();
      }
    } catch (err: any) {
      setBanner(`Save custom key failed: ${err?.message || err}`);
    }
  };

  const formatExpiry = (exp: string | null) => {
    if (!exp) return 'Permanent (Never Expires)';
    const diffMin = Math.round((new Date(exp).getTime() - Date.now()) / 60000);
    if (diffMin <= 0) return 'Expired — Auto-Refresh / Re-Connect';
    if (diffMin < 120) return `Expires in ${diffMin} min`;
    return `Expires in ${Math.round(diffMin / 60)} hrs`;
  };

  return (
    <div style={{ padding: '1.5rem', color: '#f8fafc', maxWidth: '1380px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', marginBottom: '1.5rem' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '1.65rem', fontWeight: 800 }}>🔐 Universal API Token Vault &amp; OAuth Broker</h1>
          <p style={{ margin: '0.3rem 0 0', color: '#94a3b8', fontSize: '0.9rem' }}>
            AES-256-GCM Encrypted PostgreSQL Vault · 1-Click OAuth Auto-Refresher · Gemini 2.5 Flash AI Scope Doctor
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => {
              setMintedTokenResult(null);
              setShowMintModal(true);
            }}
            style={{
              padding: '0.65rem 1.2rem',
              borderRadius: '8px',
              border: 'none',
              background: 'linear-gradient(135deg, #c8963e 0%, #f3cf7a 100%)',
              color: '#051039',
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            + Mint New Universal Token
          </button>
          <button
            type="button"
            onClick={handleRefreshNow}
            style={{
              padding: '0.65rem 1rem',
              borderRadius: '8px',
              border: '1px solid #38bdf8',
              background: 'rgba(2,132,199,0.2)',
              color: '#7dd3fc',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            🔄 Verify &amp; Auto-Refresh All
          </button>
        </div>
      </div>

      {banner && (
        <div style={{ padding: '0.85rem 1.1rem', borderRadius: '10px', background: 'rgba(200,150,62,0.18)', border: '1px solid #c8963e', color: '#fef3c7', marginBottom: '1.25rem', fontSize: '0.9rem' }}>
          {banner}
        </div>
      )}

      {/* Connected Providers Grid */}
      <h2 style={{ fontSize: '1.1rem', fontWeight: 800, color: '#ffd88a', marginBottom: '0.85rem' }}>
        Connected Providers &amp; 1-Click OAuth Repair
      </h2>
      {loading ? (
        <div style={{ color: '#94a3b8', marginBottom: '1.5rem' }}>Loading encrypted vault metadata...</div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '1rem', marginBottom: '1.75rem' }}>
          {providers.map((p) => {
            const healthy = p.health_status === 'healthy';
            return (
              <div key={p.provider} style={{ background: '#111c3a', border: `1px solid ${healthy ? '#10b981' : '#ef4444'}`, borderRadius: '12px', padding: '1.1rem', display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong style={{ fontSize: '1rem', color: '#fff' }}>{p.display_name}</strong>
                  <span style={{
                    padding: '0.22rem 0.65rem',
                    borderRadius: '999px',
                    fontSize: '0.72rem',
                    fontWeight: 800,
                    background: healthy ? 'rgba(16,185,129,0.2)' : 'rgba(239,68,68,0.2)',
                    color: healthy ? '#34d399' : '#fca5a5',
                    textTransform: 'uppercase',
                  }}>
                    {healthy ? '● Healthy' : '● Needs Repair'}
                  </span>
                </div>
                <div style={{ fontSize: '0.8rem', color: '#94a3b8' }}>
                  Provider ID: <code style={{ color: '#7dd3fc' }}>{p.provider}</code> · {formatExpiry(p.expires_at)}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                  {(p.scopes || []).slice(0, 6).map((s) => (
                    <span key={s} style={{ fontSize: '0.7rem', padding: '0.18rem 0.48rem', borderRadius: '6px', background: '#0b1430', border: '1px solid #243566', color: '#cbd5e1' }}>
                      {s.replace('https://www.googleapis.com/auth/', '')}
                    </span>
                  ))}
                </div>
                {(p.ai_diagnosis || p.last_error) && (
                  <div style={{ fontSize: '0.78rem', padding: '0.55rem', borderRadius: '8px', background: 'rgba(239,68,68,0.12)', color: '#fecaca', border: '1px solid rgba(239,68,68,0.35)' }}>
                    <strong>AI Scope Doctor:</strong> {p.ai_diagnosis || p.last_error}
                  </div>
                )}
                {p.auth_type === 'oauth2' && (
                  <a
                    href={`/api/vault/oauth/${p.provider}/start`}
                    style={{
                      marginTop: 'auto',
                      textAlign: 'center',
                      padding: '0.55rem 0.9rem',
                      borderRadius: '8px',
                      background: healthy ? 'rgba(56,189,248,0.16)' : 'linear-gradient(135deg, #c8963e 0%, #f3cf7a 100%)',
                      color: healthy ? '#7dd3fc' : '#051039',
                      fontWeight: 800,
                      fontSize: '0.82rem',
                      textDecoration: 'none',
                    }}
                  >
                    {healthy ? 'Re-Authorize / Refresh in 1 Click ↗' : '⚡ Connect / Repair in 1 Click ↗'}
                  </a>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Scoped Universal Tokens Table + Custom API Key Form */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '1.25rem' }}>
        <div style={{ background: '#111c3a', border: '1px solid #243566', borderRadius: '14px', padding: '1.2rem' }}>
          <h2 style={{ margin: '0 0 0.85rem', fontSize: '1.05rem', fontWeight: 800, color: '#fff' }}>
            🔑 Scoped Universal Client Tokens (`iwg_univ_live_...`)
          </h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            {clients.map((c) => (
              <div key={c.id} style={{ background: '#0b1430', border: '1px solid #1e3163', borderRadius: '10px', padding: '0.75rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontWeight: 800, color: '#fff', fontSize: '0.9rem' }}>{c.client_name} <span style={{ color: '#94a3b8', fontWeight: 600, fontSize: '0.75rem' }}>({c.role})</span></div>
                  <div style={{ fontSize: '0.75rem', color: '#7dd3fc', fontFamily: 'monospace' }}>{c.token_prefix}••••••••</div>
                </div>
                <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap' }}>
                  {(c.allowed_providers || []).map((pr) => (
                    <span key={pr} style={{ fontSize: '0.7rem', padding: '0.18rem 0.5rem', borderRadius: '999px', background: 'rgba(200,150,62,0.18)', color: '#ffd88a', fontWeight: 700 }}>
                      {pr}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div style={{ background: '#111c3a', border: '1px solid #243566', borderRadius: '14px', padding: '1.2rem' }}>
          <h2 style={{ margin: '0 0 0.85rem', fontSize: '1.05rem', fontWeight: 800, color: '#fff' }}>
            🧩 Store Custom API Key (Encrypted AES-256-GCM)
          </h2>
          <form onSubmit={handleSaveCustomKey} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <select
              value={customProvider}
              onChange={(e) => setCustomProvider(e.target.value)}
              style={{ padding: '0.6rem', borderRadius: '8px', background: '#0b1430', border: '1px solid #2c3e75', color: '#fff' }}
            >
              <option value="gemini">Gemini API Key</option>
              <option value="ionos">IONOS DNS / Cloud API Key</option>
              <option value="github">GitHub Personal Access Token</option>
              <option value="webhooks">Custom Webhook Signing Secret</option>
            </select>
            <input
              type="password"
              value={customApiKey}
              onChange={(e) => setCustomApiKey(e.target.value)}
              placeholder="Paste raw API key once (encrypted immediately)"
              style={{ padding: '0.65rem', borderRadius: '8px', background: '#0b1430', border: '1px solid #2c3e75', color: '#fff' }}
            />
            <button
              type="submit"
              style={{ padding: '0.65rem', borderRadius: '8px', border: 'none', background: '#0284c7', color: '#fff', fontWeight: 800, cursor: 'pointer' }}
            >
              Encrypt &amp; Save to Vault
            </button>
          </form>

          <div style={{ marginTop: '1.1rem', paddingTop: '0.85rem', borderTop: '1px solid #1e3163', fontSize: '0.76rem', color: '#94a3b8' }}>
            <strong style={{ color: '#cbd5e1' }}>Registered OAuth Callback URLs:</strong>
            {Object.entries(callbacks).map(([k, v]) => (
              <div key={k} style={{ marginTop: '0.3rem', wordBreak: 'break-all' }}>
                <span style={{ color: '#ffd88a' }}>{k}:</span> <code>{v}</code>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Mint New Universal Token Modal */}
      {showMintModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(2,6,23,0.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '1rem' }}>
          <div style={{ maxWidth: '460px', width: '100%', background: '#111c3a', border: '1.5px solid #c8963e', borderRadius: '16px', padding: '1.5rem' }}>
            <h3 style={{ margin: '0 0 0.75rem', color: '#ffd88a' }}>Mint New Scoped Universal Token</h3>
            <form onSubmit={handleMintToken} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <input
                required
                value={newClientName}
                onChange={(e) => setNewClientName(e.target.value)}
                placeholder="Agent or App Name (e.g. mobile-app-v2)"
                style={{ padding: '0.65rem', borderRadius: '8px', background: '#0b1430', border: '1px solid #2c3e75', color: '#fff' }}
              />
              <div>
                <div style={{ fontSize: '0.8rem', color: '#cbd5e1', marginBottom: '0.45rem', fontWeight: 700 }}>Allowed Providers:</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.45rem' }}>
                  {ALL_PROVIDER_OPTIONS.map((p) => (
                    <label key={p} style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.84rem', cursor: 'pointer' }}>
                      <input type="checkbox" checked={selectedProviders.includes(p)} onChange={() => toggleProviderScope(p)} />
                      {p}
                    </label>
                  ))}
                </div>
              </div>
              {mintedTokenResult && (
                <div style={{ padding: '0.75rem', borderRadius: '8px', background: '#060c22', border: '1px solid #34d399', wordBreak: 'break-all', fontFamily: 'monospace', fontSize: '0.8rem', color: '#6ee7b7' }}>
                  {mintedTokenResult}
                </div>
              )}
              <div style={{ display: 'flex', gap: '0.65rem', justifyContent: 'flex-end' }}>
                <button type="button" onClick={() => setShowMintModal(false)} style={{ padding: '0.55rem 1rem', borderRadius: '8px', background: '#1e293b', color: '#fff', border: 'none', cursor: 'pointer' }}>
                  Close
                </button>
                <button type="submit" style={{ padding: '0.55rem 1.1rem', borderRadius: '8px', background: '#c8963e', color: '#051039', fontWeight: 800, border: 'none', cursor: 'pointer' }}>
                  Mint Token
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
