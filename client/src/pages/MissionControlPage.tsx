import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../lib/auth';

interface Pm2App {
  id: number;
  name: string;
  status: string;
  pid: number;
  restarts: number;
  uptimeSec: number;
  cpuPct: number;
  memMb: number;
}

interface TelemetrySnapshot {
  ok: boolean;
  timestamp: string;
  todayMst: string;
  collectionMs: number;
  globalStatus: string;
  host: {
    hostname: string;
    platform: string;
    uptimeSec: number;
    cpuLoadPct: number;
    loadAvg1m: number;
    ramUsedMb: number;
    ramFreeMb: number;
    ramTotalMb: number;
    ramUsedPct: number;
    diskUsagePct: number;
    xvfb99: string;
    caddy: string;
    postgresql: string;
    iwgOverlordService: string;
  };
  overlord: any;
  pm2Apps: Pm2App[];
  voiceAndAudio: {
    sarahLine: string;
    ericaLine: string;
    sarahVoiceLock: string;
    ericaVoiceLock: string;
    pulseAudio: {
      gv_speaker: boolean;
      gv_mic_sink: boolean;
      sarah_virtual_mic: boolean;
      activeSinkInputs: number;
      activeSourceOutputs: number;
      ok: boolean;
    };
    sarahDeep: any;
    callsToday: number;
    appointmentsToday: number;
    shiftDirective: any;
  };
  mediaAndVault: {
    facebookPageId: string;
    instagramAccountId: string;
    queuedToday: number;
    publishedFbToday: number;
    publishedIgToday: number;
    socialPostsDbToday: number;
    daily65PlusPhotosToday: number;
    eternalTokens: any[];
    keyPool: any[];
  };
  recentAudits: any[];
}

