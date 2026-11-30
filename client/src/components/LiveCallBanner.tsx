import React, { useEffect, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Phone, PhoneCall, Bell, BellOff, X, ArrowRight, Sparkles, CheckCircle2 } from 'lucide-react';

export interface LiveCallEvent {
  type: 'inbound_call_ringing' | 'warm_transfer_incoming' | 'sarah_call_analyzed';
  phone?: string;
  name?: string;
  product?: string;
  leadId?: string;
  analysis?: {
    summary: string;
    sentiment: string;
    sentiment_score?: number;
    recommended_action?: string;
    priority?: string;
  };
  timestamp: number;
}

/**
 * Pure Web Audio API executive concierge bell chime.
 * Two harmonic sine waves (587.33 Hz [D5] -> 880 Hz [A5]) with smooth exponential decay.
 * Zero external audio downloads needed, works offline and in Capacitor.
 */
export function playCallChime(isUrgent = false) {
  try {
    const isMuted = localStorage.getItem('iwg_call_chime_muted') === 'true';
    if (isMuted) return;

    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) return;
    const ctx = new AudioContextClass();
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const playTone = (freq: number, startDelay: number, duration: number, gainPeak: number) => {
      const now = ctx.currentTime + startDelay;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + duration);
    };

    // Tone 1: D5 (587.33 Hz)
    playTone(587.33, 0, 0.45, 0.22);
    // Tone 2: A5 (880.00 Hz) harmonic
    playTone(880.0, 0.14, 0.65, 0.28);

    // If urgent warm transfer, add a bright third accent tone
    if (isUrgent) {
      playTone(1174.66, 0.32, 0.8, 0.3);
    }
  } catch {
    // Non-fatal if browser policy blocks autoplay before initial user interaction
  }
}

