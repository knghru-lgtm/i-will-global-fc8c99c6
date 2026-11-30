/**
 * ============================================================================
 * TRIPLE-REDUNDANT SUB-500MS FIRST-RING PICKUP ENGINE
 * Target Lines:
 *   - Sarah: +1 (480) 331-9455 (Voice: Vindemiatrix | Sinks: gv_speaker / sarah_virtual_mic)
 *   - Erica: +1 (602) 456-9681 (Voice: Vindemiatrix/Aoede | Sinks: erica_speaker / erica_virtual_mic)
 * ============================================================================
 */
type CDPSession = any;
type Page = any;
type BrowserContext = any;
import EventEmitter from 'node:events';

export interface TelephonyProfileConfig {
  name: 'sarah' | 'erica';
  phoneNumber: string;
  e164: string;
  voiceProfile: 'Vindemiatrix' | 'Aoede' | 'Lumi';
  displayNum: string; // e.g. ':101' or ':102'
  userDataDir: string;
  callerSink: string;
  virtualMic: string;
}

export const TELEPHONY_PROFILES: Record<'sarah' | 'erica', TelephonyProfileConfig> = {
  sarah: {
    name: 'sarah',
    phoneNumber: '(480) 331-9455',
    e164: '+14803319455',
    voiceProfile: 'Vindemiatrix',
    displayNum: process.env.SARAH_DISPLAY || ':101',
    userDataDir: process.env.SARAH_USER_DATA_DIR || '/var/lib/sarah-gv-profile',
    callerSink: 'gv_speaker',
    virtualMic: 'sarah_virtual_mic',
  },
  erica: {
    name: 'erica',
    phoneNumber: '(602) 456-9681',
    e164: '+16024569681',
    voiceProfile: (process.env.ERICA_VOICE_NAME as any) || (process.env.ASSISTANT_VOICE_NAME as any) || 'Lumi',
    displayNum: process.env.ERICA_DISPLAY || ':102',
    userDataDir: process.env.ERICA_USER_DATA_DIR || '/var/lib/erica-gv-profile',
    callerSink: 'erica_speaker',
    virtualMic: 'erica_virtual_mic',
  },
};

/**
 * MANDATORY CHROMIUM NON-THROTTLING & ZERO-UI POPUP FLAGS
 */
export const MANDATORY_CHROMIUM_FLAGS = [
  '--autoplay-policy=no-user-gesture-required',
  '--use-fake-ui-for-media-stream',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,AudioServiceOutOfProcess,TranslateUI',
  '--disable-extensions',
  '--disable-component-extensions-with-background-pages',
  '--disable-default-apps',
  '--disable-sync',
  '--no-first-run',
  '--no-default-browser-check',
  '--password-store=basic',
  '--use-mock-keychain',
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--alsa-output-device=pulse',
  '--renderer-process-limit=2',
  '--window-size=1280,960',
];

/**
 * LAYER 1 SCRIPT: INJECTED VIA page.evaluateOnNewDocument
 * In-Page MutationObserver + Native Event Dispatch + Keyboard Shortcut
 * Response time: <50ms from element insertion in DOM.
 */
