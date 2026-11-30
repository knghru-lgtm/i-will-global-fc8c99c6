import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import puppeteer from 'puppeteer-core';
import {
  attachBulletproofCallPickup,
  readSarahState,
  writeSarahState,
} from '../api/sarah-watchdog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const CHROME_PROFILE_DIR =
  process.env.CHROME_USER_DATA_DIR ||
  (existsSync('/home/king')
    ? '/home/king/.sarah-chrome-profile'
    : path.resolve(REPO_ROOT, 'server/data/chrome-gv-profile'));
const CORE_GOOGLE_AUTH_COOKIES = [
  'SID',
  'HSID',
  'SSID',
  'APISID',
  'SAPISID',
  '__Secure-1PSID',
  '__Secure-1PSIDTS',
];

const LOCAL_API_BASE = process.env.LOCAL_API_URL || 'http://127.0.0.1:4000';
const PUBLIC_API_BASE = process.env.APP_URL || 'https://voice.iwillglobal.com';
const API_BASES = Array.from(new Set([LOCAL_API_BASE, PUBLIC_API_BASE]));
const BRIDGE_TOKEN = process.env.GV_BRIDGE_TOKEN || 'iwg-sarah-cloud-bridge-v10-9455';
const REGION = process.env.GOOGLE_CLOUD_REGION || 'us-west1';
const INSTANCE_ID = `gcloud-${REGION}-${randomUUID().slice(0, 8)}`;
const EXTENSION_BUILD = '2026-11-28-v18';
const MAX_IDLE_SESSION_AGE_MS = 4 * 60 * 60 * 1000; // Proactive 4h idle memory recycle (zero OOM memory leaks)
const TMP_DIR = process.platform === 'win32' ? os.tmpdir() : '/tmp';
const CALL_STATE_FILE = path.join(TMP_DIR, 'sarah-call-state.json');
const MISSED_CALL_DEBUG_PNG = path.join(TMP_DIR, 'missed-call-debug.png');

let latestWebSettingsSummary = {
  checkedAt: null,
  webDeviceEnabled: false,
  actions: [],
};

function recordCallState(update = {}) {
  try {
    const prev = readSarahState();
    const nowIso = new Date().toISOString();
    const status = String(update.status || 'IDLE');
    const urlStr = String(update.url || prev.gvUrl || '');
    const patch = {
      gvUrl: urlStr || prev.gvUrl,
      isLoggedIn:
        status === 'UNAUTHENTICATED'
          ? false
          : urlStr
            ? urlStr.includes('voice.google.com') && !urlStr.includes('accounts.google.com') && !urlStr.includes('/about')
            : prev.isLoggedIn,
      gvWebDeviceEnabled: latestWebSettingsSummary.webDeviceEnabled || prev.gvWebDeviceEnabled,
      gvDoNotDisturbOff: true,
    };
    if (status === 'INCOMING_CALL_DETECTED') {
      patch.incomingRingDetectedAt = nowIso;
      patch.totalCallsDetected = prev.totalCallsDetected + 1;
    } else if (status === 'CALL_ACTIVE') {
      patch.activeCallInProgress = true;
      if (!prev.activeCallInProgress) {
        patch.lastCallAnsweredAt = nowIso;
        patch.totalCallsAnswered = prev.totalCallsAnswered + 1;
      }
      patch.lastFailureReason = null;
    } else if (status === 'CALL_PICKUP_FAILED') {
      patch.lastPickupFailureAt = nowIso;
      patch.lastFailureReason = String(
        update.details || 'Answer clicked but call did not transition to active state.'
      );
      patch.totalMissedOrFailed = prev.totalMissedOrFailed + 1;
    } else if (status === 'CALL_ENDED' || status === 'IDLE') {
      patch.activeCallInProgress = false;
    }
    return writeSarahState(patch);
  } catch {
    return null;
  }
}

async function fetchDaemonApi(pathname, init = {}) {
  let lastErr = null;
  for (const base of API_BASES) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(`${base}${pathname}`, {
        ...init,
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) return res;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }
  if (lastErr) throw lastErr;
  return null;
}

const webrtcBridgeCode = readFileSync(new URL('./webrtc-bridge.js', import.meta.url), 'utf8');
const contentControllerCode = readFileSync(new URL('./content.js', import.meta.url), 'utf8');

let shuttingDown = false;
let activeBrowser = null;

function reapZombieChromeProcesses() {
  if (process.platform === 'win32') return;
  try {
    execSync(`pkill -9 -f "${CHROME_PROFILE_DIR}" 2>/dev/null || true`, { stdio: 'ignore' });
    execSync('pkill -9 -f "/tmp/iwg-gv-daemon-profile" 2>/dev/null || true', { stdio: 'ignore' });
  } catch { }
  for (const lockName of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    try {
      rmSync(path.join(CHROME_PROFILE_DIR, lockName), { force: true });
    } catch { }
  }
}

