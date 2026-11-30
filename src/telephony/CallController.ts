import WebSocket from 'ws';
import { EventEmitter } from 'node:events';
import { PulseAudioBridge } from '../audio/PulseAudioBridge.ts';

type CDPSession = any;
type Page = any;
type BrowserContext = any;

export type CallLifecycleState = 'IDLE' | 'RINGING' | 'ACTIVE' | 'DRAINING_CLOSING';

export interface AppointmentBookingRecord {
  callerName: string;
  callerPhone: string;
  slotStartIso: string; // Must fall within Mon-Fri 08:00-17:00 America/Phoenix
  calendarEventId: string;
  crmLeadId?: string;
}

export interface CallControllerOptions {
  agentId: 'sarah' | 'erica';
  phoneNumber: string; // '+14803319455' | '+16024569681'
  requireBusinessHoursBooking: boolean; // true for Sarah
  maxCallDurationMs?: number; // Safety ceiling: 20 minutes
}

export class CallController extends EventEmitter {
  public state: CallLifecycleState = 'IDLE';
  public currentCallerPhone = 'UNKNOWN';
  public callStartedAt = 0;
  public confirmedBooking: AppointmentBookingRecord | null = null;
  public explicitCallerGoodbye = false;

  private readonly page: Page;
  private readonly bridge: PulseAudioBridge;
  private getPrewarmedGeminiWs: () => WebSocket;
  public readonly opts: CallControllerOptions;

  private cdp: CDPSession | null = null;
  private monitorTimer: NodeJS.Timeout | null = null;
  private callerGoneSince = 0;
  private keepAliveTimer: NodeJS.Timeout | null = null;

  constructor(
    page: Page,
    bridge: PulseAudioBridge,
    getPrewarmedGeminiWs: () => WebSocket,
    opts: CallControllerOptions
  ) {
    super();
    this.page = page;
    this.bridge = bridge;
    this.getPrewarmedGeminiWs = getPrewarmedGeminiWs;
    this.opts = opts;
  }

  /**
   * Locks "Always Allow" permissions at CDP + DOM level, injects sub-500ms
   * first-ring MutationObserver pickup, and starts call-state protection.
   */
  public async initialize(): Promise<void> {
    const context: BrowserContext = this.page.browserContext();
    await context.overridePermissions('https://voice.google.com', [
      'microphone',
      'notifications',
      'clipboard-read',
      'clipboard-write',
    ]);

    this.cdp = await this.page.target().createCDPSession();
    await this.cdp.send('Browser.grantPermissions', {
      origin: 'https://voice.google.com',
      permissions: ['audioCapture', 'notifications', 'wakeLockScreen'],
    });
    await this.cdp.send('Page.setWebLifecycleState', { state: 'active' });

    await this.injectAlwaysAllowAndFirstRingObserver();
    this.startCallLifecycleSupervisor();
    this.startAudioThreadKeepAlive();
  }

  /**
   * Watchdog queries this flag before any restart or reload.
   * NEVER allow process/tab recycling while a call is ringing, active, or draining speech!
   */
  public isProtectedFromRestart(): boolean {
    return this.state !== 'IDLE' || this.bridge.isSpeaking();
  }

  /**
   * Called by the Calendar/CRM booking tool handler the moment an appointment is saved.
   * Validates strict Monday-Friday 8:00 AM - 5:00 PM America/Phoenix MST business hours.
   */
  public registerConfirmedBusinessHoursBooking(record: AppointmentBookingRecord): void {
    if (this.opts.requireBusinessHoursBooking && !CallController.isArizonaBusinessHours(record.slotStartIso)) {
      throw new Error(
        `Slot ${record.slotStartIso} is outside Monday-Friday 8:00 AM - 5:00 PM America/Phoenix business hours. Offer two valid weekday business-hours telephone slots.`
      );
    }
    this.confirmedBooking = record;
    this.emit('appointmentBooked', record);
  }