export const LiveCallBanner: React.FC = () => {
  const navigate = useNavigate();
  const [activeEvent, setActiveEvent] = useState<LiveCallEvent | null>(null);
  const [isMuted, setIsMuted] = useState<boolean>(() => {
    return localStorage.getItem('iwg_call_chime_muted') === 'true';
  });
  const [countdown, setCountdown] = useState<number>(30);
  const timerRef = useRef<any>(null);

  const toggleMute = () => {
    const next = !isMuted;
    setIsMuted(next);
    localStorage.setItem('iwg_call_chime_muted', next ? 'true' : 'false');
    if (!next) {
      playCallChime(false);
    }
  };

  const dismissBanner = () => {
    setActiveEvent(null);
    if (timerRef.current) clearInterval(timerRef.current);
  };

  useEffect(() => {
    const handleLiveEvent = (e: CustomEvent<LiveCallEvent>) => {
      const detail = e.detail;
      if (!detail) return;

      setActiveEvent({
        ...detail,
        timestamp: Date.now(),
      });
      setCountdown(detail.type === 'sarah_call_analyzed' ? 12 : 30);

      // Trigger Web Audio Chime
      const isUrgent = detail.type === 'warm_transfer_incoming';
      playCallChime(isUrgent);
    };

    window.addEventListener('iwg-live-call-event' as any, handleLiveEvent as any);
    return () => {
      window.removeEventListener('iwg-live-call-event' as any, handleLiveEvent as any);
    };
  }, []);

  // Auto-dismiss countdown
  useEffect(() => {
    if (!activeEvent) return;

    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(timerRef.current);
          setActiveEvent(null);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [activeEvent]);

  if (!activeEvent) return null;

  const isTransfer = activeEvent.type === 'warm_transfer_incoming';
  const isAnalysis = activeEvent.type === 'sarah_call_analyzed';
  const callerName = activeEvent.name || (activeEvent as any).caller_name || 'Call-In Prospect';
  const callerPhone = activeEvent.phone || (activeEvent as any).caller_phone || '(480) 331-9455';
  const product = activeEvent.product || '2027 Medicare & Financial Inquiry';

  // AI Sentiment color pill
  const getSentimentBadge = (sent?: string) => {
    const s = String(sent || '').toLowerCase();
    if (s.includes('hot')) return { bg: '#dc2626', text: '#ffffff', label: '🔥 HOT LEAD' };
    if (s.includes('warm') || s.includes('interested')) return { bg: '#d97706', text: '#ffffff', label: '⭐ WARM' };
    if (s.includes('dnc') || s.includes('not call')) return { bg: '#475569', text: '#cbd5e1', label: '⛔ DNC' };
    return { bg: '#2563eb', text: '#ffffff', label: 'ℹ️ INQUIRING' };
  };

  return (
    <div
      role="alert"
      style={{
        width: '100%',
        backgroundColor: isTransfer
          ? '#7f1d1d'
          : isAnalysis
            ? '#312e81'
            : '#064e3b',
        backgroundImage: isTransfer
          ? 'linear-gradient(90deg, #7f1d1d 0%, #991b1b 50%, #450a0a 100%)'
          : isAnalysis
            ? 'linear-gradient(90deg, #1e1b4b 0%, #312e81 50%, #1e1b4b 100%)'
            : 'linear-gradient(90deg, #064e3b 0%, #065f46 50%, #022c22 100%)',
        color: '#ffffff',
        borderBottom: `2px solid ${isTransfer ? '#ef4444' : isAnalysis ? '#818cf8' : '#10b981'}`,
        boxShadow: '0 6px 20px rgba(0,0,0,0.35)',
        padding: '0.65rem 1.25rem',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '0.75rem',
        position: 'sticky',
        top: 0,
        zIndex: 9999,
        transition: 'all 0.3s ease',
        animation: 'slideDown 0.3s ease-out',
      }}
    >
      {/* Left side: Icon + Pulse Indicator + Caller details */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', flex: '1 1 320px' }}>
        <div
          style={{
            position: 'relative',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '42px',
            height: '42px',
            borderRadius: '50%',
            backgroundColor: isTransfer ? '#ef4444' : isAnalysis ? '#6366f1' : '#10b981',
            boxShadow: `0 0 16px ${isTransfer ? 'rgba(239, 68, 68, 0.7)' : isAnalysis ? 'rgba(99, 102, 241, 0.7)' : 'rgba(16, 185, 129, 0.7)'}`,
          }}
        >
          {isAnalysis ? (
            <Sparkles size={20} color="#ffffff" />
          ) : isTransfer ? (
            <PhoneCall size={20} color="#ffffff" className="animate-bounce" />
          ) : (
            <Phone size={20} color="#ffffff" />
          )}
        </div>

        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <span
              style={{
                fontSize: '0.7rem',
                fontWeight: 800,
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                padding: '0.15rem 0.45rem',
                borderRadius: '4px',
                backgroundColor: 'rgba(255, 255, 255, 0.2)',
                color: '#ffffff',
              }}
            >
              {isTransfer ? '🚨 LIVE WARM TRANSFER' : isAnalysis ? '✨ POST-CALL AI INSIGHTS' : '📞 LIVE CALL ON (480) 331-9455'}
            </span>

            {isAnalysis && activeEvent.analysis?.sentiment && (
              <span
                style={{
                  fontSize: '0.7rem',
                  fontWeight: 800,
                  padding: '0.15rem 0.5rem',
                  borderRadius: '4px',
                  backgroundColor: getSentimentBadge(activeEvent.analysis.sentiment).bg,
                  color: getSentimentBadge(activeEvent.analysis.sentiment).text,
                }}
              >
                {getSentimentBadge(activeEvent.analysis.sentiment).label}
              </span>
            )}

            <span style={{ fontSize: '0.75rem', color: 'rgba(255,255,255,0.7)' }}>
              ({countdown}s remaining)
            </span>
          </div>

          <div style={{ fontSize: '0.95rem', fontWeight: 700, marginTop: '2px', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span>{callerName}</span>
            <span style={{ color: 'rgba(255, 255, 255, 0.75)', fontWeight: 500 }}>•</span>
            <span style={{ color: '#fed7aa', fontFamily: 'monospace' }}>{callerPhone}</span>
          </div>

          <div style={{ fontSize: '0.8rem', color: '#e2e8f0', marginTop: '1px', maxWidth: '650px', lineHeight: 1.3 }}>
            {isAnalysis && activeEvent.analysis?.summary
              ? activeEvent.analysis.summary
              : `${product} — Sarah answering on Ring 1 (<150ms)`}
          </div>
        </div>
      </div>

      {/* Right side: Action Buttons + Sound Toggle + Dismiss */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
        {/* Sound Chime Toggle */}
        <button
          type="button"
          onClick={toggleMute}
          title={isMuted ? 'Unmute Call Bell Chime' : 'Mute Call Bell Chime'}
          style={{
            background: 'rgba(255, 255, 255, 0.15)',
            border: '1px solid rgba(255, 255, 255, 0.25)',
            color: '#ffffff',
            borderRadius: '6px',
            padding: '0.4rem 0.6rem',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '0.35rem',
            fontSize: '0.8rem',
            fontWeight: 600,
          }}
        >
          {isMuted ? <BellOff size={15} color="#fca5a5" /> : <Bell size={15} color="#86efac" />}
          <span>{isMuted ? 'Muted' : 'Chime'}</span>
        </button>

        {/* Action Button: Open Call / Claim Transfer / View Lead */}
        {isTransfer ? (
          <button
            type="button"
            onClick={() => {
              dismissBanner();
              window.dispatchEvent(new CustomEvent('iwg-open-warm-transfer', { detail: { phone: callerPhone, name: callerName } }));
            }}
            style={{
              backgroundColor: '#ffffff',
              color: '#991b1b',
              border: 'none',
              borderRadius: '6px',
              padding: '0.45rem 0.9rem',
              fontWeight: 800,
              fontSize: '0.85rem',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '0.35rem',
              boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
            }}
          >
            <span>Claim Warm Transfer</span>
            <ArrowRight size={15} />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              dismissBanner();
              if (activeEvent.leadId) {
                navigate(`/leads?search=${encodeURIComponent(callerPhone)}`);
              } else {
                window.dispatchEvent(new CustomEvent('iwg-open-sarah-voice', { detail: { mode: 'inbound', phone: callerPhone } }));
              }
            }}
            style={{
              backgroundColor: '#ffffff',
              color: isAnalysis ? '#312e81' : '#064e3b',
              border: 'none',
              borderRadius: '6px',
              padding: '0.45rem 0.9rem',
              fontWeight: 800,
              fontSize: '0.85rem',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '0.35rem',
              boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
            }}
          >
            {isAnalysis ? <CheckCircle2 size={15} /> : <Phone size={15} />}
            <span>{isAnalysis ? 'View Lead Record' : 'Open Call Console'}</span>
            <ArrowRight size={15} />
          </button>
        )}

        {/* Dismiss Button */}
        <button
          type="button"
          onClick={dismissBanner}
          title="Dismiss notification"
          aria-label="Dismiss notification"
          style={{
            background: 'none',
            border: 'none',
            color: 'rgba(255, 255, 255, 0.75)',
            cursor: 'pointer',
            padding: '0.35rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: '4px',
          }}
        >
          <X size={18} />
        </button>
      </div>
    </div>
  );
};
