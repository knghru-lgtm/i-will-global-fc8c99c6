(function () {
  const IS_TOP_FRAME = typeof window === 'undefined' || !window.top || window === window.top;
  if (typeof window.__IWG_GV_RECEPTIONIST_CLEANUP__ === 'function') {
    try {
      window.__IWG_GV_RECEPTIONIST_CLEANUP__();
    } catch {}
  }
  window.__IWG_GV_RECEPTIONIST_ACTIVE__ = true;

  const EXTENSION_BUILD = '2026-11-16-v17';
  const SELECTORS = [
    'button[gv-test-id="in-call-pickup-call"]',
    'button.pickup-call-button',
    'gv-incoming-call button[gv-call-chip]:not(:has(.decline-icon))',
    'button[aria-label*="Answer" i]',
    '[data-test-id*="answer" i]',
    '[gv-test-id*="answer" i]',
    'button[aria-label*="Accept" i]',
    'button[data-call-action="answer"]',
    'div[role="button"][aria-label*="Answer" i]',
    '[aria-label*="Pick up" i]',
  ];
  const cloudDaemonCfg =
    typeof window !== 'undefined' && window.__IWG_CLOUD_DAEMON_CONFIG__
      ? window.__IWG_CLOUD_DAEMON_CONFIG__
      : null;
  const RUNNER_MODE = cloudDaemonCfg ? 'cloud-daemon' : 'chrome-extension';
  const OPENING_GREETING =
    'Thank you for calling IWG Insurance and Financial Services, where we serve as your 100% free fiduciary advisory representing over 104 premier carriers with zero broker fees. This is Sarah speaking. How may I direct your call today?';
  const AFTER_HOURS_GREETING =
    'Thank you for calling I Will Global. Our advisors are currently offline for the evening, but I am right here to get you scheduled for a dedicated telephone consultation during our regular business hours, Monday through Friday from 8 AM to 5 PM Arizona time. Whom do I have the pleasure of speaking with?';

  let autoAnswerEnabled = true;
  let standbyForCloud = false;
  let callActive = false;
  let pendingAnswerAttempt = false;
  let pendingAnswerStartedTs = 0;
  let pendingCallerPhone = '';
  let activeCallIsBusinessHours = true;
  let isSpeaking = false;
  let turnInFlight = false;
  let lastAnswerClickTs = 0;
  let lastCallStartTs = 0;
  let lastCallEndedTs = 0;
  let lastSpeechEndedAt = 0;
  let lastSarahSpokenText = '';
  let totalCallsAnswered = 0;
  let callHistory = [];
  let activeAudio = null;
  let preloadedGreeting = null;
  let preloadedAfterHoursGreeting = null;

  const phoenixFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Phoenix',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  function nthWeekdayOfMonth(year, month1Based, targetDow, n) {
    const firstDow = new Date(Date.UTC(year, month1Based - 1, 1)).getUTCDay();
    return 1 + ((7 + targetDow - firstDow) % 7) + (n - 1) * 7;
  }

  function lastWeekdayOfMonth(year, month1Based, targetDow) {
    const lastDate = new Date(Date.UTC(year, month1Based, 0));
    const lastDom = lastDate.getUTCDate();
    const lastDow = lastDate.getUTCDay();
    return lastDom - ((7 + lastDow - targetDow) % 7);
  }

  function isObservedFixedHoliday(year, month, day, targetMonth, targetDay) {
    if (month === targetMonth && day === targetDay) return true;
    const actualDow = new Date(Date.UTC(year, targetMonth - 1, targetDay)).getUTCDay();
    if (actualDow === 6) {
      const obs = new Date(Date.UTC(year, targetMonth - 1, targetDay - 1));
      return obs.getUTCMonth() + 1 === month && obs.getUTCDate() === day;
    }
    if (actualDow === 0) {
      const obs = new Date(Date.UTC(year, targetMonth - 1, targetDay + 1));
      return obs.getUTCMonth() + 1 === month && obs.getUTCDate() === day;
    }
    return false;
  }

  function isArizonaHoliday(year, month, day) {
    if (isObservedFixedHoliday(year, month, day, 1, 1)) return true;   // New Year's Day
    if (isObservedFixedHoliday(year, month, day, 6, 19)) return true;  // Juneteenth
    if (isObservedFixedHoliday(year, month, day, 7, 4)) return true;   // Independence Day
    if (isObservedFixedHoliday(year, month, day, 11, 11)) return true; // Veterans Day
    if (isObservedFixedHoliday(year, month, day, 12, 25)) return true; // Christmas Day
    if (month === 1 && day === nthWeekdayOfMonth(year, 1, 1, 3)) return true;  // MLK Day (3rd Mon Jan)
    if (month === 2 && day === nthWeekdayOfMonth(year, 2, 1, 3)) return true;  // Presidents' Day (3rd Mon Feb)
    if (month === 5 && day === lastWeekdayOfMonth(year, 5, 1)) return true;    // Memorial Day (Last Mon May)
    if (month === 9 && day === nthWeekdayOfMonth(year, 9, 1, 1)) return true;  // Labor Day (1st Mon Sep)
    if (month === 11 && day === nthWeekdayOfMonth(year, 11, 4, 4)) return true; // Thanksgiving (4th Thu Nov)
    return false;
  }

  function isPhoenixBusinessHoursNow() {
    try {
      const parts = phoenixFmt.formatToParts(new Date());
      const year = Number(parts.find((p) => p.type === 'year')?.value || 2026);
      const month = Number(parts.find((p) => p.type === 'month')?.value || 1);
      const day = Number(parts.find((p) => p.type === 'day')?.value || 1);
      const weekday = parts.find((p) => p.type === 'weekday')?.value || 'Monday';
      const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
      const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);

      const isBusinessDay = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].includes(weekday);
      if (!isBusinessDay) return false;
      if (isArizonaHoliday(year, month, day)) return false;

      const mins = hour * 60 + minute;
      // Strict Business Hours: Monday–Saturday, 9:00 AM (540) – 7:00 PM (1140) America/Phoenix (MST, no DST)
      return mins >= 9 * 60 && mins < 19 * 60;
    } catch {
      return false;
    }
  }
  let playReqCounter = 0;
  const pendingPlayResolvers = new Map();

  let sessionContext = {
    mode: 'inbound',
    source_channel: 'call_in_lead',
    lead_id: '',
    prospect_name: '',
    prospect_phone: '',
    address: '',
    state: 'AZ',
  };
  let recognition = null;
  let recRunning = false;
  let sarahAudioCtx = null;

  function isEchoOfSarah(spokenText) {
    const clean = String(spokenText || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean || clean.length < 2) return true;
    if (
      /thank you for calling iwg|100 free fiduciary|representing over 104 premier carriers|zero broker fees|this is sarah speaking|how may i direct your call|42 member team directory|six core divisions|please reply yes to that confirmation|i have scheduled your .* appointment|principal broker king amen ra/i.test(
        clean
      )
    ) {
      return true;
    }
    const cleanLastSarah = String(lastSarahSpokenText || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleanLastSarah && clean.length >= 14 && cleanLastSarah.includes(clean)) {
      return true;
    }
    return false;
  }

  function ensureKeepAliveAudio() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!sarahAudioCtx || sarahAudioCtx.state === 'closed') {
        sarahAudioCtx = new AudioCtx();
      }
      if (sarahAudioCtx.state === 'suspended') {
        sarahAudioCtx.resume().catch(() => {});
      }
      return sarahAudioCtx;
    } catch {
      return null;
    }
  }

  const observedShadowRoots = new WeakSet();
  let rootMutationObserver = null;

  function queryAllDeep(root = document) {
    const out = [];
    const visited = new Set();
    const walk = (node) => {
      if (!node || visited.has(node)) return;
      visited.add(node);
      let all = [];
      try {
        all = node.querySelectorAll ? node.querySelectorAll('*') : [];
      } catch {
        all = [];
      }
      for (const el of all) {
        const tag = el.tagName;
        if (
          tag === 'BUTTON' ||
          el.hasAttribute?.('role') ||
          el.hasAttribute?.('aria-label') ||
          el.hasAttribute?.('gv-test-id') ||
          el.hasAttribute?.('data-test-id') ||
          el.hasAttribute?.('data-e2e') ||
          el.hasAttribute?.('mattooltip') ||
          el.hasAttribute?.('data-tooltip') ||
          el.hasAttribute?.('title')
        ) {
          out.push(el);
        }
        if (el.shadowRoot) {
          if (rootMutationObserver && !observedShadowRoots.has(el.shadowRoot)) {
            observedShadowRoots.add(el.shadowRoot);
            try {
              rootMutationObserver.observe(el.shadowRoot, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['aria-label', 'class', 'style', 'hidden', 'disabled', 'data-call-action'],
              });
            } catch {}
          }
          walk(el.shadowRoot);
        }
        if (tag === 'IFRAME') {
          try {
            if (el.contentDocument) walk(el.contentDocument);
          } catch {}
        }
      }
    };
    walk(root);
    return out;
  }

  function isElementVisible(el) {
    if (!el || el.disabled) return false;
    if (el.hasAttribute?.('hidden') || el.getAttribute?.('aria-hidden') === 'true') return false;
    if (
      el.closest?.(
        '#iwg-gv-receptionist-badge, [hidden], [data-sarah-synthetic-test="true"], #sarah-synthetic-answer-btn, #sarah-synthetic-hangup-btn'
      )
    ) {
      return false;
    }
    try {
      const style = window.getComputedStyle(el);
      if (!style || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
        return false;
      }
      // Allow occluded/minimized tabs (visibilityState === 'hidden') where getBoundingClientRect may report small/zero bounds
      if (document.visibilityState === 'visible') {
        const rect = el.getBoundingClientRect?.();
        if (rect && (rect.width === 0 || rect.height === 0)) return false;
      }
      return true;
    } catch {
      return true;
    }
  }

  function clickSingleTarget(targetBtn) {
    if (!targetBtn) return;
    try {
      targetBtn.scrollIntoView?.({ block: 'center', inline: 'center' });
      targetBtn.focus?.();
      targetBtn.click();
    } catch {}
  }

  function clickElement(el, isAnswerPickup = false) {
    if (!el) return;
    const parentBtn = el.closest?.('button, [role="button"]');
    const primaryTarget = parentBtn || el;
    try {
      primaryTarget.scrollIntoView?.({ block: 'center', inline: 'center' });
      primaryTarget.focus?.();
    } catch {}

    let cx = 0;
    let cy = 0;
    try {
      const rect = primaryTarget.getBoundingClientRect?.();
      if (rect && rect.width > 0 && rect.height > 0) {
        cx = Math.round(rect.left + rect.width / 2);
        cy = Math.round(rect.top + rect.height / 2);
      }
    } catch {}

    // Method 1: Direct DOM .click() on the Answer/target button element
    clickSingleTarget(primaryTarget);

    // Method 2 + Method 3 (for Answer pickup): Trusted Puppeteer mouse.click(x,y) + keyboard.press('Enter')
    if (isAnswerPickup && typeof window !== 'undefined' && typeof window.__iwgMultiVectorPickup === 'function') {
      try {
        window.__iwgMultiVectorPickup(cx, cy).catch?.(() => {});
      } catch {}
      return;
    }

    if (typeof window !== 'undefined' && typeof window.__iwgTrustedClick === 'function' && cx > 0 && cy > 0) {
      try {
        window.__iwgTrustedClick(cx, cy).catch?.(() => {});
      } catch {}
    }
  }

  function updateStatusBanner(text, color = '#10b981') {
    try {
      if (typeof document === 'undefined' || !document.body) return;
      let badge = document.getElementById('iwg-gv-receptionist-badge');
      let dot = null;
      let label = null;
      if (!badge) {
        badge = document.createElement('div');
        badge.id = 'iwg-gv-receptionist-badge';
        badge.style.cssText =
          'position:fixed;bottom:14px;left:14px;z-index:2147483647;pointer-events:none;background:rgba(15,23,42,0.95);border:2px solid #10b981;border-radius:12px;padding:8px 14px;color:#f8fafc;font-family:system-ui,-apple-system,sans-serif;font-size:12px;font-weight:700;box-shadow:0 8px 25px rgba(0,0,0,0.45);display:flex;align-items:center;gap:8px;';
        dot = document.createElement('span');
        dot.setAttribute('data-iwg-role', 'dot');
        label = document.createElement('span');
        label.setAttribute('data-iwg-role', 'label');
        badge.appendChild(dot);
        badge.appendChild(label);
        document.body.appendChild(badge);
      } else {
        dot = badge.querySelector('[data-iwg-role="dot"]') || badge.firstElementChild;
        label = badge.querySelector('[data-iwg-role="label"]') || badge.lastElementChild;
      }
      badge.style.borderColor = color;
      if (dot) {
        dot.style.cssText = `display:inline-block;width:9px;height:9px;border-radius:50%;background:${color};box-shadow:0 0 8px ${color};`;
      }
      if (label) {
        label.textContent = String(text || '');
      }
    } catch {}
  }

  async function callSarahBackend(endpoint, payload) {
    // Ultra-fast (<1ms) Node IPC bridge when running inside cloud-voip-daemon Puppeteer on Google Cloud
    if (typeof window !== 'undefined' && typeof window.__iwgDaemonBridgeCall === 'function') {
      try {
        const directRes = await window.__iwgDaemonBridgeCall(endpoint, payload);
        if (directRes) return directRes;
      } catch {}
    }

    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id && chrome.runtime.sendMessage) {
      const viaBg = await new Promise((resolve) => {
        let done = false;
        const timer = setTimeout(() => {
          if (!done) {
            done = true;
            resolve(null);
          }
        }, 6500);
        try {
          chrome.runtime.sendMessage({ type: 'IWG_SARAH_API', endpoint, payload }, (res) => {
            void chrome.runtime.lastError;
            if (!done) {
              done = true;
              clearTimeout(timer);
              resolve(res?.data || null);
            }
          });
        } catch {
          if (!done) {
            done = true;
            clearTimeout(timer);
            resolve(null);
          }
        }
      });
      if (viaBg) return viaBg;
    }

    const bases = cloudDaemonCfg?.apiBase
      ? [cloudDaemonCfg.apiBase, 'https://voice.iwillglobal.com', 'http://127.0.0.1:4000']
      : ['https://voice.iwillglobal.com', 'http://127.0.0.1:4000', 'https://iwillglobal.com'];
    for (const base of bases) {
      try {
        const res = await fetch(`${base}${endpoint}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload || {}),
        });
        if (res.ok) {
          return await res.json();
        }
      } catch {}
    }
    return null;
  }

  async function preloadSarahNaturalGreeting() {
    try {
      const [openTts, closedTts] = await Promise.all([
        callSarahBackend('/api/sarah/tts', { text: OPENING_GREETING }),
        callSarahBackend('/api/sarah/tts', { text: AFTER_HOURS_GREETING }),
      ]);
      if (openTts && openTts.audio_base64) {
        preloadedGreeting = {
          audio_base64: openTts.audio_base64,
          audio_mime: openTts.audio_mime || 'audio/wav',
          rest_audio_base64: null,
        };
        window.postMessage(
          { __iwg_webrtc__: true, type: 'IWG_SARAH_PREWARM_WAV', base64: openTts.audio_base64 },
          '*'
        );
      }
      if (closedTts && closedTts.audio_base64) {
        preloadedAfterHoursGreeting = {
          audio_base64: closedTts.audio_base64,
          audio_mime: closedTts.audio_mime || 'audio/wav',
          rest_audio_base64: null,
        };
        window.postMessage(
          { __iwg_webrtc__: true, type: 'IWG_SARAH_PREWARM_WAV', base64: closedTts.audio_base64 },
          '*'
        );
      }
    } catch {}
  }
  if (IS_TOP_FRAME) {
    preloadSarahNaturalGreeting();
  }

  function playSingleWavBase64(base64, mime = 'audio/wav', maxMs = 30000) {
    return new Promise((resolve) => {
      if (!base64) return resolve(false);

      // First route through the MAIN-world WebRTC Virtual Audio Bridge so the phone caller hears Sarah directly over WebRTC
      const hasWebRtcBridge =
        Boolean(typeof window !== 'undefined' && window.__IWG_WEBRTC_BRIDGE_INSTALLED__) ||
        (typeof document !== 'undefined' &&
          document.documentElement?.getAttribute('data-iwg-webrtc-bridge') === 'ready');

      if (hasWebRtcBridge) {
        const requestId = `wav-${++playReqCounter}-${Date.now()}`;
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            pendingPlayResolvers.delete(requestId);
            resolve(true);
          }
        }, maxMs);

        pendingPlayResolvers.set(requestId, (ok) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          pendingPlayResolvers.delete(requestId);
          if (ok) {
            resolve(true);
          } else {
            playViaHtmlAudioFallback(base64, mime, maxMs).then(resolve);
          }
        });

        window.postMessage(
          {
            __iwg_webrtc__: true,
            type: 'IWG_SARAH_PLAY_WAV',
            base64,
            mime,
            requestId,
          },
          '*'
        );
        return;
      }

      playViaHtmlAudioFallback(base64, mime, maxMs).then(resolve);
    });
  }

  function playViaHtmlAudioFallback(base64, mime = 'audio/wav', maxMs = 18000) {
    return new Promise((resolve) => {
      try {
        if (activeAudio) {
          try {
            activeAudio.pause();
            activeAudio.src = '';
          } catch {}
          activeAudio = null;
        }
        ensureKeepAliveAudio();
        const audio = new Audio(`data:${mime};base64,${base64}`);
        activeAudio = audio;
        let settled = false;
        const done = (ok) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (activeAudio === audio) activeAudio = null;
          resolve(ok);
        };
        const timer = setTimeout(() => done(true), maxMs);
        audio.onended = () => done(true);
        audio.onerror = () => done(false);
        const p = audio.play();
        if (p && typeof p.catch === 'function') {
          p.catch(() => done(false));
        }
      } catch {
        resolve(false);
      }
    });
  }

  async function speakSarahNaturalVoice(text, audioBase64, audioMime, restText, preloadedRestBase64, onDone) {
    if (!text) {
      isSpeaking = false;
      onDone?.();
      return;
    }
    lastSarahSpokenText = text;
    isSpeaking = true;
    if (recognition && recRunning) {
      try {
        recognition.stop();
        recRunning = false;
      } catch {}
    }

    let primaryBase64 = audioBase64;
    let primaryMime = audioMime || 'audio/wav';
    if (!primaryBase64 && text) {
      if (text === OPENING_GREETING && preloadedGreeting?.audio_base64) {
        primaryBase64 = preloadedGreeting.audio_base64;
        primaryMime = preloadedGreeting.audio_mime || 'audio/wav';
      } else if (text === AFTER_HOURS_GREETING && preloadedAfterHoursGreeting?.audio_base64) {
        primaryBase64 = preloadedAfterHoursGreeting.audio_base64;
        primaryMime = preloadedAfterHoursGreeting.audio_mime || 'audio/mpeg';
      } else {
        const ttsRes = await callSarahBackend('/api/sarah/tts', { text });
        if (ttsRes?.audio_base64) {
          primaryBase64 = ttsRes.audio_base64;
          primaryMime = ttsRes.audio_mime || 'audio/wav';
        }
      }
    }

    if (primaryBase64) {
      const cleanRest = text === OPENING_GREETING ? '' : String(restText || '').trim();
      const restPromise =
        cleanRest && preloadedRestBase64
          ? Promise.resolve({ audio_base64: preloadedRestBase64, audio_mime: 'audio/wav' })
          : cleanRest
          ? callSarahBackend('/api/sarah/tts', { text: cleanRest })
          : Promise.resolve(null);

      await playSingleWavBase64(primaryBase64, primaryMime);
      if (cleanRest) {
        const restTts = await restPromise;
        if (restTts?.audio_base64) {
          await playSingleWavBase64(restTts.audio_base64, restTts.audio_mime || 'audio/wav');
        }
      }
    }

    isSpeaking = false;
    lastSpeechEndedAt = Date.now();
    setTimeout(startListening, 550);
    onDone?.();
  }

  async function processCallerTurn(turnPayload) {
    if (!callActive || isSpeaking || turnInFlight) return;
    if (Date.now() - lastSpeechEndedAt < 500) return;

    const spokenText = String(turnPayload?.message || '').trim();
    const callerAudioBase64 = turnPayload?.caller_audio_base64 || null;
    const callerAudioMime = turnPayload?.caller_audio_mime || 'audio/webm';

    if (spokenText && isEchoOfSarah(spokenText)) return;
    if (!spokenText && !callerAudioBase64) return;

    turnInFlight = true;
    if (spokenText) {
      updateStatusBanner(`🎧 Caller: "${spokenText.slice(0, 42)}..." — Sarah Replying`, '#38bdf8');
      callHistory.push({ speaker: 'user', text: spokenText });
    } else {
      updateStatusBanner(`🎧 Processing Caller WebRTC Audio — Sarah Replying`, '#38bdf8');
    }

    const res = await callSarahBackend('/api/sarah/turn', {
      message: spokenText,
      caller_audio_base64: callerAudioBase64,
      caller_audio_mime: callerAudioMime,
      skip_inline_tts: false,
      history: callHistory.slice(-12),
      context: sessionContext,
    });
    turnInFlight = false;

    if (!res || res.is_echo || res.is_silence || !res.reply) {
      return;
    }

    if (!spokenText && res.transcribed_user_text) {
      callHistory.push({ speaker: 'user', text: res.transcribed_user_text });
    }

    if (res.lead_id) sessionContext.lead_id = res.lead_id;
    if (res.prospect_name) sessionContext.prospect_name = res.prospect_name;
    if (res.prospect_phone) sessionContext.prospect_phone = res.prospect_phone;
    if (res.prospect_address) sessionContext.address = res.prospect_address;
    if (res.prospect_state) sessionContext.state = res.prospect_state;
    if (res.how_heard) sessionContext.how_heard = res.how_heard;

    const reply = res.reply;
    callHistory.push({ speaker: 'sarah', text: reply });
    updateStatusBanner(`🎙️ Sarah Speaking (Vindemiatrix Natural Voice) • (480) 331-9455`, '#10b981');
    await speakSarahNaturalVoice(
      reply,
      res.audio_base64 || null,
      res.audio_mime || 'audio/wav',
      res.rest_text || '',
      null
    );

    if (res.should_hangup) {
      setTimeout(() => {
        if (callActive && !isSpeaking) {
          hangupActiveGoogleVoiceCall();
        }
      }, 1500);
    }
  }

  // Listen for WebRTC audio & connection events from webrtc-bridge.js (MAIN world)
  window.addEventListener('message', (ev) => {
    const data = ev?.data;
    if (!data || !data.__iwg_webrtc__) return;
    if (data.type === 'IWG_SARAH_PLAY_DONE' && data.requestId) {
      const fn = pendingPlayResolvers.get(data.requestId);
      if (fn) fn(Boolean(data.ok));
    } else if (data.type === 'IWG_WEBRTC_CALL_CONNECTED' || data.type === 'IWG_SUBFRAME_CALL_ANSWERED') {
      if (IS_TOP_FRAME && !callActive) {
        pendingAnswerAttempt = false;
        onIncomingCallAnswered(data.callerPhone || pendingCallerPhone);
      }
    } else if (data.type === 'IWG_WEBRTC_CALL_ENDED') {
      if (callActive && Date.now() - lastCallStartTs > 1500) {
        callActive = false;
        pendingAnswerAttempt = false;
        lastCallEndedTs = Date.now();
      }
    } else if (data.type === 'IWG_CALLER_WEBRTC_AUDIO' && data.audioBase64) {
      processCallerTurn({
        caller_audio_base64: data.audioBase64,
        caller_audio_mime: data.mimeType || 'audio/webm',
      });
    }
  });

  function startListening() {
    if (!callActive || isSpeaking || recRunning) return;
    // When the MAIN-world WebRTC Direct Audio Bridge is active, incoming caller speech is captured
    // 100% digitally from the WebRTC MediaStreamTrack — NEVER open the PC's physical microphone (prevents room noise, hiss, and feedback)!
    if (
      typeof document !== 'undefined' &&
      document.documentElement?.getAttribute('data-iwg-webrtc-bridge') === 'ready'
    ) {
      return;
    }
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) return;
    if (!recognition) {
      const rec = new SpeechRec();
      rec.continuous = true;
      rec.interimResults = false;
      rec.lang = 'en-US';
      rec.onstart = () => {
        recRunning = true;
      };
      rec.onresult = async (ev) => {
        if (!callActive || isSpeaking || turnInFlight) return;
        if (Date.now() - lastSpeechEndedAt < 500) return;

        let finalTranscript = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          if (ev.results[i].isFinal) {
            finalTranscript += ' ' + (ev.results[i][0]?.transcript || '');
          }
        }
        const clean = finalTranscript.trim();
        if (!clean || isEchoOfSarah(clean)) return;
        await processCallerTurn({ message: clean });
      };
      rec.onend = () => {
        recRunning = false;
        if (callActive && !isSpeaking && !turnInFlight) {
          setTimeout(() => {
            if (callActive && !isSpeaking && !recRunning) {
              try {
                rec.start();
                recRunning = true;
              } catch {}
            }
          }, 300);
        }
      };
      rec.onerror = () => {
        recRunning = false;
      };
      recognition = rec;
    }
    try {
      recognition.start();
      recRunning = true;
    } catch {}
  }

  function extractActiveCallerPhone() {
    const callContainers = document.querySelectorAll(
      '[class*="incoming" i], [class*="active-call" i], [aria-label*="Incoming call" i], [aria-label*="Call with" i], [role="alertdialog"]'
    );
    for (const c of callContainers) {
      if (!isElementVisible(c)) continue;
      const txt = c.innerText || '';
      const matches = txt.match(/(\+?1?[-.\s]?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4})/g) || [];
      for (const m of matches) {
        const digits = m.replace(/\D/g, '').slice(-10);
        if (digits && digits !== '4803319455') {
          return m.trim();
        }
      }
    }
    return '';
  }

  let nextForcedBusinessHours = null;
  let lastHangupClickTs = 0;

  function hangupActiveGoogleVoiceCall() {
    window.postMessage({ __iwg_webrtc__: true, type: 'IWG_SARAH_STOP_WAV' }, '*');
    lastHangupClickTs = Date.now();
    try {
      const elements = queryAllDeep(document);
      for (const el of elements) {
        if (!isElementVisible(el)) continue;
        const aria = String(el.getAttribute?.('aria-label') || '').trim();
        const title = String(el.getAttribute?.('title') || el.getAttribute?.('mattooltip') || '').trim();
        const testId = String(el.getAttribute?.('gv-test-id') || '').trim();
        const txt = String(el.textContent || '').trim();
        if (/\b(end\s*call|hang\s*up|leave\s*call|disconnect|call_end)\b/i.test(`${aria} ${title} ${testId} ${txt}`)) {
          clickElement(el);
        }
      }
    } catch {}
    callActive = false;
    pendingAnswerAttempt = false;
    lastCallEndedTs = Date.now();
  }

  function onIncomingCallAnswered(customCallerPhone, silentInternalOnly = false) {
    if (callActive && Date.now() - lastCallStartTs < 8000) {
      return;
    }
    pendingAnswerAttempt = false;
    callActive = true;
    lastCallStartTs = Date.now();
    totalCallsAnswered += 1;
    callHistory = [];
    const callerPhone = customCallerPhone || extractActiveCallerPhone();
    const isBusinessHours =
      typeof nextForcedBusinessHours === 'boolean' ? nextForcedBusinessHours : isPhoenixBusinessHoursNow();
    nextForcedBusinessHours = null;
    activeCallIsBusinessHours = isBusinessHours;
    const selectedGreetingText = isBusinessHours ? OPENING_GREETING : AFTER_HOURS_GREETING;
    const selectedAudio = isBusinessHours ? preloadedGreeting : preloadedAfterHoursGreeting;

    sessionContext = {
      mode: 'inbound',
      source_channel: 'call_in_lead',
      lead_id: '',
      prospect_name: '',
      prospect_phone: callerPhone || '',
      address: '',
      state: 'AZ',
      force_work_hours: isBusinessHours,
    };

    callHistory.push({ speaker: 'sarah', text: selectedGreetingText });
    updateStatusBanner(
      isBusinessHours
        ? '🟢 Call Answered on 1st Ring (Business Hours Mon–Sat 9AM–7PM MST) • (480) 331-9455'
        : '🌙 Call Answered on 1st Ring (After-Hours Closed Greeting) • (480) 331-9455',
      '#10b981'
    );

    // 1. Begin speaking immediately over the open WebRTC stream (decoupled from any CRM/DB network calls)
    if (!silentInternalOnly) {
      window.postMessage({ __iwg_webrtc__: true, type: 'IWG_RESUME_AUDIO' }, '*');
      speakSarahNaturalVoice(
        selectedGreetingText,
        selectedAudio?.audio_base64 || null,
        selectedAudio?.audio_mime || 'audio/wav',
        '',
        null,
        () => {
          // Callback after greeting completes:
          // STRICT ANTI-HANGUP LOCK: Never hang up after greeting!
          // Sarah stays attentively on the line to converse and schedule business-hours appointments.
        }
      );
    }

    // 2. Fire CRM logging and watchdog telemetry asynchronously in parallel AFTER line pickup
    setTimeout(() => {
      callSarahBackend('/api/sarah/inbound', {
        from: callerPhone || '',
        caller_name: '',
        internal_only: true,
        skip_inline_tts: true,
        notes: isBusinessHours
          ? 'Picked up immediately on 1st ring (Business Hours Mon-Sat 9AM-7PM MST) on (480) 331-9455'
          : 'Picked up immediately on 1st ring (After Hours) on (480) 331-9455',
      }).catch(() => {});

      callSarahBackend('/api/sarah/gv-heartbeat', {
        runner: RUNNER_MODE,
        instanceId: cloudDaemonCfg?.instanceId || undefined,
        region: cloudDaemonCfg?.region || undefined,
        extensionBuild: EXTENSION_BUILD,
        url: window.location.href,
        title: document.title || '',
        callActive: true,
        totalCallsAnswered,
        lastAnswerClickTs,
        event: 'call_answered_on_first_ring',
        eventDetail: `Answered incoming call ${callerPhone || '(unknown caller)'} [${isBusinessHours ? 'business_hours' : 'after_hours'}]`,
      }).catch(() => {});
    }, 0);
  }

  let pickupFailureLoggedForAttempt = false;
  let greetingTransitionPending = false;

  function logCallStateToNode(payload) {
    try {
      if (typeof window !== 'undefined' && typeof window.__iwgLogCallState === 'function') {
        window.__iwgLogCallState(payload).catch?.(() => {});
      }
    } catch {}
  }

  // Match explicit Incoming Call Answer buttons using multi-selector strategy + deep shadow/iframe traversal
  function findVisibleAnswerButtons(elements) {
    const matched = [];
    const seen = new Set();
    const combinedSelector = SELECTORS.join(', ');

    const addButtonOnce = (rawEl) => {
      const btn = rawEl?.closest?.('button, [role="button"]') || rawEl;
      if (!btn || seen.has(btn) || !isElementVisible(btn)) return;
      if (btn.closest?.('[data-sarah-synthetic-test="true"], gv-call-thread-list-item, gv-thread-list-item, [role="listitem"]')) return;
      const aria = String(btn.getAttribute?.('aria-label') || '').trim();
      if (/decline|reject|ignore|hang\s*up|end\s*call|dismiss/i.test(aria)) return;
      seen.add(btn);
      matched.push(btn);
    };

    try {
      const directMatches = document.querySelectorAll(combinedSelector);
      for (const el of directMatches) {
        addButtonOnce(el);
      }
    } catch {}

    for (const el of elements) {
      if (seen.has(el) || !isElementVisible(el)) continue;
      if (el.closest?.('gv-call-thread-list-item, gv-thread-list-item, [role="listitem"]')) continue;
      let matchesSelector = false;
      try {
        matchesSelector = Boolean(el.matches?.(combinedSelector));
      } catch {}

      const aria = String(el.getAttribute?.('aria-label') || '').trim();
      const title = String(
        el.getAttribute?.('title') ||
          el.getAttribute?.('mattooltip') ||
          el.getAttribute?.('data-tooltip') ||
          ''
      ).trim();
      const testId = String(
        el.getAttribute?.('gv-test-id') ||
          el.getAttribute?.('data-test-id') ||
          el.getAttribute?.('data-call-action') ||
          el.getAttribute?.('data-e2e') ||
          el.id ||
          ''
      ).trim();
      const classes = String(el.className || '').trim();
      const txt = String(el.textContent || '')
        .replace(/\s+/g, ' ')
        .trim();
      const combined = `${aria} ${title} ${testId} ${classes}`;

      // Never click Decline, End Call, Hang Up, Call Back history rows, Keypad, or Outbound dialpad "Call" button
      const isExcluded =
        /decline|reject|ignore|hang\s*up|end\s*call|leave\s*call|dismiss|voicemail|settings|auto-answer|keypad|mute|hold|transfer|screen|call_end|call_received|call_missed|call_made|call\s*back|make\s*a\s*call|dialpad/i.test(
          `${combined} ${txt}`
        ) || (/^call(\s+.+)?$/i.test(aria) && !/answer|accept|pick\s*up/i.test(aria));
      if (isExcluded) continue;

      const isExplicitAnswerBtn =
        matchesSelector ||
        /(answer|accept\s*call|pick\s*up)/i.test(aria) ||
        /(answer|accept\s*call|pick\s*up)/i.test(title) ||
        /^(answer|answer\s*call|accept\s*call|call\s*answer|phone_in_talk\s*answer|callanswer|answercall|accept|pick\s*up)$/i.test(
          txt
        ) ||
        /(answer|accept[-_]?call|incoming[-_]?answer|pickup[-_]?call)/i.test(testId);

      // Also check if this button is inside an explicit Incoming Call alert/banner/sidebar
      const incomingContainer = el.closest?.(
        '.gv-call-sidebar, gv-incoming-call, [class*="incoming-call" i], [class*="incomingCall" i], [id*="incoming-call" i], [gv-test-id*="incoming" i], [aria-label*="Incoming call" i], [role="alertdialog"]'
      );
      const isButtonInIncomingBanner =
        Boolean(incomingContainer) &&
        (el.tagName === 'BUTTON' || el.getAttribute?.('role') === 'button') &&
        /(answer|accept|pickup|pick\s*up)/i.test(`${combined} ${txt}`);

      if (isExplicitAnswerBtn || isButtonInIncomingBanner) {
        addButtonOnce(el);
      }
    }
    return matched;
  }

  function hasVisibleHangupButton(elements) {
    for (const el of elements) {
      if (!isElementVisible(el)) continue;
      if (el.closest?.('gv-call-thread-list-item, gv-thread-list-item, [role="listitem"]')) continue;
      const aria = String(el.getAttribute?.('aria-label') || '').trim();
      const title = String(el.getAttribute?.('title') || el.getAttribute?.('mattooltip') || '').trim();
      const testId = String(el.getAttribute?.('gv-test-id') || el.getAttribute?.('data-test-id') || '').trim();
      const classes = String(el.className || '').trim();
      const txt = String(el.textContent || '').trim();
      if (
        /\b(end\s*call|hang\s*up|leave\s*call|disconnect|call_end|call-end-button)\b/i.test(
          `${aria} ${title} ${testId} ${classes} ${txt}`
        )
      ) {
        return true;
      }
    }
    return false;
  }

  function hasActiveCallTimerInDom() {
    try {
      const containers = document.querySelectorAll(
        'gv-call-sidebar gv-in-call, .gv-call-sidebar, #iwg-simulated-gv-active-call, [aria-label*="Call with" i], [data-test-id="active-call-timer"]'
      );
      for (const c of containers) {
        if (!isElementVisible(c)) continue;
        // Do not mistake dialpad digits or phone numbers for an active MM:SS call timer
        const txt = String(c.innerText || '');
        if (/\b\d{2}:\d{2}\b/.test(txt) && !/\b\d{1,2}:\d{2}\s*[AP]M\b/i.test(txt)) {
          return true;
        }
      }
    } catch {}
    return false;
  }

  function hasActiveCallIndicators(elements) {
    const webrtcConnected = document.documentElement?.getAttribute('data-iwg-webrtc-connected') === 'true';
    return webrtcConnected || hasVisibleHangupButton(elements) || hasActiveCallTimerInDom();
  }

  function detectLiveIncomingCallContainer(elements) {
    if (hasVisibleHangupButton(elements)) return '';
    try {
      const liveContainers = document.querySelectorAll(
        'gv-incoming-call, .gv-call-sidebar, gv-call-sidebar gv-in-call, #iwg-simulated-gv-incoming-toast, [role="alertdialog"]'
      );
      for (const c of liveContainers) {
        if (!isElementVisible(c)) continue;
        if (c.closest?.('[data-sarah-synthetic-test="true"], gv-call-thread-list-item, gv-thread-list-item, [role="listitem"]')) continue;
        const txt = String(c.innerText || '').replace(/\s+/g, ' ').trim();
        if (!txt || /call_missed|call_received|press c to call back/i.test(txt)) continue;
        if (/\b(incoming\s+call|is\s+calling|calling\s+you)\b/i.test(txt)) {
          return txt.slice(0, 180);
        }
      }
    } catch {}
    return '';
  }

  function dismissNonCallPromotionalBanners() {
    try {
      // 1. Auto-click any browser or in-app "Always allow" / mic / notification prompt
      const allButtons = document.querySelectorAll('button, [role="button"]');
      for (const btn of allButtons) {
        const txt = (btn.textContent || '').trim();
        const aria = (btn.getAttribute('aria-label') || '').trim();
        if (/^(always allow|allow microphone|allow|got it|dismiss)$/i.test(txt) || /^always allow/i.test(aria)) {
          btn.click();
        }
      }

      // 2. Dismiss non-call promotional banners
      const promoBanners = document.querySelectorAll('gv-tel-registration-banner, gv-app-banner');
      for (const b of promoBanners) {
        if (!isElementVisible(b)) continue;
        const btns = b.querySelectorAll('button, [role="button"]');
        for (const btn of btns) {
          const label = `${btn.getAttribute?.('aria-label') || ''} ${btn.textContent || ''}`.trim();
          if (/\b(close|dismiss)\b/i.test(label)) {
            btn.click();
          }
        }
      }
    } catch {}
  }

  function scanGoogleVoiceDom(_forceDeep = false) {
    if (!autoAnswerEnabled) return;
    if (RUNNER_MODE === 'chrome-extension' && standbyForCloud) return;
    const now = Date.now();

    // Always scan deep across shadow roots & iframes (<1ms) so Angular custom elements are never missed
    const elements = queryAllDeep(document);

    // If a call is ALREADY confirmed active, monitor for call end
    if (callActive) {
      if (IS_TOP_FRAME && now - lastCallStartTs > 4500 && !hasActiveCallIndicators(elements) && !isSpeaking) {
        callActive = false;
        pendingAnswerAttempt = false;
        pickupFailureLoggedForAttempt = false;
        lastCallEndedTs = now;
        window.postMessage({ __iwg_webrtc__: true, type: 'IWG_SARAH_STOP_WAV' }, '*');
        if (recognition && recRunning) {
          try {
            recognition.stop();
            recRunning = false;
          } catch {}
        }
        logCallStateToNode({
          status: 'CALL_ENDED',
          caller: sessionContext?.prospect_phone || '',
          totalCallsAnswered,
          url: window.location.href,
          details: 'Active call ended cleanly; ready for next incoming call.',
        });
        callSarahBackend('/api/sarah/gv-heartbeat', {
          runner: RUNNER_MODE,
          instanceId: cloudDaemonCfg?.instanceId || undefined,
          region: cloudDaemonCfg?.region || undefined,
          extensionBuild: EXTENSION_BUILD,
          url: window.location.href,
          title: document.title || '',
          callActive: false,
          totalCallsAnswered,
          event: 'call_ended_ready_for_next',
        }).catch(() => {});
        updateStatusBanner('🟢 Sarah Natural Voice (Vindemiatrix) Auto-Answer ON • (480) 331-9455', '#10b981');
      }
      return;
    }

    dismissNonCallPromotionalBanners();

    // Auto-accept Google Voice's first-run "Receive calls on the web -> Allow" banner if it ever appears
    try {
      const allowBtns = document.querySelectorAll('button, [role="button"]');
      for (const b of allowBtns) {
        if (!isElementVisible(b)) continue;
        const t = String(b.textContent || '').trim();
        if (/^allow$/i.test(t)) {
          const bannerCtx = String(b.parentElement?.parentElement?.innerText || '');
          if (/receive calls on the web|turn on web calling/i.test(bannerCtx)) {
            clickElement(b, false);
          }
        }
      }
    } catch {}

    const answerBtns = findVisibleAnswerButtons(elements);
    const liveIncomingText = detectLiveIncomingCallContainer(elements);

    // If 700ms Bulletproof Pickup Loop answered directly before content.js set pendingAnswerAttempt, greet immediately!
    if (!pendingAnswerAttempt && !greetingTransitionPending && IS_TOP_FRAME && now - lastCallEndedTs > 1200 && hasActiveCallIndicators(elements)) {
      greetingTransitionPending = true;
      const detectedCaller = extractActiveCallerPhone();
      logCallStateToNode({
        status: 'CALL_ACTIVE',
        caller: detectedCaller,
        activeCallVerified: true,
        activeVerificationMs: 0,
        url: window.location.href,
        details: 'Active call verified directly after 700ms Bulletproof Pickup Loop.',
      });
      setTimeout(() => {
        greetingTransitionPending = false;
        if (!callActive) {
          onIncomingCallAnswered(detectedCaller);
        }
      }, 120);
      return;
    }

    // STRICT 2,000ms ACTIVE-CALL VERIFICATION:
    // NEVER treat answerBtns.length === 0 alone as answered! Require an active call timer (00:01),
    // End Call / Hang Up button, or live WebRTC connection!
    if (pendingAnswerAttempt && !greetingTransitionPending && IS_TOP_FRAME) {
      if (hasActiveCallIndicators(elements)) {
        const pickupElapsedMs = now - pendingAnswerStartedTs;
        pendingAnswerAttempt = false;
        pickupFailureLoggedForAttempt = false;
        greetingTransitionPending = true;
        const callerToGreet = pendingCallerPhone;
        logCallStateToNode({
          status: 'CALL_ACTIVE',
          caller: callerToGreet,
          activeCallVerified: true,
          activeVerificationMs: pickupElapsedMs,
          url: window.location.href,
          details: `Verified active call transition in ${pickupElapsedMs}ms (timer / End call / WebRTC live).`,
        });
        // Brief 120ms RTP audio settle on live WebRTC connect so the caller hears every word from syllable 1
        setTimeout(() => {
          greetingTransitionPending = false;
          if (!callActive) {
            onIncomingCallAnswered(callerToGreet);
          }
        }, 120);
        return;
      }

      // If 2,000ms elapsed without transitioning to an active call, log CALL_PICKUP_FAILED & capture /tmp/missed-call-debug.png!
      if (now - pendingAnswerStartedTs >= 2000 && !pickupFailureLoggedForAttempt) {
        pickupFailureLoggedForAttempt = true;
        if (typeof window !== 'undefined' && typeof window.__iwgCaptureMissedCallDebug === 'function') {
          try {
            window
              .__iwgCaptureMissedCallDebug({
                caller: pendingCallerPhone,
                url: window.location.href,
                elapsedMs: now - pendingAnswerStartedTs,
                answerButtonsVisible: answerBtns.length,
                liveIncomingText,
                details:
                  'Failed to verify active call timer (00:01) or End Call button within 2,000ms of INCOMING_CALL_DETECTED.',
              })
              .catch?.(() => {});
          } catch {}
        } else {
          logCallStateToNode({
            status: 'CALL_PICKUP_FAILED',
            caller: pendingCallerPhone,
            elapsedMs: now - pendingAnswerStartedTs,
            details: 'Failed to verify active call within 2,000ms.',
          });
        }
      }

      // Reset attempt state if ringing completely stopped after 12s without ever connecting
      if (now - pendingAnswerStartedTs > 12000 && answerBtns.length === 0 && !liveIncomingText) {
        pendingAnswerAttempt = false;
        pickupFailureLoggedForAttempt = false;
      }
    }

    // Trigger immediate 3-vector pickup on 1st ring (and retry every 450ms while Answer button remains visible)
    if ((answerBtns.length > 0 || liveIncomingText) && now - lastAnswerClickTs > 420 && now - lastCallEndedTs > 900) {
      const detectedCaller = extractActiveCallerPhone();
      if (!pendingAnswerAttempt) {
        pendingAnswerAttempt = true;
        pickupFailureLoggedForAttempt = false;
        pendingAnswerStartedTs = now;
        pendingCallerPhone = detectedCaller;
        window.postMessage({ __iwg_webrtc__: true, type: 'IWG_RESUME_AUDIO' }, '*');
        logCallStateToNode({
          status: 'INCOMING_CALL_DETECTED',
          caller: detectedCaller,
          url: window.location.href,
          answerButtonCount: answerBtns.length,
          liveIncomingText,
          pickupMethods: ['dom_click', 'puppeteer_mouse_click', 'puppeteer_keyboard_enter'],
          details: 'Incoming call detected in Google Voice DOM; firing 3-vector Ring-1 pickup.',
        });
      }
      if (answerBtns.length > 0) {
        lastAnswerClickTs = now;
        for (const targetBtn of answerBtns) {
          clickElement(targetBtn, true);
        }
      }
      if (!IS_TOP_FRAME && answerBtns.length > 0) {
        try {
          window.top?.postMessage(
            { __iwg_webrtc__: true, type: 'IWG_SUBFRAME_CALL_ANSWERED', callerPhone: detectedCaller },
            '*'
          );
        } catch {}
        return;
      }
      setTimeout(() => scanGoogleVoiceDom(true), 80);
    }
  }

  function triggerSimulatedIncomingCallInDom(callerPhone = '(602) 456-9681', opts = {}) {
    const existing = document.getElementById('iwg-simulated-gv-incoming-toast');
    if (existing) existing.remove();
    const existingActive = document.getElementById('iwg-simulated-gv-active-call');
    if (existingActive) existingActive.remove();

    window.postMessage({ __iwg_webrtc__: true, type: 'IWG_SARAH_STOP_WAV' }, '*');
    callActive = false;
    pendingAnswerAttempt = false;
    pickupFailureLoggedForAttempt = false;
    isSpeaking = false;
    turnInFlight = false;
    lastCallStartTs = 0;
    lastCallEndedTs = 0;
    lastAnswerClickTs = 0;
    lastHangupClickTs = 0;
    if (typeof opts?.forceBusinessHours === 'boolean') {
      nextForcedBusinessHours = opts.forceBusinessHours;
    } else {
      nextForcedBusinessHours = null;
    }

    const toast = document.createElement('div');
    toast.id = 'iwg-simulated-gv-incoming-toast';
    toast.setAttribute('class', 'gv-incoming-call-panel');
    toast.setAttribute('aria-label', `Incoming call from ${callerPhone}`);
    toast.style.cssText =
      'position:fixed;top:16px;right:16px;z-index:2147483646;background:#0f172a;border:2px solid #22c55e;border-radius:12px;padding:12px 16px;color:#fff;font-family:system-ui,sans-serif;box-shadow:0 12px 30px rgba(0,0,0,0.5);';

    const header = document.createElement('div');
    header.style.cssText = 'font-size:12px;font-weight:700;color:#4ade80;margin-bottom:6px;';
    header.textContent = `Incoming call • ${callerPhone}`;

    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;gap:8px;';

    const ansBtn = document.createElement('button');
    ansBtn.id = 'iwg-sim-answer-btn';
    ansBtn.setAttribute('aria-label', 'Answer call');
    ansBtn.setAttribute('gv-test-id', 'in-call-pickup-call');
    ansBtn.setAttribute('data-test-id', 'incoming-answer-button');
    ansBtn.style.cssText =
      'background:#16a34a;color:#fff;border:none;border-radius:8px;padding:6px 14px;font-weight:700;cursor:pointer;';
    ansBtn.textContent = 'Answer';

    const decBtn = document.createElement('button');
    decBtn.id = 'iwg-sim-decline-btn';
    decBtn.setAttribute('aria-label', 'Decline call');
    decBtn.style.cssText =
      'background:#dc2626;color:#fff;border:none;border-radius:8px;padding:6px 14px;font-weight:700;cursor:pointer;';
    decBtn.textContent = 'Decline';

    btnRow.appendChild(ansBtn);
    btnRow.appendChild(decBtn);
    toast.appendChild(header);
    toast.appendChild(btnRow);

    let answeredAt = 0;
    let hungUpAt = 0;
    let timerInterval = null;
    ansBtn.addEventListener('click', () => {
      if (answeredAt) return;
      answeredAt = Date.now();
      toast.remove();

      // Mount active call panel with realistic 00:01 timer + End Call button so 2,000ms active verification & hangup run end-to-end
      const activePanel = document.createElement('div');
      activePanel.id = 'iwg-simulated-gv-active-call';
      activePanel.setAttribute('aria-label', `Call with ${callerPhone}`);
      activePanel.style.cssText =
        'position:fixed;top:16px;right:16px;z-index:2147483646;background:#0f172a;border:2px solid #38bdf8;border-radius:12px;padding:12px 16px;color:#fff;font-family:system-ui,sans-serif;display:flex;align-items:center;gap:10px;';
      const timerEl = document.createElement('span');
      timerEl.setAttribute('data-test-id', 'active-call-timer');
      timerEl.style.cssText = 'font-family:monospace;font-size:13px;font-weight:700;color:#38bdf8;';
      timerEl.textContent = '00:01';
      let sec = 1;
      timerInterval = setInterval(() => {
        sec += 1;
        timerEl.textContent = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
      }, 1000);

      const endBtn = document.createElement('button');
      endBtn.id = 'iwg-sim-hangup-btn';
      endBtn.setAttribute('aria-label', 'End call');
      endBtn.setAttribute('gv-test-id', 'in-call-end-button');
      endBtn.style.cssText =
        'background:#dc2626;color:#fff;border:none;border-radius:8px;padding:6px 14px;font-weight:700;cursor:pointer;';
      endBtn.textContent = 'End call';
      endBtn.addEventListener('click', () => {
        hungUpAt = Date.now();
        if (timerInterval) clearInterval(timerInterval);
        activePanel.remove();
      });
      activePanel.appendChild(timerEl);
      activePanel.appendChild(endBtn);
      document.body.appendChild(activePanel);
    });

    const injectedAt = Date.now();
    document.body.appendChild(toast);
    // Let MutationObserver + non-throttled loop detect & answer on Ring 1 naturally!
    return {
      ok: true,
      callerPhone,
      injectedAt,
      getStatus: () => ({
        answered: answeredAt > 0,
        ringToAnswerMs: answeredAt > 0 ? answeredAt - injectedAt : null,
        hungUp: hungUpAt > 0 || lastHangupClickTs >= injectedAt,
        callActive,
        isSpeaking,
        activeCallIsBusinessHours,
        lastSarahSpokenText,
        callHistoryLength: callHistory.length,
        callHistory: callHistory.slice(),
        totalCallsAnswered,
      }),
    };
  }

  function collectButtonTelemetry() {
    const elements = document.querySelectorAll('button, [role="button"]');
    const buttons = [];
    for (const el of elements) {
      if (!isElementVisible(el)) continue;
      if (el.tagName !== 'BUTTON' && el.getAttribute?.('role') !== 'button') continue;
      const aria = String(el.getAttribute?.('aria-label') || '').trim();
      const title = String(el.getAttribute?.('title') || el.getAttribute?.('mattooltip') || '').trim();
      const testId = String(el.getAttribute?.('gv-test-id') || el.id || '').trim();
      const text = String(el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!aria && !title && !testId && !text) continue;
      buttons.push({
        tag: el.tagName,
        aria,
        title,
        testId,
        text,
        classes: String(el.className || '').slice(0, 80),
        visible: true,
        rect: '',
      });
      if (buttons.length >= 25) break;
    }
    return buttons;
  }

  async function sendWatchdogHeartbeat() {
    try {
      const incomingEl = document.querySelector(
        '[gv-test-id*="incoming" i], [aria-label*="Incoming call" i], [role="alertdialog"], gv-call-sidebar [class*="incoming" i]'
      );
      const rawBanner = incomingEl ? String(incomingEl.innerText || '').trim().slice(0, 200) : '';
      const cleanBanner = /^(call_missed|call_made|call_received)$/i.test(rawBanner) ? '' : rawBanner;
      const res = await callSarahBackend('/api/sarah/gv-heartbeat', {
        runner: RUNNER_MODE,
        instanceId: cloudDaemonCfg?.instanceId || undefined,
        region: cloudDaemonCfg?.region || undefined,
        extensionBuild: EXTENSION_BUILD,
        url: window.location.href,
        title: document.title || '',
        visibilityState: document.visibilityState || 'visible',
        receivingCallsText:
          window.__IWG_WEBRTC_BRIDGE_INSTALLED__ ||
          document.documentElement?.getAttribute('data-iwg-webrtc-bridge') === 'ready'
            ? 'Zero-Echo Pure Digital WebRTC Isolation ACTIVE'
            : 'HTML5 Audio Fallback',
        incomingBannerText: cleanBanner,
        callActive,
        isSpeaking,
        hasPreloadedGreeting: Boolean(preloadedGreeting?.audio_base64),
        audioCtxState: sarahAudioCtx?.state || 'ready',
        lastAnswerClickTs,
        totalCallsAnswered,
        visibleButtons: collectButtonTelemetry(),
      });

      if (RUNNER_MODE === 'chrome-extension') {
        const nextStandby = Boolean(res?.standbyForCloud);
        if (nextStandby !== standbyForCloud) {
          standbyForCloud = nextStandby;
          if (standbyForCloud) {
            updateStatusBanner('☁️ 24/7 Cloud Daemon Answering (480) 331-9455 • Laptop Standby', '#38bdf8');
          } else {
            updateStatusBanner('🟢 Sarah Natural Voice (Vindemiatrix) Auto-Answer ON • (480) 331-9455', '#10b981');
          }
        }
        if (res?.needsCookieSync && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
          chrome.runtime.sendMessage({ type: 'IWG_SYNC_COOKIES_NOW' }, () => {
            void chrome.runtime.lastError;
          });
        }
      }

      if (res?.reloadExtension && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage({ type: 'IWG_RELOAD_EXTENSION' }, () => {
          void chrome.runtime.lastError;
        });
      }
      if (res?.reloadTab) {
        window.location.reload();
      }
      if (res?.simulateIncomingCall) {
        const prevStandby = standbyForCloud;
        standbyForCloud = false;
        triggerSimulatedIncomingCallInDom(res.callerPhone || '(602) 456-9681');
        setTimeout(() => {
          standbyForCloud = prevStandby;
        }, 2000);
      }
    } catch {}
  }

  window.__IWG_GV_SCAN_NOW__ = scanGoogleVoiceDom;
  window.__IWG_GV_SIMULATE_CALL__ = triggerSimulatedIncomingCallInDom;
  window.__IWG_GV_PROCESS_CALLER_TURN__ = processCallerTurn;
  window.__IWG_GV_HANGUP_NOW__ = hangupActiveGoogleVoiceCall;
  window.__IWG_FORCE_SARAH_TAKEOVER__ = () => {
    if (!callActive && !greetingTransitionPending) {
      onIncomingCallAnswered(extractActiveCallerPhone());
      return true;
    }
    return Boolean(callActive || isSpeaking);
  };
  window.__IWG_GV_GET_STATE__ = () => {
    const webrtcDiag = window.__IWG_WEBRTC_GET_DIAGNOSTICS__?.() || null;
    const sarahVoiceStreamActive = Boolean(
      isSpeaking ||
        turnInFlight ||
        greetingTransitionPending ||
        webrtcDiag?.sarahSpeakingNow ||
        (callActive && webrtcDiag?.virtualTrackReadyState === 'live')
    );
    const voiceSessionState =
      isSpeaking || greetingTransitionPending || webrtcDiag?.sarahSpeakingNow
        ? 'ACTIVE_SPEAKING'
        : callActive
        ? 'ACTIVE_LISTENING'
        : 'IDLE';
    return {
      build: EXTENSION_BUILD,
      callActive,
      pendingAnswerAttempt,
      greetingTransitionPending,
      isSpeaking,
      sarahVoiceStreamActive,
      voiceSessionState,
      activeCallIsBusinessHours,
      lastAnswerClickTs,
      lastHangupClickTs,
      lastCallStartTs,
      totalCallsAnswered,
      lastSarahSpokenText,
      callHistoryLength: callHistory.length,
      hasPreloadedGreeting: Boolean(preloadedGreeting?.audio_base64),
      hasPreloadedAfterHoursGreeting: Boolean(preloadedAfterHoursGreeting?.audio_base64),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    };
  };

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.type === 'IWG_GV_PING') {
        sendResponse({ alive: true, build: EXTENSION_BUILD, callActive });
        return false;
      }
      return false;
    });
  }

  // Attach MutationObserver immediately at document_start + Shadow DOM roots (coalesced <12ms micro-tick)
  let mutationScanScheduled = false;
  const observer = new MutationObserver(() => {
    if (mutationScanScheduled) return;
    mutationScanScheduled = true;
    setTimeout(() => {
      mutationScanScheduled = false;
      scanGoogleVoiceDom(false);
    }, 12);
  });
  rootMutationObserver = observer;
  const attachRootObserver = () => {
    const targetNode = document.documentElement || document.body || document;
    if (targetNode) {
      try {
        observer.observe(targetNode, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['aria-label', 'class', 'style', 'hidden', 'disabled', 'data-call-action'],
        });
      } catch {}
    }
  };
  attachRootObserver();
  if (document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        attachRootObserver();
        if (IS_TOP_FRAME) {
          updateStatusBanner('🟢 Sarah Natural Voice (Vindemiatrix) Auto-Answer ON • (480) 331-9455', '#10b981');
        }
        scanGoogleVoiceDom(true);
      },
      { once: true }
    );
  } else if (IS_TOP_FRAME) {
    updateStatusBanner('🟢 Sarah Natural Voice (Vindemiatrix) Auto-Answer ON • (480) 331-9455', '#10b981');
  }

  // Non-throttled 500ms Web Worker loop (immune to Chromium tab/renderer timer throttling) + 250ms main-thread backup loop
  let unthrottledWorker = null;
  try {
    const workerBlob = new Blob(['setInterval(function(){ postMessage(1); }, 500);'], {
      type: 'application/javascript',
    });
    const workerUrl = URL.createObjectURL(workerBlob);
    unthrottledWorker = new Worker(workerUrl);
    unthrottledWorker.onmessage = () => scanGoogleVoiceDom(false);
  } catch {}

  const intervalId = setInterval(() => scanGoogleVoiceDom(false), 250);
  const heartbeatIntervalId = IS_TOP_FRAME ? setInterval(sendWatchdogHeartbeat, 4000) : null;
  if (IS_TOP_FRAME) {
    setTimeout(sendWatchdogHeartbeat, 400);
  }

  window.__IWG_GV_RECEPTIONIST_CLEANUP__ = () => {
    clearInterval(intervalId);
    clearInterval(heartbeatIntervalId);
    if (unthrottledWorker) {
      try {
        unthrottledWorker.terminate();
      } catch {}
      unthrottledWorker = null;
    }
    try {
      observer.disconnect();
    } catch {}
    if (activeAudio) {
      try {
        activeAudio.pause();
        activeAudio.src = '';
      } catch {}
      activeAudio = null;
    }
    if (recognition && recRunning) {
      try {
        recognition.stop();
      } catch {}
      recRunning = false;
    }
  };
})();