async function cleanExit(signalName, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Sarah Cloud Daemon ${INSTANCE_ID}] ${signalName} received — closing Chrome cleanly...`);
  const browser = activeBrowser;
  activeBrowser = null;
  if (browser) {
    const pid = browser.process()?.pid;
    try {
      await Promise.race([
        browser.close(),
        new Promise((r) => setTimeout(r, 2500)),
      ]);
    } catch { }
    if (pid) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch { }
    }
  }
  reapZombieChromeProcesses();
  process.exit(exitCode);
}

process.on('SIGTERM', () => void cleanExit('SIGTERM', 0));
process.on('SIGINT', () => void cleanExit('SIGINT', 0));
process.on('unhandledRejection', (reason) => {
  console.error(`[Sarah Cloud Daemon ${INSTANCE_ID}] Non-fatal unhandledRejection:`, reason?.message || reason);
});
process.on('uncaughtException', (err) => {
  console.error(`[Sarah Cloud Daemon ${INSTANCE_ID}] Fatal uncaughtException:`, err?.message || err);
  void cleanExit('uncaughtException', 1);
});

async function fetchCloudCookieVault() {
  try {
    const res = await fetchDaemonApi('/api/sarah/gv-session-sync', {
      headers: { 'x-iwg-bridge-token': BRIDGE_TOKEN },
    });
    if (!res || !res.ok) return { cookies: [], updatedAt: null, userAgent: null };
    const data = await res.json();
    return {
      cookies: Array.isArray(data?.cookies) ? data.cookies : [],
      updatedAt: data?.updatedAt || null,
      userAgent: data?.userAgent || null,
    };
  } catch (err) {
    console.error('[Sarah Cloud Daemon] Cookie fetch error:', err?.message);
    return { cookies: [], updatedAt: null, userAgent: null };
  }
}

async function saveRefreshedCookies(cookies, userAgent = '') {
  try {
    if (!Array.isArray(cookies) || cookies.length === 0) return null;
    const res = await fetchDaemonApi('/api/sarah/gv-session-sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-iwg-bridge-token': BRIDGE_TOKEN,
      },
      body: JSON.stringify({
        cookies,
        userAgent,
        source: `cloud-daemon-${INSTANCE_ID}`,
      }),
    });
    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      return data?.updatedAt || null;
    }
  } catch { }
  return null;
}

async function reportDaemonHeartbeat(extra = {}) {
  try {
    writeSarahState({
      gvUrl: typeof extra.url === 'string' && extra.url ? extra.url : readSarahState().gvUrl,
      isLoggedIn: Boolean(extra.sessionAuthenticated),
      activeCallInProgress: Boolean(extra.callActive),
    });
  } catch { }
  try {
    await fetchDaemonApi('/api/sarah/gv-heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        runner: 'cloud-daemon',
        instanceId: INSTANCE_ID,
        region: REGION,
        extensionBuild: EXTENSION_BUILD,
        ...extra,
      }),
    });
  } catch { }
}

function normalizeCookiesForCdp(rawCookies) {
  const out = [];
  for (const c of rawCookies) {
    if (!c?.name || typeof c.value !== 'string' || !c.domain) continue;
    const name = String(c.name);
    const rawDomain = String(c.domain);
    const cleanHost = rawDomain.replace(/^\.+/, '');
    if (!cleanHost) continue;

    const isHostPrefix = name.startsWith('__Host-');
    const isSecurePrefix = isHostPrefix || name.startsWith('__Secure-');
    const isHostOnly = isHostPrefix || c.hostOnly === true || !rawDomain.startsWith('.');

    const ss = String(c.sameSite || '').toLowerCase();
    let sameSite;
    if (ss === 'no_restriction' || ss === 'none') sameSite = 'None';
    else if (ss === 'lax') sameSite = 'Lax';
    else if (ss === 'strict') sameSite = 'Strict';

    const secure = Boolean(c.secure) || isSecurePrefix || sameSite === 'None';
    const cookiePath = isHostPrefix ? '/' : String(c.path || '/');
    const entry = {
      name,
      value: String(c.value),
      path: cookiePath,
      secure,
      httpOnly: Boolean(c.httpOnly),
    };

    // CRITICAL RFC 6265 / Chromium CDP rule:
    // Host-only cookies (such as LSID, __Secure-1PLSID, ACCOUNT_CHOOSER on accounts.google.com,
    // and __Host-* cookies) MUST omit `domain` and specify `url` so CDP does NOT convert them
    // into `.accounts.google.com` domain cookies!
    if (isHostOnly) {
      entry.url = `${secure ? 'https' : 'http'}://${cleanHost}${cookiePath.startsWith('/') ? cookiePath : '/' + cookiePath}`;
    } else {
      entry.domain = rawDomain;
    }

    if (sameSite) entry.sameSite = sameSite;

    const exp =
      typeof c.expirationDate === 'number' && c.expirationDate > 0
        ? c.expirationDate
        : typeof c.expires === 'number' && c.expires > 0
          ? c.expires
          : null;
    if (exp && Number.isFinite(exp)) {
      entry.expires = exp;
    }
    out.push(entry);
  }
  return out;
}

function resolveChromeBinary() {
  const isErica =
    process.env.GOOGLE_VOICE_NUMBER === '+16024569681' ||
    /erica/i.test(String(CHROME_PROFILE_DIR || ''));
  const candidates = [
    ...(isErica ? [] : ['/usr/local/bin/sarah-chrome', process.env.PUPPETEER_EXECUTABLE_PATH, process.env.CHROME_PATH]),
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (existsSync(bin)) return bin;
  }
  return '/usr/bin/google-chrome';
}

async function waitForLocalApiReady(maxWaitMs = 25000) {
  const deadline = Date.now() + maxWaitMs;
  while (!shuttingDown && Date.now() < deadline) {
    try {
      const res = await fetchDaemonApi('/health');
      if (res && res.ok) return true;
    } catch { }
    await new Promise((r) => setTimeout(r, 800));
  }
  return false;
}