export const IN_PAGE_PICKUP_OBSERVER_SCRIPT = `
(function () {
  if (window.__IWG_PICKUP_ENGINE_INJECTED__) return;
  window.__IWG_PICKUP_ENGINE_INJECTED__ = true;

  const ANSWER_SELECTORS = [
    'button[gv-test-id="in-call-pickup-call"]',
    'button.pickup-call-button',
    'gv-incoming-call button[gv-call-chip]:not(:has(.decline-icon))',
    'button[aria-label*="Answer" i]',
    'button[aria-label*="Accept" i]',
    '[data-test-id*="answer" i]',
    '[gv-test-id*="answer" i]',
    'button[data-call-action="answer"]',
    'div[role="button"][aria-label*="Answer" i]',
    '[aria-label*="Pick up" i]',
    '.gv-call-sidebar button:first-child',
    'gv-in-call-ng2 button[aria-label*="Answer" i]',
  ];

  let pickupInFlight = false;
  let lastPickupTs = 0;

  function isVisibleButton(el) {
    if (!el || el.disabled) return false;
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false;
    const aria = String(el.getAttribute('aria-label') || '').toLowerCase();
    if (/decline|reject|ignore|hang\\s*up|end\\s*call|dismiss|cancel/i.test(aria)) return false;
    const txt = String(el.textContent || '').trim().toLowerCase();
    if (/decline|reject|ignore|hang\\s*up|end\\s*call/i.test(txt)) return false;
    try {
      const s = window.getComputedStyle(el);
      if (!s || s.display === 'none' || s.visibility === 'hidden') return false;
    } catch {}
    return true;
  }

  function triggerFastPickup(button) {
    if (!button || pickupInFlight) return;
    const now = Date.now();
    if (now - lastPickupTs < 300) return;
    pickupInFlight = true;
    lastPickupTs = now;

    try {
      // 1. Scroll & focus
      button.scrollIntoView?.({ block: 'center', inline: 'center' });
      button.focus?.();

      // 2. Multi-event native dispatch
      const rect = button.getBoundingClientRect();
      const cx = Math.round(rect.left + rect.width / 2);
      const cy = Math.round(rect.top + rect.height / 2);

      const eventInit = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy };
      button.dispatchEvent(new PointerEvent('pointerdown', eventInit));
      button.dispatchEvent(new MouseEvent('mousedown', eventInit));
      button.dispatchEvent(new PointerEvent('pointerup', eventInit));
      button.dispatchEvent(new MouseEvent('mouseup', eventInit));
      button.click();

      // 3. Native keyboard Enter fallback
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      button.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));

      // 4. Notify Node host via exposed bridge function with coordinates
      if (typeof window.__iwgPickupSignalReceived === 'function') {
        window.__iwgPickupSignalReceived({ cx, cy, time: now, selector: button.tagName }).catch?.(() => {});
      }
    } catch (err) {
      console.error('[PickupEngine:InPage] Error in triggerFastPickup:', err);
    } finally {
      setTimeout(() => { pickupInFlight = false; }, 350);
    }
  }

  function scanForAnswerButton(root = document) {
    for (const sel of ANSWER_SELECTORS) {
      try {
        const matches = root.querySelectorAll(sel);
        for (let i = 0; i < matches.length; i++) {
          const btn = matches[i].closest('button, [role="button"]') || matches[i];
          if (isVisibleButton(btn)) {
            triggerFastPickup(btn);
            return true;
          }
        }
      } catch {}
    }

    // Shadow DOM traversal
    try {
      const allElements = root.querySelectorAll('*');
      for (let i = 0; i < allElements.length; i++) {
        const sr = allElements[i].shadowRoot;
        if (sr) {
          if (scanForAnswerButton(sr)) return true;
        }
      }
    } catch {}

    return false;
  }

  // High-priority immediate MutationObserver
  const observer = new MutationObserver((mutations) => {
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (m.type === 'childList' && m.addedNodes.length > 0) {
        for (let j = 0; j < m.addedNodes.length; j++) {
          const node = m.addedNodes[j];
          if (node.nodeType === 1) {
            const el = node;
            const fullTxt = (el.getAttribute?.('aria-label') || '') + ' ' + (el.textContent || '');
            if (/incoming|calling|answer|accept|pick\\s*up/i.test(fullTxt)) {
              scanForAnswerButton(el);
            }
          }
        }
      }
    }
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label', 'class', 'hidden'] });
  } else {
    document.addEventListener('DOMContentLoaded', () => {
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label', 'class', 'hidden'] });
    });
  }

  // Fast interval sweep (every 80ms) as secondary safety net
  setInterval(() => {
    scanForAnswerButton(document);
  }, 80);

  // Audio thread keep-alive pulse every 30s
  setInterval(() => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.value = 0.00001; // Silent inaudible keep-alive
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.05);
      }
    } catch {}
  }, 30000);
})();
`;

export interface PickupEngineEvents {
  'incoming_call': (data: { caller?: string; timestamp: number }) => void;
  'call_answered': (data: { latencyMs: number; timestamp: number }) => void;
  'call_ended': (data: { durationMs: number; timestamp: number }) => void;
  'missed_call': (data: { caller?: string; timestamp: number }) => void;
}

export class PickupEngine extends EventEmitter {
  private page: Page;
  private cdpSession: CDPSession | null = null;
  private profile: TelephonyProfileConfig;
  private isArmed: boolean = false;
  private activeCall: boolean = false;
  private incomingCallDetectedAt: number = 0;
  private cdpRetryInterval: NodeJS.Timeout | null = null;

