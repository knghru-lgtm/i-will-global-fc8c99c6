import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

export interface OverlordStatusPayload {
  ok: boolean;
  offline?: boolean;
  statusLevel?: 'ONLINE' | 'AUTO-HEALING' | 'ATTENTION NEEDED';
  uptimeSec?: number;
  lastTickAt?: string | null;
  healsToday?: number;
  healsTotal?: number;
  lastHeal?: string | null;
  xvfb99?: string;
  caddy?: string;
  postgresql?: string;
  pulseAudio?: {
    ok: boolean;
    gv_speaker: boolean;
    gv_mic_sink: boolean;
    sarah_virtual_mic: boolean;
    activeSinkInputs?: number;
    activeSourceOutputs?: number;
  };
  sarah?: {
    line: string;
    voice: string;
    ok: boolean;
    loggedIn: boolean;
    loggedOut?: boolean;
    cdpOk: boolean;
    heartbeatAgeMs: number | null;
    inActiveCall?: boolean;
  };
  erica?: {
    line: string;
    voice: string;
    status: string;
  };
  pm2Apps?: Array<{
    name: string;
    status: string;
    pid: number;
    memMb: number;
    cpuPct: number;
    uptimeSec: number;
    restarts: number;
  }>;
  error?: string;
}

function getAuthHeaders(): Record<string, string> {
  const token = localStorage.getItem('iwg_token') || '';
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function fmtUptime(sec?: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

export const OverlordHeaderButton: React.FC<{
  status: OverlordStatusPayload | null;
  onClick: () => void;
}> = ({ status, onClick }) => {
  const level: 'ONLINE' | 'AUTO-HEALING' | 'ATTENTION NEEDED' = !status || status.offline
    ? 'ATTENTION NEEDED'
    : status.statusLevel ||
      (status.sarah?.loggedOut
        ? 'ATTENTION NEEDED'
        : status.ok
        ? 'ONLINE'
        : 'AUTO-HEALING');

  const dotColor =
    level === 'ONLINE' ? '#22c55e' : level === 'AUTO-HEALING' ? '#f59e0b' : '#ef4444';
  const borderColor =
    level === 'ONLINE' ? '#22c55e' : level === 'AUTO-HEALING' ? '#f59e0b' : '#ef4444';
  const bg =
    level === 'ONLINE'
      ? 'linear-gradient(135deg, #064e3b 0%, #0f172a 100%)'
      : level === 'AUTO-HEALING'
      ? 'linear-gradient(135deg, #78350f 0%, #0f172a 100%)'
      : 'linear-gradient(135deg, #7f1d1d 0%, #0f172a 100%)';

  return (
    <button
      type="button"
      className="btn header-tool-btn"
      onClick={onClick}
      title={`IWG Overlord Live Command Drawer — ${level}`}
      style={{
        background: bg,
        border: `1.5px solid ${borderColor}`,
        color: '#ffffff',
        fontWeight: 900,
        display: 'flex',
        alignItems: 'center',
        gap: '0.45rem',
        boxShadow: `0 0 14px ${dotColor}55`,
        letterSpacing: '0.03em',
        flexShrink: 0,
      }}
    >
      <span
        style={{
          width: '9px',
          height: '9px',
          borderRadius: '999px',
          backgroundColor: dotColor,
          boxShadow: `0 0 8px ${dotColor}`,
          display: 'inline-block',
        }}
      />
      <span>OVERLORD</span>
      <span
        className="btn-text"
        style={{
          fontSize: '0.68rem',
          fontWeight: 800,
          color: dotColor,
          textTransform: 'uppercase',
        }}
      >
        {level === 'ONLINE' ? 'ONLINE' : level === 'AUTO-HEALING' ? 'HEALING' : 'ALERT'}
      </span>
    </button>
  );
};

export const OverlordDrawer: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  status: OverlordStatusPayload | null;
  onRefresh: () => Promise<void>;
}> = ({ isOpen, onClose, status, onRefresh }) => {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [logs, setLogs] = useState<string>('');
  const [showLogs, setShowLogs] = useState(false);
  const [auditReport, setAuditReport] = useState<any>(null);
  const [testCallPhone, setTestCallPhone] = useState<string>('+16024569681');
  const [xInfo, setXInfo] = useState<any>(null);

  useEffect(() => {
    if (!isOpen) return;
    fetch('/api/overlord/x-status', { headers: getAuthHeaders() })
      .then((r) => r.json())
      .then((d) => {
        if (d?.kingOwnerPhone) setTestCallPhone(d.kingOwnerPhone);
        if (d?.x) setXInfo(d.x);
      })
      .catch(() => {});
  }, [isOpen]);

  const loadLogs = useCallback(async () => {
    setBusy('logs');
    try {
      const res = await fetch('/api/overlord/logs', { headers: getAuthHeaders() });
      const data = await res.json();
      setLogs(data.combined || data.overlordLog || data.error || 'No logs returned.');
      setShowLogs(true);
    } catch (err: any) {
      setLogs(`Failed to fetch logs: ${err?.message || err}`);
      setShowLogs(true);
    } finally {
      setBusy(null);
    }
  }, []);

  const runCmd = async (key: string, endpoint: string, body: Record<string, any> = {}) => {
    setBusy(key);
    setNotice(null);
    try {
      const res = await fetch(`/api/overlord${endpoint}`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({ ok: res.ok }));
      if (!res.ok || data.ok === false) {
        setNotice({ ok: false, text: data.error || `Command ${endpoint} failed` });
      } else {
        setNotice({
          ok: true,
          text: data.message || `${endpoint} executed successfully.`,
        });
        if (endpoint === '/morning-audit') setAuditReport(data);
        await onRefresh();
      }
    } catch (err: any) {
      setNotice({ ok: false, text: err?.message || 'Network error' });
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const socialApp = status?.pm2Apps?.find((a) => a.name === 'iwg-social-scheduler');
  const ericaApp = status?.pm2Apps?.find((a) => a.name === 'erica-daemon' || a.name === 'erica-server');

  const pills = [
    {
      label: 'Sarah (480-331-9455)',
      sub: `${status?.sarah?.voice || 'Vindemiatrix'} · ${status?.sarah?.loggedIn ? 'Logged In' : status?.sarah?.loggedOut ? 'LOGIN NEEDED' : 'Checking'}`,
      ok: Boolean(status?.sarah?.ok || status?.sarah?.cdpOk),
    },
    {
      label: 'Erica (602-456-9681)',
      sub: `${status?.erica?.voice || 'Despina'} · ${ericaApp?.status || status?.erica?.status || 'online'}`,
      ok: (ericaApp?.status || status?.erica?.status) === 'online',
    },
    {
      label: '48kHz PulseAudio',
      sub: status?.pulseAudio?.ok ? 'gv_speaker + sarah_virtual_mic' : 'Needs Heal',
      ok: Boolean(status?.pulseAudio?.ok),
    },
    {
      label: 'iwg-social-scheduler',
      sub: socialApp ? `${socialApp.status} (${socialApp.memMb}MB)` : 'checking',
      ok: socialApp?.status === 'online',
    },
    {
      label: 'Xvfb :99 & Caddy',
      sub: `Xvfb: ${status?.xvfb99 || 'n/a'} · Caddy: ${status?.caddy || 'n/a'}`,
      ok: status?.xvfb99 === 'active' && status?.caddy === 'active',
    },
    {
      label: 'PostgreSQL Engine',
      sub: status?.postgresql || 'active',
      ok: Boolean(status?.postgresql && status.postgresql !== 'inactive'),
    },
  ];

  const btnStyle = (bg: string): React.CSSProperties => ({
    background: bg,
    color: '#fff',
    border: '1px solid rgba(255,255,255,0.14)',
    borderRadius: '10px',
    padding: '0.62rem 0.85rem',
    fontWeight: 700,
    fontSize: '0.8rem',
    cursor: 'pointer',
    minHeight: '40px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '0.4rem',
  });

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10050,
        backgroundColor: 'rgba(2, 6, 23, 0.72)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        justifyContent: 'flex-end',
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '500px',
          height: '100%',
          background: 'linear-gradient(180deg, #0b1120 0%, #060a14 100%)',
          borderLeft: '1px solid #1e293b',
          color: '#f1f5f9',
          display: 'flex',
          flexDirection: 'column',
          overflowY: 'auto',
          padding: '1rem',
          boxShadow: '-12px 0 40px rgba(0,0,0,0.6)',
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '0.85rem' }}>
          <div>
            <div style={{ fontSize: '1.1rem', fontWeight: 900, color: '#fff', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <span>🛡️ IWG OVERLORD</span>
              <span
                style={{
                  fontSize: '0.68rem',
                  padding: '0.18rem 0.5rem',
                  borderRadius: '999px',
                  background: status?.ok ? '#065f46' : '#7f1d1d',
                  color: status?.ok ? '#34d399' : '#fca5a5',
                }}
              >
                {status?.ok ? 'ONLINE' : status?.offline ? 'OFFLINE' : 'HEALING'}
              </span>
            </div>
            <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginTop: '0.15rem' }}>
              Uptime: {fmtUptime(status?.uptimeSec)} · Heals Today: {status?.healsToday ?? status?.healsTotal ?? 0} · Tick:{' '}
              {status?.lastTickAt ? new Date(status.lastTickAt).toLocaleTimeString() : '—'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.4rem' }}>
            <button
              type="button"
              onClick={() => {
                onClose();
                navigate('/ops');
              }}
              style={btnStyle('#1d4ed8')}
              title="Open Full Screen Mission Control (/ops)"
            >
              🖥️ /ops
            </button>
            <button type="button" onClick={onClose} style={btnStyle('#334155')}>
              ✕
            </button>
          </div>
        </div>

        {notice && (
          <div
            style={{
              marginBottom: '0.75rem',
              padding: '0.6rem 0.75rem',
              borderRadius: '10px',
              background: notice.ok ? '#064e3b' : '#7f1d1d',
              border: `1px solid ${notice.ok ? '#34d399' : '#f87171'}`,
              fontSize: '0.78rem',
              fontWeight: 700,
            }}
          >
            {notice.ok ? '✅ ' : '⚠️ '}
            {notice.text}
          </div>
        )}

        {/* Live Subsystem Health Pills */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '0.5rem',
            marginBottom: '0.85rem',
          }}
        >
          {pills.map((p) => (
            <div
              key={p.label}
              style={{
                background: '#020617',
                border: `1px solid ${p.ok ? '#14532d' : '#7f1d1d'}`,
                borderRadius: '10px',
                padding: '0.55rem 0.65rem',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.76rem', fontWeight: 800 }}>
                <span style={{ color: p.ok ? '#22c55e' : '#ef4444' }}>●</span>
                <span>{p.label}</span>
              </div>
              <div style={{ fontSize: '0.69rem', color: '#94a3b8', marginTop: '0.15rem' }}>{p.sub}</div>
            </div>
          ))}
        </div>

        {/* CALL ME NOW (SARAH TEST) — LIVE 48kHz VINDEMIATRIX OUTBOUND AUDIO TEST */}
        <div
          style={{
            background: 'linear-gradient(135deg, #064e3b 0%, #0f172a 100%)',
            border: '1.5px solid #34d399',
            borderRadius: '12px',
            padding: '0.7rem',
            marginBottom: '0.85rem',
          }}
        >
          <div style={{ fontSize: '0.74rem', fontWeight: 900, color: '#6ee7b7', marginBottom: '0.4rem' }}>
            📞 CALL ME NOW (SARAH 480-331-9455 AUDIO TEST)
          </div>
          <div style={{ display: 'flex', gap: '0.45rem' }}>
            <input
              type="tel"
              value={testCallPhone}
              onChange={(e) => setTestCallPhone(e.target.value)}
              placeholder="+16024569681"
              style={{
                flex: 1,
                background: '#020617',
                border: '1px solid #1e293b',
                color: '#fff',
                borderRadius: '8px',
                padding: '0.45rem 0.6rem',
                fontSize: '0.8rem',
                fontWeight: 700,
              }}
            />
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => runCmd('testcall', '/test-call-king', { phone: testCallPhone })}
              style={btnStyle('linear-gradient(135deg, #10b981, #059669)')}
            >
              {busy === 'testcall' ? 'Dialing...' : '🎙️ Call Me Now'}
            </button>
          </div>
        </div>

        {/* X (@iwillglobal_) STATUS & 1-TAP MULTI-PLATFORM PUBLISH */}
        <div
          style={{
            background: '#020617',
            border: '1px solid #1e293b',
            borderRadius: '12px',
            padding: '0.7rem',
            marginBottom: '0.85rem',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
            <span style={{ fontSize: '0.76rem', fontWeight: 900, color: '#f8fafc' }}>
              𝕏 X ({xInfo?.handle || '@iwillglobal_'})
            </span>
            <span
              style={{
                fontSize: '0.68rem',
                fontWeight: 800,
                color: xInfo?.connected ? '#34d399' : '#f59e0b',
              }}
            >
              ● {xInfo?.connected ? `CONNECTED · ${xInfo.postsToday ?? 0}/${xInfo.dailyTarget ?? 5} TODAY` : 'CONFIGURING'}
            </span>
          </div>
          <div style={{ fontSize: '0.69rem', color: '#94a3b8', marginBottom: '0.5rem' }}>
            Next OAuth2 Rotation: {xInfo?.nextRefreshInMin ?? 90} min · 5x/day MST (07:30, 10:30, 13:30, 16:30, 19:30)
          </div>
          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => runCmd('puball', '/publish-all-now')}
              style={{ ...btnStyle('linear-gradient(135deg, #2563eb, #7c3aed)'), flex: 1 }}
            >
              {busy === 'puball' ? 'Publishing X + FB + IG...' : '🚀 Publish to X + FB + IG Now'}
            </button>
            {xInfo?.mediaWriteUpgradeNeeded && (
              <a
                href={xInfo.reconnectUrl || '/api/v1/vault/oauth/x/start'}
                style={{ ...btnStyle('#b45309'), textDecoration: 'none' }}
              >
                🔑 Upgrade media.write
              </a>
            )}
          </div>
          {Array.isArray(xInfo?.recentPosts) && xInfo.recentPosts.length > 0 && (
            <div style={{ marginTop: '0.45rem', fontSize: '0.7rem' }}>
              {xInfo.recentPosts.slice(0, 3).map((p: any) => (
                <div key={p.id} style={{ padding: '0.2rem 0' }}>
                  <a href={p.permalink} target="_blank" rel="noreferrer" style={{ color: '#38bdf8' }}>
                    {p.permalink}
                  </a>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* One-Tap Overlord Command Buttons */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', marginBottom: '0.85rem' }}>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => runCmd('heal', '/heal-now')}
            style={{ ...btnStyle('linear-gradient(135deg, #059669, #0284c7)'), gridColumn: 'span 2' }}
          >
            {busy === 'heal' ? 'Healing All Systems...' : '⚡ Heal All Systems Now (Audio + Locks + PM2)'}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => runCmd('sarah', '/reset-voice', { agent: 'sarah' })}
            style={btnStyle('#0f766e')}
          >
            {busy === 'sarah' ? 'Resetting...' : '🎙️ Reset Sarah (480)'}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => runCmd('erica', '/reset-voice', { agent: 'erica' })}
            style={btnStyle('#6d28d9')}
          >
            {busy === 'erica' ? 'Resetting...' : '📞 Reset Erica (602)'}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => runCmd('audit', '/morning-audit')}
            style={btnStyle('#1d4ed8')}
          >
            {busy === 'audit' ? 'Auditing...' : '📋 Run Morning Audit'}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => runCmd('bounce', '/restart-daemon')}
            style={btnStyle('#b91c1c')}
          >
            {busy === 'bounce' ? 'Restarting...' : '🔄 Bounce Overlord'}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={loadLogs}
            style={{ ...btnStyle('#1e293b'), gridColumn: 'span 2' }}
          >
            {busy === 'logs' ? 'Loading Logs...' : '📜 View Live Overlord Logs'}
          </button>
        </div>

        {/* Live PM2 Process List */}
        {Array.isArray(status?.pm2Apps) && status.pm2Apps.length > 0 && (
          <div style={{ background: '#020617', border: '1px solid #1e293b', borderRadius: '10px', padding: '0.65rem', marginBottom: '0.85rem' }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#38bdf8', marginBottom: '0.4rem' }}>
              LIVE PM2 ROSTER ({status.pm2Apps.length})
            </div>
            {status.pm2Apps.map((app) => (
              <div
                key={app.name}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: '0.73rem',
                  padding: '0.28rem 0',
                  borderBottom: '1px solid #0f172a',
                }}
              >
                <span style={{ fontWeight: 700 }}>
                  <span style={{ color: app.status === 'online' ? '#22c55e' : '#ef4444' }}>● </span>
                  {app.name}
                </span>
                <span style={{ color: '#94a3b8' }}>
                  {app.memMb}MB · ↻{app.restarts} · {fmtUptime(app.uptimeSec)}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Morning Audit Result */}
        {auditReport && (
          <div style={{ background: '#020617', border: '1px solid #1d4ed8', borderRadius: '10px', padding: '0.65rem', marginBottom: '0.85rem' }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#60a5fa', marginBottom: '0.3rem' }}>
              MORNING PRE-FLIGHT BRIEF
            </div>
            <pre style={{ margin: 0, fontSize: '0.68rem', color: '#cbd5e1', whiteSpace: 'pre-wrap', maxHeight: '160px', overflow: 'auto' }}>
              {JSON.stringify(auditReport, null, 2)}
            </pre>
          </div>
        )}

        {/* Live Logs */}
        {showLogs && (
          <div style={{ background: '#020617', border: '1px solid #334155', borderRadius: '10px', padding: '0.65rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
              <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#a78bfa' }}>OVERLORD LIVE LOGS</span>
              <button type="button" onClick={loadLogs} style={{ background: 'none', border: 'none', color: '#38bdf8', fontSize: '0.72rem', cursor: 'pointer' }}>
                ↻ Refresh
              </button>
            </div>
            <pre style={{ margin: 0, fontSize: '0.67rem', color: '#cbd5e1', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '240px', overflow: 'auto' }}>
              {logs}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
};