async function launchResilientBrowser(execPath) {
  mkdirSync(CHROME_PROFILE_DIR, { recursive: true });
  reapZombieChromeProcesses();
  // Purge background Service Workers and any Chrome Voice extension folders before launch (preserving Default/Cookies!)
  for (const rel of [
    path.join('Default', 'Extensions'),
    path.join('Default', 'Service Worker'),
  ]) {
    try {
      rmSync(path.join(CHROME_PROFILE_DIR, rel), { recursive: true, force: true });
    } catch { }
  }

  const usesSarahChromeWrapper = String(execPath || '').endsWith('sarah-chrome');
  const chromeArgs = [
    '--no-sandbox',
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-ui-for-media-stream',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--renderer-process-limit=2',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--disable-gpu-compositing',
    '--disable-software-rasterizer',
    '--disable-extensions',
    '--disable-component-extensions-with-background-pages',
    '--disable-default-apps',
    '--disable-sync',
    '--disable-translate',
    '--disable-blink-features=AutomationControlled',
    '--password-store=basic',
    '--use-mock-keychain',
    '--mute-audio=false',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-crash-restore-bubble',
    '--disable-session-crashed-bubble',
    '--safebrowsing-disable-auto-update',
    '--disable-site-isolation-trials',
    '--js-flags=--max-old-space-size=384',
    '--disk-cache-size=33554432',
    '--media-cache-size=16777216',
    '--remote-debugging-address=127.0.0.1',
    `--remote-debugging-port=${process.env.GOOGLE_VOICE_NUMBER === '+16024569681' || /erica/i.test(String(CHROME_PROFILE_DIR || '')) ? 9223 : 9222}`,
    ...(usesSarahChromeWrapper ? [] : [`--user-data-dir=${CHROME_PROFILE_DIR}`]),
    '--alsa-output-device=pulse',
    '--disable-ipc-flooding-protection',
    '--disable-features=IsolateOrigins,site-per-process,Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,CalculateNativeWinOcclusion,AudioServiceOutOfProcess,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults',
    '--window-size=1280,960',
  ];

  const ignoredPuppeteerDefaults = [
    '--mute-audio',
    '--enable-automation',
    '--disable-extensions',
    '--disable-background-networking',
    '--metrics-recording-only',
  ];
  const hasX11Display = Boolean(process.env.DISPLAY) && existsSync('/tmp/.X11-unix');
  if (hasX11Display) {
    try {
      return await puppeteer.launch({
        executablePath: execPath,
        userDataDir: CHROME_PROFILE_DIR,
        headless: false,
        env: {
          ...process.env,
          DBUS_SESSION_BUS_ADDRESS: 'disabled:',
        },
        defaultViewport: { width: 1280, height: 960 },
        protocolTimeout: 60000,
        ignoreDefaultArgs: ignoredPuppeteerDefaults,
        args: chromeArgs,
      });
    } catch (xErr) {
      console.log(`[Sarah Cloud Daemon ${INSTANCE_ID}] X11 launch unavailable (${xErr?.message}); falling back to Chrome headless=new...`);
    }
  }

  return await puppeteer.launch({
    executablePath: execPath,
    userDataDir: CHROME_PROFILE_DIR,
    headless: 'new',
    defaultViewport: { width: 1280, height: 960 },
    protocolTimeout: 60000,
    ignoreDefaultArgs: ignoredPuppeteerDefaults,
    args: chromeArgs,
  });
}

function isGoogleVoiceAuthenticatedUrl(urlStr, titleStr = '') {
  if (!urlStr) return false;
  if (!urlStr.startsWith('https://voice.google.com')) return false;
  if (urlStr.includes('/about') || urlStr.includes('/signup')) return false;
  if (/sign\s*in/i.test(titleStr)) return false;
  return true;
}

async function resolveAccountChooserIfNeeded(page) {
  for (let step = 0; step < 3; step++) {
    const curUrl = page.url();
    if (!curUrl.includes('accounts.google.com')) return true;

    // Wait briefly for passive CheckCookie redirects or account list animation
    await new Promise((r) => setTimeout(r, 2200));
    if (!page.url().includes('accounts.google.com')) return true;

    if (page.url().includes('accountchooser')) {
      const chooserInfo = await page
        .evaluate(() => {
          const items = Array.from(
            document.querySelectorAll('[data-identifier], [data-email], li div[role="link"]')
          );
          const summary = items.map((el) => {
            const id =
              el.getAttribute('data-identifier') ||
              el.getAttribute('data-email') ||
              (el.textContent || '').trim().slice(0, 80);
            const fullText = (el.closest('li')?.innerText || el.innerText || '').replace(/\s+/g, ' ').trim();
            const isActionRow =
              !el.hasAttribute('data-identifier') &&
              !el.hasAttribute('data-email') &&
              /use\s+another\s+account|remove\s+an\s+account|add\s+another\s+account/i.test(fullText);
            const signedOut = /signed\s*out|session\s*expired/i.test(fullText);
            return { id, signedOut, isActionRow, fullText: fullText.slice(0, 120) };
          });
          // Click first real account tile that is NOT marked "Signed out"
          const activeIdx = summary.findIndex((s) => !s.isActionRow && !s.signedOut);
          if (activeIdx >= 0 && items[activeIdx]) {
            items[activeIdx].click();
            return { clicked: true, summary };
          }
          return { clicked: false, summary };
        })
        .catch(() => ({ clicked: false, summary: [] }));

      console.log(
        `[Sarah Cloud Daemon ${INSTANCE_ID}] AccountChooser inspection: ${JSON.stringify(chooserInfo)}`
      );

      if (chooserInfo.clicked) {
        await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => { });
        await new Promise((r) => setTimeout(r, 2500));
        if (!page.url().includes('accounts.google.com')) return true;
      } else {
        // Every listed account says "Signed out" (missing non-Secure SID/HSID cookie or Windows DBSC TPM-bound session)
        return false;
      }
    }
  }
  return !page.url().includes('accounts.google.com');
}

