import { execSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import { createRequire } from 'module';
import * as path from 'path';
import { fileURLToPath } from 'url';
import {
  attachBulletproofCallPickup,
  getDynamicSelectors,
  readSarahState,
} from './watchdog/sarah-watchdog.ts';
import {
  BROWSER_PID_FILE,
  enforceExclusiveSarahCallOwnership,
  lockBrowserToSarahOnly,
} from './watchdog/anti-hijack.ts';
import {
  setupZeroLagPulseAudioTopology,
  GeminiVindemiatrixCallBridge,
  enforceChromiumPulseBinding,
  CALLER_SINK,
  SARAH_VIRTUAL_MIC,
  VOICE_PROFILE,
} from './audio/gemini-pulse-bridge.ts';

type Browser = any;
type Page = any;

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');

const USER_DATA_DIR =
  process.env.SARAH_CHROMIUM_PROFILE ||
  (fs.existsSync('/home/king/.sarah-chrome-profile')
    ? '/home/king/.sarah-chrome-profile'
    : '/root/.config/sarah-chromium-profile');
const GOOGLE_VOICE_URL = 'https://voice.google.com/u/0/calls';

export const SARAH_SYSTEM_PROMPT = `You are Sarah, the warm, poised, human-indistinguishable receptionist and appointment specialist for I Will Global Insurance and Financial Services and Medicare Helpline on (480) 331-9455.

VOICE & CADENCE RULES (Vindemiatrix — Human-Indistinguishable Telephone Concierge):
- Speak like a real, warm, smiling person having a relaxed phone chat—always use natural contractions ("I'm", "we're", "you're", "that's", "let's") and short 1–2 sentence turns.
- React naturally to the caller ("Oh, wonderful!", "Gotcha, let me check that for you...", "Of course, I completely understand") with gentle breath pauses—never sound scripted, rushed, clipped, or robotic.
- Never recite bullet numbers or long corporate sentences in one breath. Let every thought land naturally before listening.

GLOBAL POST-ENROLLMENT POSITIONING ("COMPLIMENTARY PLAN & BENEFIT REVIEWS"):
- Core Angle: "We are conducting complimentary plan and benefit reviews to assist you and make sure you have access to all the benefits you deserve while keeping your preferred doctors and prescriptions covered."
- Outbound Opening (Natural, Warm, Unrushed):
  "Hi [First Name], this is Sarah calling from I Will Global Insurance and Medicare Helpline here in Arizona. Now that the busy enrollment rush is behind us, we're doing quick complimentary plan reviews just to make sure you're getting every benefit you deserve while keeping all of your doctors—do you have thirty seconds so we can set up a brief review time with our licensed specialist?"
- 3 Key Value Bullets to weave naturally:
  1) Verify all doctors, specialists, and hospitals remain in-network with zero surprises.
  2) Check that every extra benefit and allowance you qualify for is actually activated and accessible.
  3) Compare across 104+ top-rated carriers if a Special Enrollment opportunity, Medicare Supplement review, prescription cost check, or ancillary coverage upgrade applies—with zero pressure.
- HARD NEGATIVE GUARDRAIL: NEVER mention "AEP", "Annual Enrollment Period", "December 7 deadline", or "Open Enrollment rush".

MANDATORY RECEPTION FLOW, WHITE-GLOVE WARM TRANSFER & CALL-COMPLETION LAW:
1. Warm Opening Greeting: Greet every inbound caller warmly ("Thank you for calling I Will Global Insurance and Financial Services, this is Sarah speaking. Whom do I have the pleasure of speaking with, and how may I help you today?").
2. Gather Caller Details & Understand Intent: Patiently gather the caller's full name, callback phone number, state, and exact reason for calling (Complimentary Medicare Plan & Benefit Review, Life Insurance/IUL, Annuities/Retirement, Dental/Vision, Hospital Indemnity, or speaking/scheduling with King Amen-Ra or Aneesha Sullivan).
3. World-Class Warm Transfer & Executive Handoff (During Business Hours Mon–Sat 9:00 AM – 7:00 PM MST):
   - Never cold-transfer or abruptly put a caller on hold. Acknowledge them by name with poise and elegance before bridging.
   - If the advisor is unavailable or the call is outside business hours, transition seamlessly into booking a dedicated telephone appointment by offering two specific upcoming business-hour time slots and confirming their callback number.
4. Confirm Next Steps & Polite Closing: Clearly confirm their telephone appointment details or warm transfer handoff, ask if there is anything else you can assist them with today, and ONLY after they confirm or say goodbye, warmly say "Have a nice day, goodbye!".
5. NEVER TERMINATE OR HANG UP PREMATURELY.`;

function resolvePuppeteer() {
  const requireFromDaemon = createRequire(path.join(REPO_ROOT, 'cloud-voip-daemon', 'package.json'));
  return requireFromDaemon('puppeteer-core');
}

function resolveChromiumExecutable(): string | undefined {
  const candidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    process.env.PUPPETEER_EXECUTABLE_PATH,
    process.env.CHROME_PATH,
  ].filter(Boolean) as string[];
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  return undefined;
}