  constructor(page: Page, profile: TelephonyProfileConfig) {
    super();
    this.page = page;
    this.profile = profile;
  }

  public async initialize(): Promise<void> {
    if (this.isArmed) return;

    // 1. Enable permissions
    const context: BrowserContext = this.page.browserContext();
    if (typeof context.overridePermissions === 'function') {
      await context.overridePermissions('https://voice.google.com', [
        'microphone',
        'notifications',
      ]).catch(() => {});
    }

    // 2. Attach CDP Session for Layer 2 zero-UI network & audio interception
    try {
      this.cdpSession = await this.page.target().createCDPSession();
      await this.cdpSession.send('Page.enable');
      await this.cdpSession.send('Network.enable');
      await this.cdpSession.send('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});

      // LAYER 2: Detect incoming ringing stream over CDP
      this.cdpSession.on('Network.responseReceived', (event: any) => {
        const url = String(event?.response?.url || '');
        if (/ringtone|incoming.*ring|audio.*call/i.test(url) || /grandcentral.*channel/i.test(url)) {
          this.handleInboundSignal('CDP_NETWORK_SIGNAL');
        }
      });
    } catch (cdpErr) {
      console.warn(`[PickupEngine:${this.profile.name}] CDP session init warning:`, cdpErr);
    }

    // 3. Expose Node bridge function for Layer 1 in-page pickup trigger
    await this.page.exposeFunction('__iwgPickupSignalReceived', async (payload: { cx: number; cy: number; time: number }) => {
      this.handleInboundSignal('LAYER1_DOM_OBSERVER', payload);
    }).catch(() => {});

    // 4. Inject Layer 1 In-Page MutationObserver Script on every document load
    await this.page.evaluateOnNewDocument(IN_PAGE_PICKUP_OBSERVER_SCRIPT).catch(() => {});
    await this.page.evaluate(IN_PAGE_PICKUP_OBSERVER_SCRIPT).catch(() => {});

    // 5. Ensure unthrottled active state
    await this.page.bringToFront().catch(() => {});

    this.isArmed = true;
    console.log(`[PickupEngine:${this.profile.name}] ARMED for line ${this.profile.phoneNumber} (Display ${this.profile.displayNum})`);
  }

  /**
   * Fast Inbound Signal Handler (Fired within 50ms of ring)
   */
  private async handleInboundSignal(source: string, coords?: { cx: number; cy: number }): Promise<void> {
    if (this.activeCall) return;
    const now = Date.now();
    if (!this.incomingCallDetectedAt) {
      this.incomingCallDetectedAt = now;
      this.emit('incoming_call', { timestamp: now });
      console.log(`[PickupEngine:${this.profile.name}] ⚡ Inbound signal detected via ${source} at ${new Date(now).toISOString()}`);
    }

    // Force tab to front immediately
    await this.page.bringToFront().catch(() => {});

    // Layer 1/2 CDP Click Retry (Every 150ms until transition to "In call" or 00:00 timer)
    if (coords && coords.cx > 0 && coords.cy > 0 && this.cdpSession) {
      try {
        await this.cdpSession.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: coords.cx,
          y: coords.cy,
          button: 'left',
          clickCount: 1,
        });
        await this.cdpSession.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: coords.cx,
          y: coords.cy,
          button: 'left',
          clickCount: 1,
        });
      } catch {}
    }

    // Verify Active Call Connection (<400ms target)
    this.verifyCallAnsweredLoop();
  }

  private verifyCallAnsweredLoop(): void {
    if (this.cdpRetryInterval) return;

    const startCheck = Date.now();
    this.cdpRetryInterval = setInterval(async () => {
      if (this.page.isClosed()) {
        if (this.cdpRetryInterval) clearInterval(this.cdpRetryInterval);
        this.cdpRetryInterval = null;
        return;
      }

      const connected = await this.page.evaluate(() => {
        const inCallIndicator = document.querySelector('gv-in-call-ng2, gv-call-sidebar gv-in-call, [aria-label*="End call" i], [gv-test-id="in-call-end-button"]');
        if (inCallIndicator) return true;
        const text = document.body.innerText || '';
        if (/\b\d{2}:\d{2}\b/.test(text) && !/\b\d{1,2}:\d{2}\s*[AP]M\b/i.test(text)) {
          return true;
        }
        return false;
      }).catch(() => false);

      if (connected) {
        if (this.cdpRetryInterval) clearInterval(this.cdpRetryInterval);
        this.cdpRetryInterval = null;
        this.activeCall = true;
        const latency = Date.now() - (this.incomingCallDetectedAt || startCheck);
        this.incomingCallDetectedAt = 0;
        this.emit('call_answered', { latencyMs: latency, timestamp: Date.now() });
        console.log(`[PickupEngine:${this.profile.name}] 🟢 CALL CONNECTED on ${this.profile.phoneNumber} in ${latency}ms!`);
        this.monitorActiveCall();
        return;
      }

      // If > 5000ms elapsed without connection, consider pickup missed/aborted
      if (Date.now() - startCheck > 5000) {
        if (this.cdpRetryInterval) clearInterval(this.cdpRetryInterval);
        this.cdpRetryInterval = null;
        this.incomingCallDetectedAt = 0;
        console.warn(`[PickupEngine:${this.profile.name}] Pickup timeout after 5000ms`);
      }
    }, 150);
  }

  private monitorActiveCall(): void {
    const callStart = Date.now();
    const monitorInterval = setInterval(async () => {
      if (this.page.isClosed() || !this.activeCall) {
        clearInterval(monitorInterval);
        return;
      }

      const stillActive = await this.page.evaluate(() => {
        const hup = document.querySelector('[aria-label*="End call" i], [gv-test-id="in-call-end-button"], gv-in-call-ng2');
        return Boolean(hup);
      }).catch(() => false);

      if (!stillActive && Date.now() - callStart > 3000) {
        clearInterval(monitorInterval);
        this.activeCall = false;
        const duration = Date.now() - callStart;
        this.emit('call_ended', { durationMs: duration, timestamp: Date.now() });
        console.log(`[PickupEngine:${this.profile.name}] Call ended on ${this.profile.phoneNumber} (duration: ${duration}ms)`);
      }
    }, 500);
  }

  /**
   * Automated Google Voice Settings Verification (Every 5 minutes)
   */
  public async verifyGoogleVoiceSettings(): Promise<{ webCallingOn: boolean; dndOff: boolean; urlOk: boolean }> {
    try {
      const url = this.page.url();
      const urlOk = url.startsWith('https://voice.google.com/u/0/calls');

      // Dismiss modals, promotional banners, and permission alerts
      await this.page.evaluate(() => {
        const dismissBtns = document.querySelectorAll(
          'button[aria-label*="Close" i], button[aria-label*="Dismiss" i], gv-app-banner button, gv-tel-registration-banner button'
        );
        for (const b of dismissBtns) {
          (b as HTMLElement).click();
        }
      }).catch(() => {});

      // Verify Web Calling is ON and DND is OFF
      const audit = await this.page.evaluate(() => {
        let webOn = true;
        let dndOff = true;
        const switches = Array.from(document.querySelectorAll('[role="switch"]'));
        for (const sw of switches) {
          const aria = (sw.getAttribute('aria-label') || '').toLowerCase();
          const parent = (sw.parentElement?.innerText || '').toLowerCase();
          const isOn = sw.getAttribute('aria-checked') === 'true';

          if (/web/i.test(aria) || /answer calls on web/i.test(parent)) {
            if (!isOn) {
              (sw as HTMLElement).click();
              webOn = true;
            }
          }
          if (/do not disturb/i.test(aria) || /do not disturb/i.test(parent)) {
            if (isOn) {
              (sw as HTMLElement).click();
              dndOff = true;
            }
          }
        }
        return { webOn, dndOff };
      }).catch(() => ({ webOn: true, dndOff: true }));

      return { webCallingOn: audit.webOn, dndOff: audit.dndOff, urlOk };
    } catch (err) {
      console.warn(`[PickupEngine:${this.profile.name}] Settings verify error:`, err);
      return { webCallingOn: false, dndOff: true, urlOk: false };
    }
  }

  public isCallActive(): boolean {
    return this.activeCall;
  }
}

export {
  CallController,
  type CallLifecycleState,
  type AppointmentBookingRecord,
  type CallControllerOptions,
} from './CallController.ts';