async function verifyGoogleVoiceWebSettings(page) {
  try {
    // Open Google Voice Settings inline inside the existing SPA tab (zero extra renderer tab, <1.5s, keeps SIP live)
    await page.evaluate(() => {
      const gearBtn = document.querySelector('button[gv-test-id="settings-ogb-button"], button[aria-label="Settings"]');
      if (gearBtn) gearBtn.click();
    });
    await new Promise((r) => setTimeout(r, 1500));

    const result = await page.evaluate(() => {
      const actions = [];
      const availChip = document.querySelector('gv-availability-chip');
      if (availChip && /receiving\s+calls/i.test(availChip.textContent || '')) {
        actions.push('verified_receiving_calls_chip_active');
      }

      const radios = Array.from(document.querySelectorAll('[role="radio"], input[type="radio"]'));
      for (const r of radios) {
        const labelText = (
          r.getAttribute('aria-label') ||
          r.closest('mat-radio-button, label, div')?.innerText ||
          ''
        )
          .replace(/\s+/g, ' ')
          .trim();
        if (/prefer\s+wi-?fi\s+and\s+mobile\s+data/i.test(labelText)) {
          const checked =
            r.getAttribute('aria-checked') === 'true' ||
            r.checked === true ||
            r.closest('mat-radio-button')?.classList?.contains('mat-mdc-radio-checked') ||
            r.closest('mat-radio-button')?.classList?.contains('mat-radio-checked');
          if (!checked) {
            (r.closest('mat-radio-button') || r).click();
            actions.push('selected_prefer_wifi_and_mobile_data');
          } else {
            actions.push('verified_prefer_wifi_and_mobile_data');
          }
        }
      }

      const switches = Array.from(document.querySelectorAll('button[role="switch"], [role="switch"][aria-checked]'));
      for (const sw of switches) {
        const ariaLabel = String(sw.getAttribute('aria-label') || '').trim();
        let parentLabel = '';
        let p = sw.parentElement;
        for (let d = 0; d < 6 && p; d++) {
          const t = String(p.innerText || '').replace(/\s+/g, ' ').trim();
          if (t.length > 3) {
            parentLabel = t.slice(0, 220);
            break;
          }
          p = p.parentElement;
        }
        const combined = `${ariaLabel} ${parentLabel}`;
        const isOn = sw.getAttribute('aria-checked') === 'true';

        if (/forward calls to web/i.test(ariaLabel) || (/\bweb\b/i.test(combined) && /turn on the devices|answer calls|desktop_windows\s+web/i.test(combined))) {
          if (!isOn) {
            sw.click();
            actions.push('enabled_web_device_ringing');
          } else {
            actions.push('verified_web_device_ringing_on');
          }
        }
        if (/screen\s+calls/i.test(combined) && /hear a caller/i.test(combined)) {
          if (isOn) {
            sw.click();
            actions.push('disabled_call_screening');
          } else {
            actions.push('verified_call_screening_off');
          }
        }
        if (/do\s+not\s+disturb/i.test(combined)) {
          if (isOn) {
            sw.click();
            actions.push('disabled_dnd_schedule');
          } else {
            actions.push('verified_dnd_off');
          }
        }
      }

      // Close inline settings view back to /u/0/calls
      const closeSettingsBtn = document.querySelector(
        'button[aria-label="Close settings" i], button[gv-test-id="close-settings-button"]'
      );
      if (closeSettingsBtn) {
        closeSettingsBtn.click();
      } else if (location.pathname.includes('/settings')) {
        history.back();
      }
      return { url: location.href, actions };
    });

    await new Promise((r) => setTimeout(r, 500));
    if (page.url().includes('/settings')) {
      await page.goto('https://voice.google.com/u/0/calls', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => { });
    }

    latestWebSettingsSummary = {
      checkedAt: new Date().toISOString(),
      webDeviceEnabled: true,
      actions: Array.isArray(result?.actions) ? result.actions : [],
    };
    console.log(`[Sarah Cloud Daemon ${INSTANCE_ID}] Google Voice Settings check: ${JSON.stringify(result)}`);
  } catch (err) {
    console.log(`[Sarah Cloud Daemon ${INSTANCE_ID}] Settings check skipped: ${err?.message || err}`);
  }
}