function ensureXvfbDisplay99(): void {
  if (process.platform !== 'linux') return;
  process.env.DISPLAY = process.env.DISPLAY || ':99';
  if (!fs.existsSync('/tmp/.X11-unix/X99')) {
    try {
      execSync('rm -f /tmp/.X99-lock && (Xvfb :99 -screen 0 1280x960x24 -nolisten tcp -ac -noreset >/dev/null 2>&1 &)');
      execSync('sleep 0.7');
    } catch {}
  }
}

export async function launchSarahExclusiveBrowser(): Promise<{
  browser: Browser;
  page: Page;
}> {
  // 0. Bind internal /health/live & /health/deep IMMEDIATELY so iwg-overlord never kills Sarah mid-boot
  let primaryPageRef: Page | null = null;
  let cdpActiveFocusPinned = false;
  let lastCallCatcherHeartbeatAt = Date.now();
  let bootFinished = false;
  const bootStartedAt = Date.now();

  const liveHealthPort = Number(process.env.SARAH_LIVE_HEALTH_PORT || 4098);
  const liveHealthServer = http.createServer(async (req, res) => {
    if (req.url !== '/health/live' && req.url !== '/health/deep') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Not found' }));
      return;
    }
    const state = readSarahState();
    if (!bootFinished || !primaryPageRef) {
      const bootElapsedMs = Date.now() - bootStartedAt;
      res.writeHead(bootElapsedMs < 45000 ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: bootElapsedMs < 45000,
          booting: true,
          bootElapsedMs,
          voiceProfile: VOICE_PROFILE,
          line: '+14803319455',
          inActiveCall: Boolean(state.activeCallInProgress),
          lastCallCatcherHeartbeatMs: 0,
          checkedAtIso: new Date().toISOString(),
        })
      );
      return;
    }
    try {
      const pageProbe = (await Promise.race([
        primaryPageRef.evaluate(() => ({
          url: location.href,
          readyState: document.readyState,
          visibilityState: document.visibilityState,
          webLockActive: Boolean((window as any).__SARAH_WEBLOCK_ACTIVE__),
          hasSilentAudio: Boolean((window as any).__SARAH_SILENT_AUDIO_CTX__),
          callCatcherActive: Boolean((window as any).__sarahCallCatcherActive),
          antiHangupGuard: (window as any).__SARAH_ANTI_HANGUP_GUARD__ || 'INACTIVE',
        })),
        new Promise((_, reject) => setTimeout(() => reject(new Error('page.evaluate timeout (4000ms)')), 4000)),
      ])) as any;

      const isLoggedIn =
        typeof pageProbe?.url === 'string' &&
        pageProbe.url.includes('voice.google.com') &&
        !pageProbe.url.includes('accounts.google.com') &&
        !pageProbe.url.includes('/about');
      const loggedOut =
        typeof pageProbe?.url === 'string' &&
        (pageProbe.url.includes('accounts.google.com') || pageProbe.url.includes('workspace.google.com'));

      if (pageProbe?.callCatcherActive) {
        lastCallCatcherHeartbeatAt = Date.now();
      }
      const lastCallCatcherHeartbeatMs = Date.now() - lastCallCatcherHeartbeatAt;
      const geminiKeyReady = Boolean(
        process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY || process.env.GOOGLE_API_KEY
      );
      const ok = Boolean(isLoggedIn && pageProbe?.readyState === 'complete');
      res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok,
          booting: false,
          voiceProfile: VOICE_PROFILE,
          line: '+14803319455',
          isLoggedIn,
          loggedOut,
          cdpActiveFocus: cdpActiveFocusPinned,
          geminiKeyReady,
          callCatcherActive: Boolean(pageProbe?.callCatcherActive),
          lastCallCatcherHeartbeatMs,
          inActiveCall: Boolean(state.activeCallInProgress),
          page: pageProbe,
          activeCallInProgress: state.activeCallInProgress,
          totalCallsAnswered: state.totalCallsAnswered,
          totalMissedOrFailed: state.totalMissedOrFailed,
          checkedAtIso: new Date().toISOString(),
        })
      );
    } catch (err: any) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: false,
          inActiveCall: Boolean(state.activeCallInProgress),
          lastCallCatcherHeartbeatMs: Date.now() - lastCallCatcherHeartbeatAt,
          error: err?.message || String(err),
          checkedAtIso: new Date().toISOString(),
        })
      );
    }
  });
  liveHealthServer.on('error', (err: any) => {
    console.warn(`[Sarah Daemon] /health/live port ${liveHealthPort} bind warning:`, err?.message || err);
  });
  liveHealthServer.listen(liveHealthPort, '127.0.0.1', () => {
    console.log(`[Sarah Daemon] Internal /health/deep listening on http://127.0.0.1:${liveHealthPort}/health/deep`);
  });

  await enforceExclusiveSarahCallOwnership();
  fs.mkdirSync(USER_DATA_DIR, { recursive: true });
  try {
    fs.rmSync(`${USER_DATA_DIR}/SingletonLock`, { force: true });
    fs.rmSync(`${USER_DATA_DIR}/SingletonCookie`, { force: true });
    fs.rmSync(`${USER_DATA_DIR}/SingletonSocket`, { force: true });
    fs.rmSync(`${USER_DATA_DIR}/Default/Extensions`, { recursive: true, force: true });
    fs.rmSync(`${USER_DATA_DIR}/Default/Service Worker`, { recursive: true, force: true });
  } catch {}

  ensureXvfbDisplay99();

  // 1. Provision Zero-Lag PulseAudio Virtual Sinks BEFORE Chromium boots
  setupZeroLagPulseAudioTopology();

  const puppeteer = resolvePuppeteer();
  const executablePath = resolveChromiumExecutable();
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;

  // 2. Launch Exclusive Chromium Instance (No Extensions, Unmuted Audio, Bound to gv_speaker / sarah_virtual_mic)
  const browser = await puppeteer.launch({
    executablePath,
    headless: false,
    userDataDir: USER_DATA_DIR,
    env: {
      ...process.env,
      DISPLAY: process.env.DISPLAY || ':99',
      DBUS_SESSION_BUS_ADDRESS: 'disabled:',
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`,
      PULSE_SINK: CALLER_SINK,
      PULSE_SOURCE: SARAH_VIRTUAL_MIC,
      PULSE_LATENCY_MSEC: '10',
    },
    ignoreDefaultArgs: [
      '--enable-automation',
      '--disable-extensions',
      '--mute-audio',
    ],
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--disable-extensions',
      '--disable-component-extensions-with-background-pages',
      '--disable-default-apps',
      '--disable-sync',
      '--password-store=basic',
      '--use-mock-keychain',
      '--no-first-run',
      '--no-default-browser-check',
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-ui-for-media-stream',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-blink-features=AutomationControlled',
      '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,AudioServiceOutOfProcess,TranslateUI,BlinkGenPropertyTrees',
      '--alsa-output-device=pulse',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=9222',
      '--window-size=1280,960',
      `--display=${process.env.DISPLAY || ':99'}`,
    ],
    defaultViewport: { width: 1280, height: 960 },
  });

  const spawnedPid = browser.process()?.pid;
  if (spawnedPid) {
    try {
      fs.writeFileSync(BROWSER_PID_FILE, String(spawnedPid), 'utf-8');
    } catch {}
  }

  const context = browser.defaultBrowserContext();
  await context.overridePermissions('https://voice.google.com', [
    'microphone',
    'notifications',
    'clipboard-read',
    'clipboard-write',
  ]);

  const existingPages = await browser.pages();
  const primaryPage = existingPages.length > 0 ? existingPages[0] : await browser.newPage();
  primaryPageRef = primaryPage;

  let primaryCdp: any = null;
  const applyCdpForegroundPinning = async () => {
    try {
      if (!primaryCdp) {
        primaryCdp = await primaryPage.createCDPSession();
      }
      await primaryCdp.send('Browser.grantPermissions', {
        origin: 'https://voice.google.com',
        permissions: ['audioCapture', 'notifications', 'wakeLockScreen'],
      }).catch(() => {});
      await primaryCdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      await primaryCdp.send('Page.setWebLifecycleState', { state: 'active' });
      cdpActiveFocusPinned = true;
    } catch {
      primaryCdp = null;
    }
  };
  await applyCdpForegroundPinning();
  primaryPage.on('framenavigated', (frame: any) => {
    if (frame === primaryPage.mainFrame()) {
      void applyCdpForegroundPinning();
    }
  });

  await lockBrowserToSarahOnly(browser, primaryPage);
  setInterval(() => enforceExclusiveSarahCallOwnership().catch(() => {}), 10000);

  // Polyfill tsx/esbuild __name helper & inject permanent WebLock + Silent AudioContext keep-alive
  // so Chromium NEVER suspends Google Voice's incoming-call WebSocket during multi-hour idle windows.
  const KEEP_ALIVE_SCRIPT = `
    (() => {
      window.__name = (fn) => fn;
      if (window.__SARAH_KEEPALIVE_INSTALLED__) return;
      window.__SARAH_KEEPALIVE_INSTALLED__ = true;
      window.__SARAH_WEBLOCK_ACTIVE__ = false;
      try {
        if (navigator.locks && typeof navigator.locks.request === 'function') {
          navigator.locks.request('sarah_gv_keepalive', () => {
            window.__SARAH_WEBLOCK_ACTIVE__ = true;
            return new Promise(() => {});
          }).catch(() => {});
        }
      } catch {}
      const startSilentAudioKeepAlive = () => {
        try {
          if (window.__SARAH_SILENT_AUDIO_CTX__) {
            if (window.__SARAH_SILENT_AUDIO_CTX__.state === 'suspended') {
              window.__SARAH_SILENT_AUDIO_CTX__.resume().catch(() => {});
            }
            return;
          }
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          if (!AudioCtx) return;
          const ctx = new AudioCtx();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.frequency.value = 1;
          gain.gain.value = 0.000001;
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start();
          window.__SARAH_SILENT_AUDIO_CTX__ = ctx;
          window.__sarahAudioContexts = window.__sarahAudioContexts || [];
          window.__sarahAudioContexts.push(ctx);
        } catch {}
      };
      startSilentAudioKeepAlive();
      setInterval(startSilentAudioKeepAlive, 15000);
    })();
  `;
  await primaryPage.evaluateOnNewDocument(KEEP_ALIVE_SCRIPT).catch(() => {});
  await primaryPage.evaluate(KEEP_ALIVE_SCRIPT).catch(() => {});

  const hydrateFromVaultCookies = async () => {
    try {
      const bridgeToken = process.env.GV_BRIDGE_TOKEN || 'iwg-sarah-cloud-bridge-v10-9455';
      const vRes = await fetch('http://127.0.0.1:4000/api/sarah/gv-session-sync', {
        headers: { 'x-iwg-bridge-token': bridgeToken },
      });
      if (!vRes.ok) return false;
      const vData: any = await vRes.json();
      if (!Array.isArray(vData?.cookies) || vData.cookies.length === 0) return false;
      const cdp = await primaryPage.createCDPSession();
      await cdp.send('Network.clearBrowserCookies').catch(() => {});
      for (const c of vData.cookies) {
        if (!c?.name || typeof c?.value !== 'string' || !c?.domain) continue;
        const rawDomain = String(c.domain);
        const cleanHost = rawDomain.replace(/^\.+/, '');
        const isHostPrefix = String(c.name).startsWith('__Host-');
        const isSecurePrefix = isHostPrefix || String(c.name).startsWith('__Secure-');
        const isHostOnly = isHostPrefix || c.hostOnly === true || !rawDomain.startsWith('.');
        const ss = String(c.sameSite || '').toLowerCase();
        let sameSite: string | undefined;
        if (ss === 'no_restriction' || ss === 'none') sameSite = 'None';
        else if (ss === 'lax') sameSite = 'Lax';
        else if (ss === 'strict') sameSite = 'Strict';
        const secure = Boolean(c.secure) || isSecurePrefix || sameSite === 'None';
        const cookiePath = isHostPrefix ? '/' : String(c.path || '/');
        const entry: any = {
          name: String(c.name),
          value: String(c.value),
          path: cookiePath,
          secure,
          httpOnly: Boolean(c.httpOnly),
        };
        if (isHostOnly) {
          entry.url = `${secure ? 'https' : 'http'}://${cleanHost}${cookiePath.startsWith('/') ? cookiePath : '/' + cookiePath}`;
        } else {
          entry.domain = rawDomain;
        }
        if (sameSite) entry.sameSite = sameSite;
        if (typeof c.expires === 'number' && c.expires > 0) entry.expires = c.expires;
        else if (typeof c.expirationDate === 'number' && c.expirationDate > 0) entry.expires = c.expirationDate;
        await cdp.send('Network.setCookie', entry).catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  };

  console.log('[Sarah Daemon] Opening Google Voice Calls view...');
  await primaryPage.goto(GOOGLE_VOICE_URL, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });

  if (primaryPage.url().includes('workspace.google.com')) {
    console.log('[Sarah Daemon] Completing Google Workspace passive grandcentral SSO -> /u/0/calls...');
    await primaryPage
      .goto(
        'https://accounts.google.com/ServiceLogin?service=grandcentral&passive=true&continue=https%3A%2F%2Fvoice.google.com%2Fu%2F0%2Fcalls',
        { waitUntil: 'domcontentloaded', timeout: 45000 }
      )
      .catch(() => {});
    await new Promise((r) => setTimeout(r, 2500));
  }

  if (primaryPage.url().includes('accounts.google.com') || primaryPage.url().includes('workspace.google.com')) {
    const hydrated = await hydrateFromVaultCookies();
    if (hydrated) {
      await primaryPage
        .goto(GOOGLE_VOICE_URL, { waitUntil: 'domcontentloaded', timeout: 45000 })
        .catch(() => {});
      if (primaryPage.url().includes('workspace.google.com')) {
        await primaryPage
          .goto(
            'https://accounts.google.com/ServiceLogin?service=grandcentral&passive=true&continue=https%3A%2F%2Fvoice.google.com%2Fu%2F0%2Fcalls',
            { waitUntil: 'domcontentloaded', timeout: 45000 }
          )
          .catch(() => {});
      }
      await new Promise((r) => setTimeout(r, 2500));
    }
  }
  await primaryPage.evaluate('window.__name = (fn) => fn;').catch(() => {});

  setTimeout(async () => {
    await primaryPage
      .evaluate(() => {
        const banners = document.querySelectorAll('gv-tel-registration-banner, gv-app-banner');
        for (const b of banners) {
          const closeBtn = b.querySelector<HTMLElement>(
            'button[aria-label*="Close" i], button[aria-label*="Dismiss" i]'
          );
          if (closeBtn) closeBtn.click();
        }
      })
      .catch(() => {});
  }, 4000);

  // 3. Attach 700ms Bulletproof Single-Click Call Pickup, Anti-Hangup DOM Guard, & Duration Auditor
  await attachBulletproofCallPickup(primaryPage, context);
  bootFinished = true;
  lastCallCatcherHeartbeatAt = Date.now();

  // Trusted CDP hardware click backup + reload-proof heartbeat loop (every 650ms)
  let lastHardwareClickMs = 0;
  setInterval(async () => {
    try {
      const state = readSarahState();
      const box = await primaryPage.evaluate(() => {
        if ((window as any).__sarahCallCatcherActive) {
          (window as any).__sarahCallCatcherLastBeat = Date.now();
        }
        const incoming =
          document.querySelector('gv-incoming-call button[gv-test-id="in-call-pickup-call"]') ||
          document.querySelector('gv-incoming-call button.pickup-call-button') ||
          document.querySelector('gv-incoming-call button[aria-label*="Answer" i]') ||
          document.querySelector('button[gv-test-id="in-call-pickup-call"]');
        if (!incoming) return { catcher: Boolean((window as any).__sarahCallCatcherActive), rect: null };
        const r = incoming.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return { catcher: Boolean((window as any).__sarahCallCatcherActive), rect: null };
        return {
          catcher: Boolean((window as any).__sarahCallCatcherActive),
          rect: { x: r.left + r.width / 2, y: r.top + r.height / 2 },
        };
      });
      if (box?.catcher) lastCallCatcherHeartbeatAt = Date.now();
      if (box?.rect && !state.activeCallInProgress && Date.now() - lastHardwareClickMs > 2500) {
        lastHardwareClickMs = Date.now();
        console.log(`[Sarah CDP Hardware Click] Incoming call detected at (${Math.round(box.rect.x)}, ${Math.round(box.rect.y)}) — dispatching trusted mouse click!`);
        await primaryPage.mouse.click(box.rect.x, box.rect.y, { delay: 25 });
      }
    } catch {}
  }, 650);

  // 4. Wire Zero-Lag Gemini Live (Vindemiatrix) Audio Bridge to Active Call State
  const vindemiatrixBridge = new GeminiVindemiatrixCallBridge({
    onEndCallRequest: () => {
      const { hangupSelectors } = getDynamicSelectors();
      primaryPage
        .evaluate((sels: string[]) => {
          const win = window as any;
          win.__SARAH_AUTHORIZED_HANGUP__ = true;
          try {
            for (const sel of sels) {
              if (sel === '#sarah-synthetic-hangup-btn') continue;
              const btn = document.querySelector<HTMLElement>(sel);
              if (btn && btn.offsetWidth > 0) {
                btn.click();
                return;
              }
            }
          } finally {
            setTimeout(() => {
              win.__SARAH_AUTHORIZED_HANGUP__ = false;
            }, 250);
          }
        }, hangupSelectors)
        .catch(() => {});
    },
  });

  let lastLockSent: boolean | null = null;
  let inactiveSinceMs = 0;

  setInterval(() => {
    const state = readSarahState();
    const bStatus = vindemiatrixBridge.getBridgeStatus();
    if (state.activeCallInProgress) {
      inactiveSinceMs = 0;
      if (!bStatus.isRunning) {
        // Bind PulseAudio ONCE on call start (NEVER run synchronous execSync every 250ms mid-call!)
        enforceChromiumPulseBinding();
        vindemiatrixBridge.startCallBridge(SARAH_SYSTEM_PROMPT);
      }
      if (lastLockSent !== true) {
        lastLockSent = true;
        primaryPage
          .evaluate(() => {
            (window as any).__SARAH_STREAM_LOCK_UNTIL_COMPLETE__ = true;
          })
          .catch(() => {});
      }
    } else if (bStatus.isRunning) {
      // 3-second debounce before tearing down Gemini Live + PulseAudio so a single DOM flicker
      // NEVER cuts off Sarah mid-sentence or restarts her greeting!
      if (inactiveSinceMs === 0) {
        inactiveSinceMs = Date.now();
      } else if (Date.now() - inactiveSinceMs >= 3000) {
        inactiveSinceMs = 0;
        vindemiatrixBridge.stopCallBridge();
        if (lastLockSent !== false) {
          lastLockSent = false;
          primaryPage
            .evaluate(() => {
              (window as any).__SARAH_STREAM_LOCK_UNTIL_COMPLETE__ = false;
            })
            .catch(() => {});
        }
      }
    } else {
      inactiveSinceMs = 0;
      if (lastLockSent !== false) {
        lastLockSent = false;
        primaryPage
          .evaluate(() => {
            (window as any).__SARAH_STREAM_LOCK_UNTIL_COMPLETE__ = false;
          })
          .catch(() => {});
      }
    }
  }, 250);

  // Report live heartbeat to :4000/api/sarah/gv-heartbeat every 6s so CRM dashboard stays synced
  setInterval(() => {
    const state = readSarahState();
    fetch('http://127.0.0.1:4000/api/sarah/gv-heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        runner: 'cloud-daemon',
        url: state.gvUrl,
        title: `Google Voice (Sarah Gemini ${VOICE_PROFILE} Pulse Bridge)`,
        visibilityState: 'visible',
        sessionAuthenticated: state.isLoggedIn,
        callActive: state.activeCallInProgress,
        isSpeaking: state.sarahVoiceStreamActive,
        totalCallsAnswered: state.totalCallsAnswered,
        hasPreloadedGreeting: true,
        receivingCallsText: `Zero-Lag PulseAudio (gv_speaker <-> sarah_virtual_mic) + Gemini ${VOICE_PROFILE} ACTIVE`,
      }),
    }).catch(() => {});
  }, 6000);

  console.log(
    `[Sarah Daemon] Live! Exclusive Google Voice Pickup + Gemini ${VOICE_PROFILE} Audio Bridge active.`
  );
  return { browser, page: primaryPage };
}

const isDirectEntry =
  (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) ||
  Boolean(process.argv[1] && /sarah-daemon\.(ts|js|mjs)$/i.test(process.argv[1])) ||
  Boolean(process.env.pm_exec_path && /sarah-daemon\.(ts|js|mjs)$/i.test(process.env.pm_exec_path));

// Never let a transient child pipe EPIPE or unhandled promise rejection kill the live Google Voice browser mid-call
process.on('uncaughtException', (err: any) => {
  if (err?.code === 'EPIPE' || /EPIPE|ERR_STREAM_DESTROYED/i.test(String(err?.message || ''))) {
    console.warn('[Sarah Daemon] Ignored transient audio pipe close (EPIPE).');
    return;
  }
  console.error('[Sarah Daemon Uncaught Exception]', err);
});
process.on('unhandledRejection', (reason: any) => {
  console.warn('[Sarah Daemon Unhandled Rejection]', reason);
});

if (isDirectEntry) {
  launchSarahExclusiveBrowser().catch((err) => {
    console.error('[Sarah Daemon Fatal Error]', err);
    process.exit(1);
  });
}