function fmtUptime(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

export const MissionControlPage: React.FC = () => {
  const { user } = useAuth();
  const [data, setData] = useState<TelemetrySnapshot | null>(null);
  const [streamConnected, setStreamConnected] = useState(false);
  const [opsPin, setOpsPin] = useState<string>(() => sessionStorage.getItem('iwg_ops_master_pin') || '');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Browser Spy state
  const [spyAgent, setSpyAgent] = useState<'sarah' | 'erica'>('sarah');
  const [spyResult, setSpyResult] = useState<any>(null);

  // Log & AI Doctor drawer state
  const [selectedLogService, setSelectedLogService] = useState<string | null>(null);
  const [logText, setLogText] = useState<string>('');
  const [logLoading, setLogLoading] = useState(false);
  const [diagnosisResult, setDiagnosisResult] = useState<any>(null);
  const [mintedToken, setMintedToken] = useState<string | null>(null);
  const [competitorSpy, setCompetitorSpy] = useState<{ benchmarks: any[]; upgradedPosts: any[] }>({
    benchmarks: [],
    upgradedPosts: [],
  });

  const esRef = useRef<EventSource | null>(null);

  const authHeaders = (includePin = false): Record<string, string> => {
    const token = localStorage.getItem('iwg_token') || '';
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
    if (includePin && opsPin.trim()) {
      h['x-ops-master-pin'] = opsPin.trim();
    }
    return h;
  };

  const showToast = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    setTimeout(() => setToast(null), 6500);
  };

  const fetchOverview = async () => {
    try {
      const res = await fetch('/api/ops/overview', { headers: authHeaders(false) });
      const json = await res.json();
      if (res.ok && json.ok) setData(json);
    } catch {}
    try {
      const spyRes = await fetch('/api/media-machine/competitor-spy/overview', { headers: authHeaders(false) });
      const spyJson = await spyRes.json();
      if (spyRes.ok && spyJson.ok) {
        setCompetitorSpy({
          benchmarks: Array.isArray(spyJson.benchmarks) ? spyJson.benchmarks : [],
          upgradedPosts: Array.isArray(spyJson.upgradedPosts) ? spyJson.upgradedPosts : [],
        });
      }
    } catch {}
  };

  useEffect(() => {
    void fetchOverview();
    const token = localStorage.getItem('iwg_token') || '';
    if (!token || typeof EventSource === 'undefined') return;
    const es = new EventSource(`/api/ops/stream?token=${encodeURIComponent(token)}`);
    esRef.current = es;
    es.onopen = () => setStreamConnected(true);
    es.onerror = () => setStreamConnected(false);
    es.addEventListener('telemetry', (ev: MessageEvent) => {
      try {
        const snap = JSON.parse(ev.data);
        if (snap?.ok) {
          setData(snap);
          setStreamConnected(true);
        }
      } catch {}
    });
    return () => {
      es.close();
      esRef.current = null;
    };
  }, []);

  const handlePinChange = (v: string) => {
    setOpsPin(v);
    sessionStorage.setItem('iwg_ops_master_pin', v);
  };

  const runAction = async (
    key: string,
    action: string,
    target = 'system',
    params: Record<string, any> = {}
  ) => {
    if (!opsPin.trim()) {
      showToast('err', 'Enter your OPS_MASTER_PIN in the top bar first.');
      return null;
    }
    setBusyKey(key);
    try {
      const res = await fetch('/api/ops/action', {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ action, target, params }),
      });
      const json = await res.json();
      if (!res.ok || json.ok === false) {
        showToast('err', json.error || `Action ${action} failed`);
      } else {
        showToast('ok', `${action} (${target}) succeeded in ${json.durationMs || 0}ms`);
        if (action === 'capture_browser_spy') setSpyResult(json);
        if (action === 'vault_control' && params.command === 'mint_eternal_token' && json.rawToken) {
          setMintedToken(json.rawToken);
        }
        void fetchOverview();
      }
      return json;
    } catch (err: any) {
      showToast('err', err?.message || 'Network error');
      return null;
    } finally {
      setBusyKey(null);
    }
  };

  const openLogs = async (service: string) => {
    setSelectedLogService(service);
    setDiagnosisResult(null);
    setLogLoading(true);
    try {
      const res = await fetch(`/api/ops/logs/${encodeURIComponent(service)}?lines=150`, {
        headers: authHeaders(false),
      });
      const json = await res.json();
      setLogText(json.combined || json.error || 'No logs returned.');
    } catch (err: any) {
      setLogText(`Error loading logs: ${err?.message || err}`);
    } finally {
      setLogLoading(false);
    }
  };

  const runAiDoctor = async (service: string, autoFix: boolean) => {
    if (autoFix && !opsPin.trim()) {
      showToast('err', 'Enter OPS_MASTER_PIN to enable 1-click Auto-Fix.');
      return;
    }
    setBusyKey(`diagnose:${service}:${autoFix}`);
    try {
      const res = await fetch(`/api/ops/diagnose/${encodeURIComponent(service)}`, {
        method: 'POST',
        headers: authHeaders(autoFix),
        body: JSON.stringify({ autoFix }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast('err', json.error || 'AI Doctor failed');
      } else {
        setDiagnosisResult(json);
        showToast(
          'ok',
          json.autoFixExecuted
            ? `AI Doctor diagnosed & auto-fixed ${service}`
            : `AI Doctor analyzed ${service}`
        );
        void fetchOverview();
      }
    } catch (err: any) {
      showToast('err', err?.message || 'Diagnosis request failed');
    } finally {
      setBusyKey(null);
    }
  };

  if (user && user.role !== 'admin') {
    return (
      <div style={{ padding: '2rem', color: '#f8fafc', background: '#070b18', minHeight: '85vh' }}>
        <h2>Restricted: Mission Control</h2>
        <p style={{ color: '#94a3b8' }}>Admin privileges are required to access IWG Master Mission Control.</p>
      </div>
    );
  }

  const nominal = data?.globalStatus === 'ALL SYSTEMS NOMINAL';

  const cardStyle: React.CSSProperties = {
    background: 'linear-gradient(180deg, #0f172a 0%, #0b1120 100%)',
    border: '1px solid #1e293b',
    borderRadius: '14px',
    padding: '1rem',
    boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
  };

  const btnStyle = (bg: string, color = '#fff'): React.CSSProperties => ({
    background: bg,
    color,
    border: '1px solid rgba(255,255,255,0.12)',
    borderRadius: '10px',
    padding: '0.62rem 0.9rem',
    fontSize: '0.82rem',
    fontWeight: 700,
    cursor: 'pointer',
    minHeight: '42px',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '0.4rem',
  });

  const systemdServices = [
    { name: 'iwg-overlord', label: 'IWG Overlord Watchdog', status: data?.host.iwgOverlordService || 'unknown' },
    { name: 'caddy', label: 'Caddy HTTPS Proxy', status: data?.host.caddy || 'unknown' },
    { name: 'postgresql', label: 'PostgreSQL Engine', status: data?.host.postgresql || 'unknown' },
  ];

  return (
    <div
      style={{
        minHeight: '100vh',
        background: '#060a14',
        color: '#f1f5f9',
        padding: '1rem',
        fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
      }}
    >
      {/* Toast Notification */}
      {toast && (
        <div
          style={{
            position: 'fixed',
            top: '16px',
            right: '16px',
            zIndex: 9999,
            background: toast.type === 'ok' ? '#065f46' : '#7f1d1d',
            border: `1px solid ${toast.type === 'ok' ? '#34d399' : '#f87171'}`,
            color: '#fff',
            padding: '0.75rem 1.1rem',
            borderRadius: '12px',
            fontWeight: 700,
            fontSize: '0.86rem',
            maxWidth: '420px',
            boxShadow: '0 10px 30px rgba(0,0,0,0.5)',
          }}
        >
          {toast.type === 'ok' ? '✅ ' : '⚠️ '}
          {toast.text}
        </div>
      )}

      {/* TOP VITAL SIGNS BAR */}
      <div
        style={{
          ...cardStyle,
          marginBottom: '1rem',
          borderColor: nominal ? '#10b981' : '#f59e0b',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.85rem',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <span
              style={{
                background: nominal ? '#059669' : '#d97706',
                color: '#fff',
                padding: '0.35rem 0.75rem',
                borderRadius: '999px',
                fontSize: '0.76rem',
                fontWeight: 800,
                letterSpacing: '0.04em',
              }}
            >
              ● {data?.globalStatus || 'CONNECTING...'}
            </span>
            <h1 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800, color: '#fff' }}>
              🎛️ IWG Master Mission Control
            </h1>
            <span style={{ fontSize: '0.75rem', color: streamConnected ? '#34d399' : '#94a3b8' }}>
              {streamConnected ? 'LIVE 2s SSE' : 'POLLING'} · {data?.host.hostname || '35.202.66.108'}
            </span>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}>
            <input
              type="password"
              value={opsPin}
              onChange={(e) => handlePinChange(e.target.value)}
              placeholder="OPS_MASTER_PIN"
              style={{
                background: '#020617',
                border: '1px solid #334155',
                color: '#f8fafc',
                borderRadius: '10px',
                padding: '0.55rem 0.8rem',
                fontSize: '0.84rem',
                width: '155px',
                fontWeight: 700,
              }}
            />
            <button
              type="button"
              disabled={busyKey === 'overlord'}
              onClick={() => runAction('overlord', 'run_overlord_sweep', 'iwg-overlord')}
              style={btnStyle('linear-gradient(135deg, #2563eb, #1d4ed8)')}
            >
              {busyKey === 'overlord' ? 'Sweeping...' : '🛡️ Run Overlord Sweep'}
            </button>
            <button
              type="button"
              disabled={busyKey === 'deploy'}
              onClick={() => runAction('deploy', 'one_click_deploy_and_backup', 'sarah-server')}
              style={btnStyle('linear-gradient(135deg, #c8963e, #a16207)', '#051039')}
            >
              {busyKey === 'deploy' ? 'Deploying...' : '🚀 1-Click Deploy & Backup'}
            </button>
          </div>
        </div>

        {/* Vital Gauges Grid */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: '0.65rem',
          }}
        >
          <div style={{ background: '#020617', borderRadius: '10px', padding: '0.65rem', border: '1px solid #1e293b' }}>
            <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>CPU LOAD</div>
            <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#38bdf8' }}>
              {data?.host.cpuLoadPct ?? 0}% <span style={{ fontSize: '0.72rem', color: '#64748b' }}>({data?.host.loadAvg1m ?? 0})</span>
            </div>
          </div>
          <div style={{ background: '#020617', borderRadius: '10px', padding: '0.65rem', border: '1px solid #1e293b' }}>
            <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>RAM USAGE</div>
            <div style={{ fontSize: '1.15rem', fontWeight: 800, color: (data?.host.ramUsedPct || 0) > 80 ? '#f87171' : '#34d399' }}>
              {data?.host.ramUsedPct ?? 0}% <span style={{ fontSize: '0.72rem', color: '#64748b' }}>({data?.host.ramUsedMb ?? 0}/{data?.host.ramTotalMb ?? 0}MB)</span>
            </div>
          </div>
          <div style={{ background: '#020617', borderRadius: '10px', padding: '0.65rem', border: '1px solid #1e293b' }}>
            <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>DISK / XVFB :99</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#f8fafc' }}>
              {data?.host.diskUsagePct ?? 0}% · <span style={{ color: data?.host.xvfb99 === 'active' ? '#34d399' : '#f59e0b' }}>{data?.host.xvfb99 || 'n/a'}</span>
            </div>
          </div>
          <div style={{ background: '#020617', borderRadius: '10px', padding: '0.65rem', border: '1px solid #1e293b' }}>
            <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>SARAH LINE</div>
            <div style={{ fontSize: '0.95rem', fontWeight: 800, color: '#34d399' }}>
              {data?.voiceAndAudio.sarahLine || '(480) 331-9455'}
            </div>
            <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>🔒 {data?.voiceAndAudio.sarahVoiceLock || 'Vindemiatrix'}</div>
          </div>
          <div style={{ background: '#020617', borderRadius: '10px', padding: '0.65rem', border: '1px solid #1e293b' }}>
            <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>ERICA LINE</div>
            <div style={{ fontSize: '0.95rem', fontWeight: 800, color: '#a78bfa' }}>
              {data?.voiceAndAudio.ericaLine || '(602) 456-9681'}
            </div>
            <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>🔒 {data?.voiceAndAudio.ericaVoiceLock || 'Despina'}</div>
          </div>
          <div style={{ background: '#020617', borderRadius: '10px', padding: '0.65rem', border: '1px solid #1e293b' }}>
            <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>48kHz PULSEAUDIO</div>
            <div style={{ fontSize: '1rem', fontWeight: 800, color: data?.voiceAndAudio.pulseAudio.ok ? '#34d399' : '#f87171' }}>
              {data?.voiceAndAudio.pulseAudio.ok ? 'LOCKED 48kHz' : 'NEEDS HEAL'}
            </div>
            <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>
              Calls: {data?.voiceAndAudio.callsToday ?? 0} · Appts: {data?.voiceAndAudio.appointmentsToday ?? 0}
            </div>
          </div>
        </div>
      </div>

      {/* MAIN 2-COLUMN RESPONSIVE GRID */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(330px, 1fr))',
          gap: '1rem',
          marginBottom: '1rem',
        }}
      >
        {/* INTERACTIVE APP SERVICE CARDS */}
        <div style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
            <h2 style={{ margin: 0, fontSize: '1rem', fontWeight: 800 }}>⚙️ Live Production Apps (PM2 & systemd)</h2>
            <button
              type="button"
              onClick={() => runAction('pm2:all', 'pm2_control', 'all', { command: 'restart' })}
              style={btnStyle('#1e293b')}
            >
              ↻ Restart All
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            {(data?.pm2Apps || []).map((app) => {
              const online = app.status === 'online';
              return (
                <div
                  key={app.name}
                  style={{
                    background: '#020617',
                    border: `1px solid ${online ? '#1e3a5f' : '#7f1d1d'}`,
                    borderRadius: '12px',
                    padding: '0.75rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.45rem' }}>
                    <div>
                      <span style={{ fontWeight: 800, fontSize: '0.92rem', color: '#fff' }}>{app.name}</span>
                      <span
                        style={{
                          marginLeft: '0.5rem',
                          fontSize: '0.7rem',
                          fontWeight: 800,
                          padding: '0.15rem 0.5rem',
                          borderRadius: '999px',
                          background: online ? '#064e3b' : '#7f1d1d',
                          color: online ? '#34d399' : '#fca5a5',
                        }}
                      >
                        {app.status.toUpperCase()}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.74rem', color: '#94a3b8' }}>
                      PID {app.pid} · {app.memMb}MB · {app.cpuPct}% · ↻{app.restarts} · {fmtUptime(app.uptimeSec)}
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                    <button
                      type="button"
                      disabled={busyKey === `pm2:restart:${app.name}`}
                      onClick={() => runAction(`pm2:restart:${app.name}`, 'pm2_control', app.name, { command: 'restart' })}
                      style={btnStyle('#0f766e')}
                    >
                      ↻ Restart
                    </button>
                    <button
                      type="button"
                      disabled={busyKey === `pm2:reload:${app.name}`}
                      onClick={() => runAction(`pm2:reload:${app.name}`, 'pm2_control', app.name, { command: 'reload' })}
                      style={btnStyle('#1d4ed8')}
                    >
                      ⚡ Reload
                    </button>
                    <button
                      type="button"
                      onClick={() => runAction(`pm2:flush:${app.name}`, 'pm2_control', app.name, { command: 'flush_logs' })}
                      style={btnStyle('#334155')}
                    >
                      🧹 Flush
                    </button>
                    <button type="button" onClick={() => openLogs(app.name)} style={btnStyle('#4c1d95')}>
                      📜 Logs & AI Fix
                    </button>
                  </div>
                </div>
              );
            })}

            {systemdServices.map((svc) => (
              <div
                key={svc.name}
                style={{
                  background: '#020617',
                  border: '1px solid #1e293b',
                  borderRadius: '12px',
                  padding: '0.65rem 0.75rem',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '0.5rem',
                }}
              >
                <div>
                  <span style={{ fontWeight: 700, fontSize: '0.88rem' }}>{svc.label}</span>
                  <span
                    style={{
                      marginLeft: '0.5rem',
                      fontSize: '0.7rem',
                      fontWeight: 800,
                      color: svc.status === 'active' ? '#34d399' : '#f59e0b',
                    }}
                  >
                    ● {svc.status.toUpperCase()}
                  </span>
                </div>
                <button type="button" onClick={() => openLogs(svc.name)} style={btnStyle('#312e81')}>
                  📜 Journal Logs
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* GOOGLE VOICE VISUAL SPY & AUDIO HEALER */}
        <div style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h2 style={{ margin: 0, fontSize: '1rem', fontWeight: 800 }}>👁️ Google Voice Visual Spy & 48kHz Audio</h2>
            <div style={{ display: 'flex', gap: '0.35rem' }}>
              <button
                type="button"
                onClick={() => setSpyAgent('sarah')}
                style={btnStyle(spyAgent === 'sarah' ? '#059669' : '#1e293b')}
              >
                Sarah (:9222)
              </button>
              <button
                type="button"
                onClick={() => setSpyAgent('erica')}
                style={btnStyle(spyAgent === 'erica' ? '#7c3aed' : '#1e293b')}
              >
                Erica (:9223)
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
            <button
              type="button"
              disabled={busyKey === 'spy'}
              onClick={() => runAction('spy', 'capture_browser_spy', spyAgent)}
              style={btnStyle('linear-gradient(135deg, #0284c7, #0369a1)')}
            >
              {busyKey === 'spy' ? 'Capturing...' : '📸 Capture Live Screenshot'}
            </button>
            <button
              type="button"
              disabled={busyKey === 'reset_browser'}
              onClick={() => runAction('reset_browser', 'hard_reset_voice_browser', `${spyAgent}-daemon`)}
              style={btnStyle('#b91c1c')}
            >
              🔓 Reset Browser Lock
            </button>
            <button
              type="button"
              disabled={busyKey === 'heal_pa'}
              onClick={() => runAction('heal_pa', 'heal_pulseaudio_now', 'pulseaudio')}
              style={btnStyle('#0f766e')}
            >
              🎧 Fix 48kHz Audio
            </button>
          </div>

          <div
            style={{
              background: '#020617',
              border: '1px solid #1e293b',
              borderRadius: '12px',
              padding: '0.75rem',
              minHeight: '220px',
            }}
          >
            {spyResult ? (
              <>
                <div style={{ fontSize: '0.76rem', color: '#94a3b8', marginBottom: '0.5rem', wordBreak: 'break-all' }}>
                  <strong>Auth:</strong>{' '}
                  <span style={{ color: spyResult.authState === 'AUTHENTICATED' ? '#34d399' : '#f59e0b', fontWeight: 800 }}>
                    {spyResult.authState}
                  </span>{' '}
                  · <strong>Method:</strong> {spyResult.method} · <strong>URL:</strong> {spyResult.url}
                </div>
                {spyResult.screenshotDataUri ? (
                  <img
                    src={spyResult.screenshotDataUri}
                    alt="Live Google Voice Browser"
                    style={{ width: '100%', borderRadius: '8px', border: '1px solid #334155' }}
                  />
                ) : (
                  <div style={{ color: '#94a3b8', fontSize: '0.82rem', padding: '1rem 0' }}>
                    CDP metadata captured ({spyResult.url}), no PNG frame returned.
                  </div>
                )}
              </>
            ) : (
              <div style={{ color: '#64748b', fontSize: '0.84rem', textAlign: 'center', padding: '3rem 1rem' }}>
                Tap <strong>Capture Live Screenshot</strong> to inspect Sarah or Erica&apos;s live Google Voice Chromium session.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* DIALER, SOCIAL MEDIA MACHINE & TOKEN VAULT QUICK-SWITCHES */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))',
          gap: '1rem',
          marginBottom: '1rem',
        }}
      >
        {/* Dialer Controls */}
        <div style={cardStyle}>
          <h2 style={{ margin: '0 0 0.5rem 0', fontSize: '0.98rem', fontWeight: 800 }}>📞 Sarah Outbound Dialer (MST)</h2>
          <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginBottom: '0.75rem' }}>
            Shift: <strong>{data?.voiceAndAudio.shiftDirective?.paused ? 'PAUSED' : 'ACTIVE'}</strong> · Start:{' '}
            <strong>{data?.voiceAndAudio.shiftDirective?.start_time_mst || '09:30'} MST</strong>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
            <button type="button" onClick={() => runAction('dial:start', 'outbound_dialer_control', 'sarah', { command: 'start_now' })} style={btnStyle('#059669')}>
              ▶ Start Now
            </button>
            <button type="button" onClick={() => runAction('dial:pause', 'outbound_dialer_control', 'sarah', { command: 'pause' })} style={btnStyle('#b45309')}>
              ⏸ Pause Dialer
            </button>
            <button type="button" onClick={() => runAction('dial:resume', 'outbound_dialer_control', 'sarah', { command: 'resume' })} style={btnStyle('#0284c7')}>
              ⏩ Resume
            </button>
            <button type="button" onClick={() => runAction('dial:brief', 'outbound_dialer_control', 'sarah', { command: 'trigger_morning_brief_call' })} style={btnStyle('#6d28d9')}>
              ☎️ 8:55 AM Brief
            </button>
          </div>
        </div>

        {/* Social Media Machine Controls */}
        <div style={cardStyle}>
          <h2 style={{ margin: '0 0 0.5rem 0', fontSize: '0.98rem', fontWeight: 800 }}>🎬 Social Media Machine (FB + IG)</h2>
          <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginBottom: '0.75rem' }}>
            Queue Today: <strong>{data?.mediaAndVault.queuedToday ?? 0}</strong> · FB: <strong>{data?.mediaAndVault.publishedFbToday ?? 0}</strong> · IG:{' '}
            <strong>{data?.mediaAndVault.publishedIgToday ?? 0}</strong> · 65+ Photos: <strong>{data?.mediaAndVault.daily65PlusPhotosToday ?? 0}</strong>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
            <button type="button" onClick={() => runAction('soc:pub', 'social_engine_control', 'meta', { command: 'publish_now' })} style={btnStyle('#059669')}>
              🚀 Publish Now
            </button>
            <button type="button" onClick={() => runAction('soc:photos', 'social_engine_control', 'media', { command: 'generate_65plus_photos' })} style={btnStyle('#0284c7')}>
              📸 Gen 4x 65+
            </button>
            <button type="button" onClick={() => runAction('soc:comments', 'social_engine_control', 'meta', { command: 'poll_comments_now' })} style={btnStyle('#4f46e5')}>
              💬 Poll Comments
            </button>
            <button type="button" onClick={() => runAction('soc:retry', 'social_engine_control', 'meta', { command: 'retry_failed' })} style={btnStyle('#334155')}>
              📊 Refresh Insights
            </button>
          </div>
        </div>

        {/* Universal Token Vault Controls */}
        <div style={cardStyle}>
          <h2 style={{ margin: '0 0 0.5rem 0', fontSize: '0.98rem', fontWeight: 800 }}>🔐 Universal Token Vault & Key Pool</h2>
          <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginBottom: '0.75rem' }}>
            Eternal Tokens: <strong>{data?.mediaAndVault.eternalTokens?.length ?? 0}</strong> · Upstream Keys:{' '}
            <strong>{data?.mediaAndVault.keyPool?.length ?? 0}</strong>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
            <button type="button" onClick={() => runAction('vault:oauth', 'vault_control', 'oauth', { command: 'refresh_all_oauth' })} style={btnStyle('#0f766e')}>
              🔄 Refresh OAuth
            </button>
            <button type="button" onClick={() => runAction('vault:cool', 'vault_control', 'keypool', { command: 'clear_key_cooldowns' })} style={btnStyle('#b45309')}>
              ⚡ Clear 429s
            </button>
            <button
              type="button"
              onClick={() => runAction('vault:mint', 'vault_control', 'factory', { command: 'mint_eternal_token' })}
              style={{ ...btnStyle('#7c3aed'), gridColumn: 'span 2' }}
            >
              ♾️ Mint Eternal Agent Token (univ_iwg_inf_...)
            </button>
          </div>
          {mintedToken && (
            <div style={{ marginTop: '0.6rem', background: '#020617', padding: '0.5rem', borderRadius: '8px', border: '1px solid #34d399', fontSize: '0.74rem', wordBreak: 'break-all' }}>
              <div style={{ color: '#34d399', fontWeight: 700, marginBottom: '0.2rem' }}>New Eternal Token (copy once):</div>
              <code>{mintedToken}</code>
            </div>
          )}
        </div>
      </div>

      {/* LIVE LOG STREAMER & AI DOCTOR DRAWER */}
      {selectedLogService && (
        <div style={{ ...cardStyle, marginBottom: '1rem', borderColor: '#6366f1' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
            <h2 style={{ margin: 0, fontSize: '1rem', fontWeight: 800 }}>
              📜 Live Logs & Gemini AI Doctor — {selectedLogService}
            </h2>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
              <button type="button" onClick={() => openLogs(selectedLogService)} style={btnStyle('#1e293b')}>
                ↻ Refresh
              </button>
              <button
                type="button"
                disabled={Boolean(busyKey?.startsWith('diagnose:'))}
                onClick={() => runAiDoctor(selectedLogService, false)}
                style={btnStyle('#4f46e5')}
              >
                🩺 Diagnose Error
              </button>
              <button
                type="button"
                disabled={Boolean(busyKey?.startsWith('diagnose:'))}
                onClick={() => runAiDoctor(selectedLogService, true)}
                style={btnStyle('linear-gradient(135deg, #059669, #0284c7)')}
              >
                🛠️ Diagnose & Auto-Fix
              </button>
              <button type="button" onClick={() => setSelectedLogService(null)} style={btnStyle('#7f1d1d')}>
                ✕ Close
              </button>
            </div>
          </div>

          {diagnosisResult?.diagnosis && (
            <div style={{ background: '#0f172a', border: '1px solid #38bdf8', borderRadius: '10px', padding: '0.75rem', marginBottom: '0.75rem', fontSize: '0.84rem' }}>
              <div style={{ fontWeight: 800, color: '#38bdf8', marginBottom: '0.25rem' }}>
                AI Diagnosis ({String(diagnosisResult.diagnosis.severity || 'info').toUpperCase()})
              </div>
              <div>{diagnosisResult.diagnosis.plainEnglishSummary}</div>
              <div style={{ fontSize: '0.76rem', color: '#94a3b8', marginTop: '0.35rem' }}>
                Root Cause: {diagnosisResult.diagnosis.rootCause} · Recommended: <code>{diagnosisResult.diagnosis.recommendedAction}</code>
              </div>
            </div>
          )}

          <pre
            style={{
              background: '#020617',
              color: '#cbd5e1',
              padding: '0.85rem',
              borderRadius: '10px',
              border: '1px solid #1e293b',
              fontSize: '0.74rem',
              maxHeight: '340px',
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              margin: 0,
            }}
          >
            {logLoading ? 'Streaming logs...' : logText}
          </pre>
        </div>
      )}

      {/* MARKET SPY & AUTO-UPGRADES PANEL */}
      <div style={{ ...cardStyle, marginBottom: '1rem', borderColor: '#3b82f6' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1rem', fontWeight: 800 }}>🕵️ Market Spy & Auto-Upgrades (4:30 AM MST Daily)</h2>
            <div style={{ fontSize: '0.75rem', color: '#94a3b8' }}>
              Tracks top 12 national insurance advertisers, extracts winning hooks, and auto-upgrades queued IWG posts to beat them by +5 pts.
            </div>
          </div>
          <button
            type="button"
            disabled={busyKey === 'soc:spy'}
            onClick={() => runAction('soc:spy', 'social_engine_control', 'competitor_spy', { command: 'run_competitor_spy' })}
            style={btnStyle('linear-gradient(135deg, #2563eb, #7c3aed)')}
          >
            {busyKey === 'soc:spy' ? 'Spying & Upgrading...' : '🕵️ Run Competitor Spy & Upgrade Queue Now'}
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '0.75rem' }}>
          <div style={{ background: '#020617', border: '1px solid #1e293b', borderRadius: '10px', padding: '0.75rem' }}>
            <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#38bdf8', marginBottom: '0.45rem' }}>
              TOP ACTIVE COMPETITOR BENCHMARKS ({competitorSpy.benchmarks.length})
            </div>
            {competitorSpy.benchmarks.slice(0, 5).map((b: any) => (
              <div key={b.id} style={{ borderBottom: '1px solid #0f172a', padding: '0.45rem 0', fontSize: '0.76rem' }}>
                <div style={{ fontWeight: 700, color: '#f8fafc' }}>
                  {b.competitor_name} · <span style={{ color: '#f59e0b' }}>{b.days_running}d active</span> ·{' '}
                  <span style={{ color: '#34d399' }}>{b.benchmark_strength_score}/100</span>
                </div>
                <div style={{ color: '#94a3b8', marginTop: '0.15rem' }}>{b.extracted_hook_structure}</div>
                <div style={{ color: '#a7f3d0', marginTop: '0.2rem' }}>↳ IWG Counter: {String(b.iwg_counter_formula || '').slice(0, 140)}</div>
              </div>
            ))}
            {competitorSpy.benchmarks.length === 0 && (
              <div style={{ color: '#64748b', fontSize: '0.78rem' }}>Click Run Competitor Spy to harvest today&apos;s top benchmarks.</div>
            )}
          </div>

          <div style={{ background: '#020617', border: '1px solid #1e293b', borderRadius: '10px', padding: '0.75rem' }}>
            <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#34d399', marginBottom: '0.45rem' }}>
              AUTO-UPGRADED IWG QUEUED POSTS ({competitorSpy.upgradedPosts.length})
            </div>
            {competitorSpy.upgradedPosts.slice(0, 5).map((p: any) => (
              <div key={p.id} style={{ borderBottom: '1px solid #0f172a', padding: '0.45rem 0', fontSize: '0.76rem' }}>
                <div style={{ fontWeight: 700, color: '#fff' }}>
                  [{String(p.platform || 'fb').toUpperCase()}] {p.hook_text}
                </div>
                <div style={{ color: '#94a3b8', marginTop: '0.15rem' }}>
                  Score: <strong style={{ color: '#34d399' }}>{p.predicted_virality_score}/100</strong> · Upgraded {p.auto_upgraded_count}x · Status: {p.status}
                </div>
              </div>
            ))}
            {competitorSpy.upgradedPosts.length === 0 && (
              <div style={{ color: '#64748b', fontSize: '0.78rem' }}>No queued posts upgraded yet.</div>
            )}
          </div>
        </div>
      </div>

      {/* RECENT OPS AUDIT TRAIL */}
      <div style={cardStyle}>
        <h2 style={{ margin: '0 0 0.65rem 0', fontSize: '0.98rem', fontWeight: 800 }}>🧾 Recent Servicing Audit Log</h2>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
            <thead>
              <tr style={{ color: '#94a3b8', textAlign: 'left', borderBottom: '1px solid #1e293b' }}>
                <th style={{ padding: '0.45rem' }}>Time</th>
                <th style={{ padding: '0.45rem' }}>Actor</th>
                <th style={{ padding: '0.45rem' }}>Action</th>
                <th style={{ padding: '0.45rem' }}>Target</th>
                <th style={{ padding: '0.45rem' }}>Status</th>
                <th style={{ padding: '0.45rem' }}>Summary</th>
              </tr>
            </thead>
            <tbody>
              {(data?.recentAudits || []).slice(0, 12).map((row: any) => (
                <tr key={row.id} style={{ borderBottom: '1px solid #0f172a' }}>
                  <td style={{ padding: '0.45rem', color: '#94a3b8' }}>
                    {row.created_at ? new Date(row.created_at).toLocaleTimeString() : '-'}
                  </td>
                  <td style={{ padding: '0.45rem' }}>{row.actor_email}</td>
                  <td style={{ padding: '0.45rem', fontWeight: 700, color: '#38bdf8' }}>{row.action}</td>
                  <td style={{ padding: '0.45rem' }}>{row.target}</td>
                  <td style={{ padding: '0.45rem', color: row.status === 'ok' ? '#34d399' : '#f87171', fontWeight: 700 }}>
                    {row.status}
                  </td>
                  <td style={{ padding: '0.45rem', color: '#cbd5e1' }}>{row.result_summary}</td>
                </tr>
              ))}
              {(!data?.recentAudits || data.recentAudits.length === 0) && (
                <tr>
                  <td colSpan={6} style={{ padding: '0.75rem', color: '#64748b', textAlign: 'center' }}>
                    No servicing actions recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