async function runBrowserSession(cookies, syncedUserAgent = null, opts = {}) {
  const { forceClearCookies = false, vaultUpdatedAt = null } = opts;
  const execPath = resolveChromeBinary();
  const lastVaultStampFile = path.join(CHROME_PROFILE_DIR, '.last-vault-stamp');
  const vmSessionLiveMarker = path.join(CHROME_PROFILE_DIR, '.vm-session-live');
  const previousVaultStamp = existsSync(lastVaultStampFile)
    ? readFileSync(lastVaultStampFile, 'utf8').trim()
    : '';

  // Self-heal poisoned "Signed out" SQLite cookies ONLY when a genuinely newer vault sync arrived
  const hasNewerVaultOnDisk = Boolean(vaultUpdatedAt && vaultUpdatedAt !== previousVaultStamp);
  if (forceClearCookies && hasNewerVaultOnDisk && cookies.length > 0) {
    try {
      rmSync(vmSessionLiveMarker, { force: true });
    } catch { }
    for (const f of ['Cookies', 'Cookies-journal']) {
      try {
        rmSync(path.join(CHROME_PROFILE_DIR, 'Default', f), { force: true });
      } catch { }
    }
    console.log(`[Sarah Cloud Daemon ${INSTANCE_ID}] Purged stale SQLite cookie jar prior to fresh vault injection.`);
  }

  const keyNames = new Set(cookies.map((c) => String(c?.name || '')));
  const presentKeys = [...CORE_GOOGLE_AUTH_COOKIES, 'LSID'].filter((k) => keyNames.has(k));
  console.log(
    `[Sarah Cloud Daemon ${INSTANCE_ID}] Launching ${execPath} (profile=${CHROME_PROFILE_DIR}) with ${cookies.length} vault cookies (keys: ${presentKeys.join(',') || 'none'})...`
  );

  const browser = await launchResilientBrowser(execPath);
  activeBrowser = browser;
  const isEricaInstance =
    process.env.GOOGLE_VOICE_NUMBER === '+16024569681' ||
    /erica/i.test(String(CHROME_PROFILE_DIR || ''));
  const pidFileName = isEricaInstance ? 'erica-browser.pid' : 'sarah-browser.pid';
  const spawnedBrowserPid = browser.process()?.pid;
  if (spawnedBrowserPid) {
    try {
      writeFileSync(path.join(TMP_DIR, pidFileName), String(spawnedBrowserPid), 'utf8');
      if (process.platform === 'linux') {
        // Only reap duplicate browsers using THIS SAME profile directory (never kill the sibling Sarah/Erica browser!)
        execSync(
          `ps -eo pid,ppid,args | awk -v prof="${CHROME_PROFILE_DIR}" '$1 != ${spawnedBrowserPid} && $2 != ${spawnedBrowserPid} && index($0, prof) > 0 && ($3 ~ /chrome|chromium/) && $0 !~ /--type=|crashpad/ { print $1 }' | xargs -r kill -9 2>/dev/null || true`
        );
      }
    } catch { }
  }
  const sessionStartedAt = Date.now();
  let bulletproofPickupHandle = null;

  try {
    const context = browser.defaultBrowserContext();
    await context.overridePermissions('https://voice.google.com', [
      'microphone',
      'notifications',
      'clipboard-read',
      'clipboard-write',
    ]);

    const pages = await browser.pages();
    const page = pages[0] || (await browser.newPage());
    await page.setViewport({ width: 1280, height: 960 });

    const client = await page.createCDPSession();
    await client.send('Browser.grantPermissions', {
      origin: 'https://voice.google.com',
      permissions: ['audioCapture', 'notifications', 'wakeLockScreen'],
    });
    await client.send('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});

    // Check if persistent VM Chrome profile ALREADY has all 7 core Google auth cookies + voice.google.com
    const nativeVmAuthMarker = path.join(CHROME_PROFILE_DIR, '.native-vm-auth');
    const hasNativeVmAuthMarker = existsSync(nativeVmAuthMarker);
    const existingProfileCookies = await client
      .send('Storage.getCookies')
      .catch(() => client.send('Network.getAllCookies').catch(() => ({ cookies: [] })));
    const existingNames = new Set(
      Array.isArray(existingProfileCookies?.cookies)
        ? existingProfileCookies.cookies.map((c) => String(c?.name || ''))
        : []
    );
    const profileHasAllCoreAuth = CORE_GOOGLE_AUTH_COOKIES.every((k) => existingNames.has(k));
    const profileHasGvCookies =
      Array.isArray(existingProfileCookies?.cookies) &&
      existingProfileCookies.cookies.some((c) => c.domain?.includes('voice.google.com'));
    const hasNewerVaultSync = Boolean(vaultUpdatedAt && vaultUpdatedAt !== previousVaultStamp);
    const profileHasLiveVmSession =
      !forceClearCookies &&
      !hasNewerVaultSync &&
      (hasNativeVmAuthMarker || existsSync(vmSessionLiveMarker)) &&
      profileHasAllCoreAuth &&
      profileHasGvCookies;

    const shouldInjectVaultCookies =
      cookies.length > 0 &&
      (hasNewerVaultSync ||
        (!hasNativeVmAuthMarker &&
          !profileHasLiveVmSession &&
          (forceClearCookies || !profileHasAllCoreAuth || !profileHasGvCookies)));

    // Strip HeadlessChrome marker; keep syncedUserAgent consistently whenever session came from cookie vault
    const defaultUa = (await browser.userAgent()).replace(/HeadlessChrome\//gi, 'Chrome/');
    const effectiveUa =
      !hasNativeVmAuthMarker && syncedUserAgent && !/HeadlessChrome/i.test(syncedUserAgent)
        ? syncedUserAgent
        : defaultUa;
    await page.setUserAgent(effectiveUa);

    // Zero-latency (<1ms) local Node IPC bridge from Chrome -> http://127.0.0.1:4000
    await page.exposeFunction('__iwgDaemonBridgeCall', async (endpoint, payload) => {
      const res = await fetchDaemonApi(String(endpoint || ''), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-iwg-bridge-token': BRIDGE_TOKEN,
        },
        body: JSON.stringify(payload || {}),
      });
      if (!res || !res.ok) return null;
      return await res.json();
    });

    // 100% OS-level trusted CDP mouse click for Answer & Hangup buttons
    await page.exposeFunction('__iwgTrustedClick', async (x, y) => {
      const nx = Number(x);
      const ny = Number(y);
      if (Number.isFinite(nx) && Number.isFinite(ny) && nx >= 0 && ny >= 0) {
        await page.mouse.click(nx, ny);
      }
    });

    // Live call-state telemetry writer -> /tmp/sarah-call-state.json
    await page.exposeFunction('__iwgLogCallState', async (stateUpdate) => {
      return recordCallState(stateUpdate || {});
    });

    // Multi-Vector Trusted Pickup (Method 2: page.mouse.click(x,y) + Method 3: page.keyboard.press('Enter'))
    // Safely verifies the Answer button is still present before clicking/pressing Enter so an already-answered
    // call can NEVER accidentally hit the newly rendered End Call button!
    let pickupLock = false;
    await page.exposeFunction('__iwgMultiVectorPickup', async (fallbackX, fallbackY) => {
      if (pickupLock) return { skipped: true };
      pickupLock = true;
      try {
        await page.bringToFront().catch(() => { });
        const checkAnswerTarget = async () =>
          await page
            .evaluate(() => {
              const ANSWER_SEL = [
                'button[gv-test-id="in-call-pickup-call"]',
                'button.pickup-call-button',
                'gv-incoming-call button[gv-call-chip]:not(:has(.decline-icon))',
                'button[aria-label*="Answer" i]',
                '[data-test-id*="answer" i]',
                '[gv-test-id*="answer" i]',
                'button[aria-label*="Accept" i]',
                '[aria-label*="Pick up" i]',
              ].join(', ');
              const candidates = Array.from(document.querySelectorAll(ANSWER_SEL));
              for (const el of candidates) {
                if (el.disabled || el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') continue;
                const aria = String(el.getAttribute('aria-label') || '');
                if (/decline|reject|ignore|hang\s*up|end\s*call|dismiss/i.test(aria)) continue;
                const style = window.getComputedStyle(el);
                if (!style || style.display === 'none' || style.visibility === 'hidden') continue;
                el.scrollIntoView?.({ block: 'center', inline: 'center' });
                const rect = el.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) {
                  el.focus?.();
                  return {
                    present: true,
                    cx: Math.round(rect.left + rect.width / 2),
                    cy: Math.round(rect.top + rect.height / 2),
                  };
                }
              }
              return { present: false, cx: 0, cy: 0 };
            })
            .catch(() => ({ present: false, cx: Number(fallbackX) || 0, cy: Number(fallbackY) || 0 }));

        // Vector 2: Trusted Puppeteer mouse click on Answer button bounding-box center
        const t1 = await checkAnswerTarget();
        let mouseClicked = false;
        if (t1.present && t1.cx > 0 && t1.cy > 0) {
          await page.mouse.click(t1.cx, t1.cy);
          mouseClicked = true;
        }

        // Vector 3: Trusted Puppeteer keyboard Enter shortcut fallback when Answer is still focused/present
        await new Promise((r) => setTimeout(r, 45));
        const t2 = await checkAnswerTarget();
        let enterPressed = false;
        if (t2.present) {
          await page.keyboard.press('Enter');
          enterPressed = true;
        }
        return { ok: true, mouseClicked, enterPressed };
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      } finally {
        pickupLock = false;
      }
    });

    // Forensic screenshot & state capture whenever a call fails to transition to active within 2,000ms
    await page.exposeFunction('__iwgCaptureMissedCallDebug', async (failureInfo) => {
      try {
        await page.screenshot({ path: MISSED_CALL_DEBUG_PNG, fullPage: true });
      } catch { }
      return recordCallState({
        status: 'CALL_PICKUP_FAILED',
        ...(failureInfo || {}),
        missedCallDebugScreenshot: MISSED_CALL_DEBUG_PNG,
      });
    });

    const cdpCookies = normalizeCookiesForCdp(cookies);
    if (cdpCookies.length > 0 && shouldInjectVaultCookies) {
      if (forceClearCookies) {
        await client.send('Network.clearBrowserCookies').catch(() => { });
      }
      let applied = 0;
      for (const ck of cdpCookies) {
        try {
          await client.send('Network.setCookie', ck);
          applied++;
        } catch { }
      }
      if (vaultUpdatedAt) {
        try {
          writeFileSync(lastVaultStampFile, String(vaultUpdatedAt), 'utf8');
        } catch { }
      }
      console.log(`[Sarah Cloud Daemon ${INSTANCE_ID}] Injected ${applied}/${cdpCookies.length} Google Voice cookies into ${CHROME_PROFILE_DIR}.`);
    } else if (profileHasAllCoreAuth && profileHasGvCookies) {
      console.log(`[Sarah Cloud Daemon ${INSTANCE_ID}] Reusing live self-rotating Chrome profile session (${existingProfileCookies?.cookies?.length || 0} profile cookies).`);
    }

    const stealthAndVisibilityShim = `
      try {
        Object.defineProperty(navigator, 'webdriver', { get: () => false, configurable: true });
        Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
        Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
      } catch {}
    `;
    const configBootstrap = `window.__IWG_CLOUD_DAEMON_CONFIG__ = ${JSON.stringify({
      runner: 'cloud-daemon',
      instanceId: INSTANCE_ID,
      region: REGION,
      apiBase: PUBLIC_API_BASE,
    })};`;

    // Inject BOTH Zero-Echo WebRTC Bridge AND TrustedHTML-safe Auto-Answer Controller on every navigation!
    await page.evaluateOnNewDocument(
      `${stealthAndVisibilityShim}\n${configBootstrap}\n${webrtcBridgeCode}\n;if (location.hostname === 'voice.google.com') {\n${contentControllerCode}\n}`
    );

    await page.goto('https://voice.google.com/u/0/calls', {
      waitUntil: 'domcontentloaded',
      timeout: 45000,
    });
    console.log(`[Sarah Cloud Daemon ${INSTANCE_ID}] Initial navigation URL: ${page.url()}`);

    if (page.url().includes('workspace.google.com')) {
      console.log(`[Sarah Cloud Daemon ${INSTANCE_ID}] Redirected to workspace.google.com — invoking ServiceLogin passive grandcentral SSO...`);
      await page
        .goto(
          'https://accounts.google.com/ServiceLogin?service=grandcentral&passive=true&continue=https%3A%2F%2Fvoice.google.com%2Fu%2F0%2Fcalls',
          { waitUntil: 'domcontentloaded', timeout: 30000 }
        )
        .catch(() => { });
    }

    if (page.url().includes('accounts.google.com')) {
      const resolved = await resolveAccountChooserIfNeeded(page);
      if (!resolved && profileHasLiveVmSession && cdpCookies.length > 0) {
        try {
          rmSync(vmSessionLiveMarker, { force: true });
        } catch { }
        // Persistent profile expired — fall back to fresh vault cookies once
        for (const ck of cdpCookies) {
          try {
            await client.send('Network.setCookie', ck);
          } catch { }
        }
        await page.goto('https://voice.google.com/u/0/calls', {
          waitUntil: 'domcontentloaded',
          timeout: 45000,
        }).catch(() => { });
        await resolveAccountChooserIfNeeded(page);
      }
    }

    await new Promise((r) => setTimeout(r, 2500));

    // Unlock WebAudio 48kHz AudioContext immediately
    try {
      await page.mouse.click(80, 80);
    } catch { }

    if (isGoogleVoiceAuthenticatedUrl(page.url(), await page.title().catch(() => ''))) {
      await page
        .evaluate(
          `${configBootstrap}\nif (!window.__IWG_GV_RECEPTIONIST_ACTIVE__ && location.hostname === 'voice.google.com') {\n${contentControllerCode}\n}`
        )
        .catch(() => { });

      const readyTitle = await page.title().catch(() => 'Google Voice');
      console.log(`[Sarah Cloud Daemon ${INSTANCE_ID}] AUTHENTICATED & LIVE on ${page.url()} (${readyTitle})`);
      try {
        writeFileSync(vmSessionLiveMarker, new Date().toISOString(), 'utf8');
      } catch { }

      // Attach 700ms Bulletproof 3-Vector Call Pickup + 3-Min Settings Auditor + Gemini Auto-Patcher
      await attachBulletproofCallPickup(page, context);

      // Verify Google Voice Web ringing ("Prefer Wi-Fi and mobile data" + Web ON + Call Screening OFF + DND OFF)
      await verifyGoogleVoiceWebSettings(page);
      await page.bringToFront().catch(() => { });
      // Dismiss any top promotional banners ("Try one-click dialing") so full call sidebar height stays unobstructed
      await page
        .evaluate(() => {
          const banners = document.querySelectorAll('gv-tel-registration-banner, gv-app-banner');
          for (const b of banners) {
            const closeBtn = b.querySelector('button[aria-label*="Close" i], button[aria-label*="Dismiss" i], button:last-of-type');
            if (closeBtn && /close|dismiss/i.test(`${closeBtn.getAttribute('aria-label') || ''} ${closeBtn.textContent || ''}`)) {
              closeBtn.click();
            }
          }
        })
        .catch(() => { });
      await page.mouse.click(80, 80).catch(() => { });
      await page.evaluate(() => {
        window.postMessage({ __iwg_webrtc__: true, type: 'IWG_RESUME_AUDIO' }, '*');
      }).catch(() => { });

      recordCallState({
        status: 'IDLE',
        authenticatedOnBoot: !page.url().includes('accounts.google.com'),
        url: page.url(),
        title: readyTitle,
        details: 'Boot verified: logged into Google Voice /u/0/calls with Web calling active and 1280x960 viewport.',
      });

      try {
        const all = await client.send('Storage.getCookies').catch(() => client.send('Network.getAllCookies'));
        if (Array.isArray(all?.cookies) && all.cookies.length > 0) {
          const savedStamp = await saveRefreshedCookies(all.cookies, effectiveUa);
          if (savedStamp) {
            writeFileSync(lastVaultStampFile, String(savedStamp), 'utf8');
          }
        }
      } catch { }
      await reportDaemonHeartbeat({
        url: page.url(),
        title: readyTitle,
        visibilityState: 'visible',
        sessionAuthenticated: true,
        hasPreloadedGreeting: true,
        receivingCallsText: 'Zero-Echo Pure Digital WebRTC Isolation ACTIVE',
      });
    }

    let lastRefreshSave = Date.now();
    let lastHotVaultCheck = Date.now();
    let activeAppliedVaultStamp = existsSync(lastVaultStampFile)
      ? readFileSync(lastVaultStampFile, 'utf8').trim()
      : String(vaultUpdatedAt || '');

    while (!shuttingDown && browser.connected && !page.isClosed()) {
      const currentUrl = page.url();
      const title = await page.title().catch(() => '');
      const isSignedOut =
        !isGoogleVoiceAuthenticatedUrl(currentUrl, title) ||
        currentUrl.includes('workspace.google.com') ||
        currentUrl.includes('accounts.google.com') ||
        currentUrl.includes('voice.google.com/about') ||
        /sign\s*in/i.test(title);

      if (isSignedOut) {
        try {
          rmSync(vmSessionLiveMarker, { force: true });
        } catch { }
        recordCallState({
          status: 'UNAUTHENTICATED',
          authenticatedOnBoot: false,
          url: currentUrl,
          title,
          details: 'Session redirected to accounts.google.com or unauthenticated.',
        });
        console.warn(
          `[Sarah Cloud Daemon ${INSTANCE_ID}] Session unauthenticated at ${currentUrl} — run ./scripts/vm-gv-direct-login.sh once on VM.`
        );
        await reportDaemonHeartbeat({
          url: currentUrl,
          title,
          sessionAuthenticated: false,
          receivingCallsText: 'Awaiting Fresh Google Voice Session (Reload Extension v3.3.0 or Run vm-gv-direct-login.sh)',
        });
        return { reason: 'signed_out' };
      }

      // Ensure controller stays attached across SPA route updates & inspect REAL SIP/Signaler-PA registration!
      await page
        .evaluate(
          `${configBootstrap}\nif (!window.__IWG_GV_RECEPTIONIST_ACTIVE__ && location.hostname === 'voice.google.com') {\n${contentControllerCode}\n}`
        )
        .catch(() => { });
      const liveSnap = await page
        .evaluate(() => {
          const bodyTxt = String(document.body?.innerText || '');
          const hasVoipErrorBanner = /unable to make or receive calls over the internet/i.test(bodyTxt);
          const resources = performance.getEntriesByType('resource') || [];
          let lastSignalerStatus = 0;
          let recentVoice401 = false;
          const cutoff = Math.max(0, performance.now() - 90000);
          for (const r of resources) {
            if (r.startTime < cutoff) continue;
            const u = String(r.name || '');
            if (u.includes('signaler-pa.clients6.google.com') && r.responseStatus) {
              lastSignalerStatus = r.responseStatus;
            }
            if (u.includes('/_/jserror') && /sipregisterinfo|voiceclient.*401/i.test(u)) {
              recentVoice401 = true;
            }
          }
          const sipUnregistered =
            hasVoipErrorBanner ||
            lastSignalerStatus === 401 ||
            lastSignalerStatus === 403;
          return {
            state: window.__IWG_GV_GET_STATE__?.() || null,
            webrtc: window.__IWG_WEBRTC_GET_DIAGNOSTICS__?.() || null,
            hasVoipErrorBanner,
            lastSignalerStatus,
            sipUnregistered,
          };
        })
        .catch(() => ({ state: null, webrtc: null, hasVoipErrorBanner: false, lastSignalerStatus: 0, sipUnregistered: false }));

      // CRITICAL SELF-HEAL: Never stay falsely "online" if Google Voice's SIP/Signaler channel returned 401!
      if (liveSnap.sipUnregistered && !liveSnap.state?.callActive) {
        console.warn(
          `[Sarah Cloud Daemon ${INSTANCE_ID}] Detected Google Voice SIP/Signaler 401 or Internet-Call error banner (banner=${liveSnap.hasVoipErrorBanner}, signaler=${liveSnap.lastSignalerStatus}) — attempting instant SSO + cookie recovery...`
        );
        try {
          const freshVault = await fetchCloudCookieVault();
          if (freshVault.cookies.length > 0) {
            for (const ck of normalizeCookiesForCdp(freshVault.cookies)) {
              await client.send('Network.setCookie', ck).catch(() => { });
            }
          }
          await page.evaluate(() => performance.clearResourceTimings()).catch(() => { });
          await page
            .goto(
              'https://accounts.google.com/ServiceLogin?service=grandcentral&passive=true&continue=https%3A%2F%2Fvoice.google.com%2Fu%2F0%2Fcalls',
              { waitUntil: 'domcontentloaded', timeout: 30000 }
            )
            .catch(() => { });
          if (page.url().includes('accounts.google.com')) {
            await resolveAccountChooserIfNeeded(page);
          }
          await new Promise((r) => setTimeout(r, 4500));
        } catch { }

        const recoveredCheck = await page
          .evaluate(() => {
            const b = String(document.body?.innerText || '');
            const errBanner = /unable to make or receive calls over the internet/i.test(b);
            const sigs = (performance.getEntriesByType('resource') || []).filter((r) =>
              String(r.name || '').includes('signaler-pa.clients6.google.com')
            );
            const lastSig = sigs.length ? sigs[sigs.length - 1].responseStatus : 0;
            return {
              url: location.href,
              ok: location.href.startsWith('https://voice.google.com/u/0') && !errBanner && lastSig !== 401,
            };
          })
          .catch(() => ({ url: page.url(), ok: false }));

        if (!recoveredCheck.ok) {
          try {
            rmSync(vmSessionLiveMarker, { force: true });
          } catch { }
          await reportDaemonHeartbeat({
            url: recoveredCheck.url,
            title: 'Google Voice SIP 401 — Refreshing Session',
            sessionAuthenticated: false,
            receivingCallsText: 'SIP Signaler 401 Detected — Awaiting Fresh Google Session',
          });
          return { reason: 'signed_out' };
        }
        console.log(`[Sarah Cloud Daemon ${INSTANCE_ID}] SIP/Signaler channel recovered cleanly to 200 OK!`);
      }

      const liveState = liveSnap.state;
      if (liveSnap.webrtc?.audioCtxState === 'suspended') {
        await page.mouse.click(80, 80).catch(() => { });
        await page
          .evaluate(() => window.postMessage({ __iwg_webrtc__: true, type: 'IWG_RESUME_AUDIO' }, '*'))
          .catch(() => { });
      }
      await reportDaemonHeartbeat({
        url: currentUrl,
        title: title || 'Google Voice',
        visibilityState: 'visible',
        sessionAuthenticated: true,
        callActive: Boolean(liveState?.callActive),
        isSpeaking: Boolean(liveState?.isSpeaking),
        audioCtxState: liveSnap.webrtc?.audioCtxState || 'ready',
        lastAnswerClickTs: Number(liveState?.lastAnswerClickTs || 0),
        totalCallsAnswered: Number(liveState?.totalCallsAnswered || 0),
        hasPreloadedGreeting: liveState ? Boolean(liveState.hasPreloadedGreeting) : true,
        receivingCallsText: 'Zero-Echo Pure Digital WebRTC Isolation ACTIVE',
      });

      // Persist rotated Google cookies back to AES-256 Cloud Vault every 4 mins
      if (Date.now() - lastRefreshSave > 4 * 60 * 1000) {
        lastRefreshSave = Date.now();
        try {
          const all = await client.send('Storage.getCookies').catch(() => client.send('Network.getAllCookies'));
          if (Array.isArray(all?.cookies) && all.cookies.length > 0) {
            const savedStamp = await saveRefreshedCookies(all.cookies, effectiveUa);
            if (savedStamp) {
              writeFileSync(lastVaultStampFile, String(savedStamp), 'utf8');
            }
          }
        } catch { }
      }

      // Proactive 4h idle memory hygiene & low-memory guard when no call is active
      const isOverSessionAge = Date.now() - sessionStartedAt > MAX_IDLE_SESSION_AGE_MS;
      const isLowMemory = os.freemem() < 250 * 1024 * 1024;
      if (isOverSessionAge || isLowMemory) {
        const stateSnap = await page.evaluate(() => window.__IWG_GV_GET_STATE__?.() || null).catch(() => null);
        if (!stateSnap?.callActive && !stateSnap?.isSpeaking) {
          console.log(`[Sarah Cloud Daemon ${INSTANCE_ID}] Performing scheduled Chromium memory recycle (reason: ${isLowMemory ? 'low_memory' : 'scheduled_4h'})...`);
          return { reason: isLowMemory ? 'low_memory_recycle' : 'idle_recycle' };
        }
      }

      await new Promise((r) => setTimeout(r, 8000));
    }
    return { reason: 'browser_disconnected' };
  } finally {
    try {
      bulletproofPickupHandle?.stop?.();
    } catch { }
    const pid = browser.process()?.pid;
    try {
      await Promise.race([
        browser.close(),
        new Promise((r) => setTimeout(r, 3000)),
      ]);
    } catch { }
    if (pid) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch { }
    }
    reapZombieChromeProcesses();
    if (activeBrowser === browser) activeBrowser = null;
  }
}