  /**
   * Validates Monday (1) through Friday (5), 08:00 to 16:59 MST (America/Phoenix, UTC-7 year-round).
   */
  public static isArizonaBusinessHours(isoTimestamp: string): boolean {
    const date = new Date(isoTimestamp);
    if (Number.isNaN(date.getTime())) return false;

    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Phoenix',
      weekday: 'short',
      hour: '2-digit',
      hour12: false,
    });
    const parts = Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]));
    const validDays = new Set(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
    const hour = Number.parseInt(parts.hour ?? '-1', 10);

    return validDays.has(parts.weekday ?? '') && hour >= 8 && hour < 17;
  }

  /**
   * Guarded hangup: blocks premature model hangups!
   * Only ends the call if:
   *  1) Booking requirement is satisfied (or caller explicitly hung up / ended), AND
   *  2) Outbound 48kHz ring buffer has completely finished speaking + 1,500ms grace window.
   */
  public async requestSafeHangup(
    reason: 'BOOKING_COMPLETE_CLOSING' | 'CALLER_ENDED' | 'MAX_DURATION'
  ): Promise<boolean> {
    if (this.state === 'IDLE') return true;

    if (
      reason === 'BOOKING_COMPLETE_CLOSING' &&
      this.opts.requireBusinessHoursBooking &&
      !this.confirmedBooking &&
      !this.explicitCallerGoodbye
    ) {
      // Block premature hangup and nudge Gemini Live to offer two business-hours slots!
      this.nudgeModelToBookAppointment();
      return false;
    }

    this.state = 'DRAINING_CLOSING';

    // Wait until every syllable of closing speech finishes playing through PulseAudio
    const maxDrainWaitMs = 15_000;
    const drainStart = Date.now();
    while (this.bridge.isSpeaking() && Date.now() - drainStart < maxDrainWaitMs) {
      await new Promise((r) => setTimeout(r, 100));
    }
    // Add 1.5s natural human pause after final word so caller never hears an abrupt click
    await new Promise((r) => setTimeout(r, 1500));

    await this.clickEndCallInDom();
    this.resetToIdle(reason);
    return true;
  }

  private nudgeModelToBookAppointment(): void {
    const ws = this.getPrewarmedGeminiWs();
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          clientContent: {
            turns: [
              {
                role: 'user',
                parts: [
                  {
                    text: '[SYSTEM GUARDRAIL: Do NOT end the call yet. Warmly ask for the caller’s name if missing and offer two specific Monday–Friday 8:00 AM–5:00 PM Arizona time telephone appointment slots from Google Calendar before wrapping up.]',
                  },
                ],
              },
            ],
            turnComplete: true,
          },
        })
      );
    }
  }

  private async injectAlwaysAllowAndFirstRingObserver(): Promise<void> {
    await this.page.exposeFunction('__onGvIncomingAnswered', (callerText: string) => {
      if (this.state === 'IDLE' || this.state === 'RINGING') {
        this.state = 'ACTIVE';
        this.callStartedAt = Date.now();
        this.callerGoneSince = 0;
        this.confirmedBooking = null;
        this.explicitCallerGoodbye = false;
        this.currentCallerPhone = callerText || 'UNKNOWN';
        this.bridge.flushRingBuffer();
        this.triggerImmediateOpeningGreeting();
        this.emit('callAnswered', { agentId: this.opts.agentId, caller: this.currentCallerPhone });
      }
    });

    const installObserver = () => {
      if ((window as unknown as { __iwgObserverInstalled?: boolean }).__iwgObserverInstalled) return;
      (window as unknown as { __iwgObserverInstalled?: boolean }).__iwgObserverInstalled = true;

      const scanAndAct = () => {
        // 1. Auto-click any "Always allow" / "Allow" browser or in-app mic/notification prompt
        const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
        for (const btn of buttons) {
          const txt = (btn.textContent || '').trim();
          const aria = (btn.getAttribute('aria-label') || '').trim();
          if (/^(always allow|allow microphone|got it|dismiss)$/i.test(txt) || /^always allow/i.test(aria)) {
            (btn as HTMLElement).click();
          }
        }

        // 2. First-ring sub-100ms Answer trigger (strictly excluding Decline/Reject)
        for (const btn of buttons) {
          const label = `${btn.getAttribute('aria-label') || ''} ${btn.textContent || ''}`.trim();
          const isAnswer =
            /\b(answer|accept)\b/i.test(label) && !/\b(decline|reject|ignore|end|hang\s*up)\b/i.test(label);
          if (isAnswer) {
            const callerNode = document.querySelector(
              '[data-test-id*="caller"], .gv-call-sidebar, [aria-live="assertive"]'
            );
            const callerInfo = callerNode?.textContent?.trim() || 'INBOUND_CALLER';

            for (const evType of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
              btn.dispatchEvent(new MouseEvent(evType, { bubbles: true, cancelable: true, view: window }));
            }
            (btn as HTMLElement).click();
            (window as unknown as { __onGvIncomingAnswered: (c: string) => void }).__onGvIncomingAnswered(callerInfo);
            break;
          }
        }
      };

      const obs = new MutationObserver(() => scanAndAct());
      obs.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-label', 'class', 'disabled', 'hidden'],
      });
      setInterval(scanAndAct, 150);
    };

    await this.page.evaluateOnNewDocument(installObserver);
    await this.page.evaluate(installObserver);
  }

  private triggerImmediateOpeningGreeting(): void {
    const ws = this.getPrewarmedGeminiWs();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    const prompt =
      this.opts.agentId === 'sarah'
        ? '[LIVE INBOUND CALL CONNECTED NOW. Greet the caller immediately in a warm, natural voice as Sarah with I Will Global, ask how you can help them today, and guide the conversation toward scheduling a confirmed Monday–Friday 8:00 AM–5:00 PM Arizona time telephone appointment.]'
        : '[LIVE INBOUND CALL CONNECTED NOW. Greet the caller immediately in a warm, poised voice as Erica, Executive Personal Assistant to King Amen Ra, and ask how you can assist them today.]';

    ws.send(
      JSON.stringify({
        clientContent: {
          turns: [{ role: 'user', parts: [{ text: prompt }] }],
          turnComplete: true,
        },
      })
    );
  }

  /**
   * Requires >2,500ms of continuous call-UI absence before marking a caller hangup
   * so transient Google Voice DOM re-renders NEVER prematurely kill an active call!
   */
  private startCallLifecycleSupervisor(): void {
    const maxDuration = this.opts.maxCallDurationMs ?? 20 * 60 * 1000;

    this.monitorTimer = setInterval(async () => {
      if (this.state !== 'ACTIVE') return;

      if (Date.now() - this.callStartedAt > maxDuration) {
        await this.requestSafeHangup('MAX_DURATION');
        return;
      }

      try {
        const hasActiveCallDom = await this.page.evaluate(() => {
          const hangupBtn = document.querySelector(
            'button[aria-label*="End call" i], button[aria-label*="Hang up" i], [data-test-id*="hangup" i]'
          );
          return Boolean(hangupBtn);
        });

        if (hasActiveCallDom) {
          this.callerGoneSince = 0;
        } else {
          if (this.callerGoneSince === 0) {
            this.callerGoneSince = Date.now();
          } else if (Date.now() - this.callerGoneSince >= 2500) {
            // Verified remote caller hangup after 2.5s debounce
            this.resetToIdle('CALLER_HUNG_UP_REMOTE');
          }
        }
      } catch {
        // Ignore transient navigation/eval hiccups mid-call
      }
    }, 500);
  }

  private startAudioThreadKeepAlive(): void {
    this.keepAliveTimer = setInterval(async () => {
      if (this.state !== 'IDLE') return;
      try {
        await this.page.bringToFront();
        await this.cdp?.send('Page.setWebLifecycleState', { state: 'active' });
      } catch {
        // Handled by Watchdog when IDLE
      }
    }, 25_000);
  }

  private async clickEndCallInDom(): Promise<void> {
    try {
      await this.page.evaluate(() => {
        const endBtn = document.querySelector<HTMLElement>(
          'button[aria-label*="End call" i], button[aria-label*="Hang up" i]'
        );
        endBtn?.click();
      });
    } catch {
      // Already disconnected
    }
  }

  private resetToIdle(reason: string): void {
    const durationSec = this.callStartedAt ? Math.round((Date.now() - this.callStartedAt) / 1000) : 0;
    const hadBooking = Boolean(this.confirmedBooking);
    this.state = 'IDLE';
    this.callerGoneSince = 0;
    this.bridge.flushRingBuffer();

    this.emit('callEnded', {
      agentId: this.opts.agentId,
      caller: this.currentCallerPhone,
      durationSec,
      hadBooking,
      reason,
      underruns: this.bridge.underrunCount,
    });
  }

  public shutdown(): void {
    if (this.monitorTimer) clearInterval(this.monitorTimer);
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
  }
}