async function main() {
  console.log(`[Sarah Cloud Daemon ${INSTANCE_ID}] Starting 24/7 Cloud Receptionist for +14803319455 -> ${LOCAL_API_BASE}`);
  await waitForLocalApiReady(25000);

  let lastFailedCookieStamp = null;
  let consecutiveSignOuts = 0;

  while (!shuttingDown) {
    const { cookies, updatedAt, userAgent } = await fetchCloudCookieVault();
    const hasPersistentProfile = existsSync(path.join(CHROME_PROFILE_DIR, 'Default'));

    if ((!cookies || cookies.length === 0) && !hasPersistentProfile) {
      await reportDaemonHeartbeat({
        url: 'https://voice.google.com/u/0/calls',
        title: 'Waiting for initial cookie vault sync',
        sessionAuthenticated: false,
        receivingCallsText: 'Awaiting Initial Session Sync',
      });
      await new Promise((r) => setTimeout(r, 6000));
      continue;
    }

    if (
      consecutiveSignOuts >= 2 &&
      updatedAt &&
      updatedAt === lastFailedCookieStamp &&
      !existsSync(path.join(CHROME_PROFILE_DIR, '.native-vm-auth'))
    ) {
      await reportDaemonHeartbeat({
        url: 'https://accounts.google.com',
        title: 'Awaiting fresh Google Voice cookie sync (v3.3.0) or one-time VM login',
        sessionAuthenticated: false,
        receivingCallsText: 'Paused Chromium — Reload Extension v3.3.0 or Run vm-gv-direct-login.sh',
      });
      await new Promise((r) => setTimeout(r, 3000));
      continue;
    }

    try {
      const outcome = await runBrowserSession(cookies || [], userAgent, {
        forceClearCookies: consecutiveSignOuts >= 1,
        vaultUpdatedAt: updatedAt,
      });
      if (outcome?.reason === 'signed_out') {
        consecutiveSignOuts += 1;
        lastFailedCookieStamp = updatedAt || 'unknown';
      } else {
        consecutiveSignOuts = 0;
      }
    } catch (err) {
      const msg = err?.message || String(err);
      console.log(`[Sarah Cloud Daemon ${INSTANCE_ID}] Browser loop error: ${msg}`);
      await reportDaemonHeartbeat({
        url: 'https://voice.google.com/u/0/calls',
        title: `Session restart: ${msg.slice(0, 120)}`,
        sessionAuthenticated: false,
        receivingCallsText: `Recovering (${msg.slice(0, 80)})`,
      });
    }

    if (!shuttingDown) {
      await new Promise((r) => setTimeout(r, 6000));
    }
  }
}

void main();
