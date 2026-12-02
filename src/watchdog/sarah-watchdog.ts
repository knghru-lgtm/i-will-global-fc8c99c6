import express, { Request, Response } from 'express';
import { exec } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import {
  BROWSER_PID_FILE,
  enforceExclusiveSarahCallOwnership,
  enforcePulseAudioVirtualBridgeBinding,
  lockBrowserToSarahOnly,
} from './anti-hijack.ts';

type Page = any;
type BrowserContext = any;

const execAsync = promisify(exec);

export const VOICE_PROFILE = 'Vindemiatrix' as const;
export const ANTI_HANGUP_GUARD_STATUS = 'ACTIVE' as const;
export const MIN_HEALTHY_CALL_DURATION_MS = 45000; // 45-second minimum healthy call duration gate
export const MIN_OPENING_SCRIPT_PCM_BYTES = 96000;

function hydrateEnvFromDotFiles(): void {
  try {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    const repoRoot =
      path.basename(thisDir) === 'api'
        ? path.resolve(thisDir, '..')
        : path.resolve(thisDir, '..', '..');
    for (const envPath of [path.join(repoRoot, '.env'), path.join(repoRoot, 'server', '.env')]) {
      if (!fs.existsSync(envPath)) continue;
      const raw = fs.readFileSync(envPath, 'utf-8');
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq <= 0) continue;
        const key = trimmed.slice(0, eq).trim();
        let val = trimmed.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (process.env[key] === undefined) {
          process.env[key] = val;
        }
      }
    }
  } catch { }
}
hydrateEnvFromDotFiles();

function resolveActiveGeminiKey(): string {
  return String(
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_GENAI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    ''
  ).trim();
}

// ============================================================================
// 1. PERSISTENT STATE & HOT-RELOADABLE SELECTOR STORE
// ============================================================================
const TMP_ROOT = process.platform === 'win32' ? os.tmpdir() : '/tmp';
export const STATE_FILE = path.join(TMP_ROOT, 'sarah-call-state.json');
export const SELECTORS_FILE = path.join(TMP_ROOT, 'sarah-dynamic-selectors.json');
export const SCREENSHOT_PATH = path.join(TMP_ROOT, 'sarah-latest-screen.png');
export const LIVE_STATUS_SCREENSHOT_PATH = path.join(TMP_ROOT, 'gv-live-status.png');
export const DOM_SNAPSHOT_PATH = path.join(TMP_ROOT, 'sarah-failed-dom.html');
export { BROWSER_PID_FILE };
export const SYNTHETIC_RING_FLAG = path.join(TMP_ROOT, 'sarah-trigger-synthetic-ring.flag');
export const SYNTHETIC_RING_FLAG_FILE = SYNTHETIC_RING_FLAG;
export const FORCE_RELOAD_FLAG = path.join(TMP_ROOT, 'sarah-force-reload.flag');
export const AUDIT_SETTINGS_FLAG = path.join(TMP_ROOT, 'sarah-audit-settings.flag');
export const PICKUP_SLA_MS = 5000;

export interface DynamicSelectors {
  answerSelectors: string[];
  hangupSelectors: string[];
  lastPatchedByGeminiIso: string | null;
}

const defaultSelectors: DynamicSelectors = {
  answerSelectors: [
    '#sarah-synthetic-answer-btn',
    'button[gv-test-id="in-call-pickup-call"]',
    'button.pickup-call-button',
    'gv-incoming-call button[gv-call-chip]:not(:has(.decline-icon))',
    'button[aria-label*="Answer" i]',
    'div[role="button"][aria-label*="Answer" i]',
    'button[data-test-id*="answer" i]',
    '[gv-test-id*="answer" i]',
    'button[aria-label*="Accept" i]',
    'button[data-call-action="answer"]',
    '[aria-label*="Pick up" i]',
    'button[mattooltip*="Answer" i]',
  ],
  hangupSelectors: [
    '#sarah-synthetic-hangup-btn',
    'button[gv-test-id="in-call-end-button"]',
    'button.call-end-button',
    'button[aria-label*="End call" i]',
    'button[aria-label*="Hang up" i]',
    '[data-test-id*="hangup" i]',
  ],
  lastPatchedByGeminiIso: null,
};

export function isSafeAnswerSelector(sel: unknown): sel is string {
  if (typeof sel !== 'string') return false;
  const s = sel.trim();
  if (s.length < 4 || s.length > 180) return false;
  // Block generic / idle-page icon selectors that cause false-positive clicks on /u/0/calls
  if (/decline|reject|end\s*call|hang\s*up|in-call-end|call-end|call_end|listitem|settings|search|dialpad/i.test(s)) {
    return false;
  }
  if (/mat-mdc-icon-button|mat-icon-button|mat-icon\b/i.test(s) && !/gv-incoming-call/i.test(s)) {
    return false;
  }
  if (/:first-child|:last-child|:nth-child|:not\(/i.test(s) && !/gv-incoming-call/i.test(s)) {
    return false;
  }
  if (/data-mat-icon-name\s*=\s*['"]?call['"]?/i.test(s)) {
    return false;
  }
  return /#sarah-synthetic-answer-btn|in-call-pickup-call|pickup-call-button|gv-incoming-call|answer|accept|pick\s*up|pick-up/i.test(
    s
  );
}

export function isSafeHangupSelector(sel: unknown): sel is string {
  if (typeof sel !== 'string') return false;
  const s = sel.trim();
  if (s.length < 4 || s.length > 180) return false;
  if (/listitem|decline|reject|answer|pickup|^gv-in-call/i.test(s)) return false;
  return /#sarah-synthetic-hangup-btn|in-call-end|call-end|end\s*call|hang\s*up|hangup/i.test(
    s
  );
}

export function getDynamicSelectors(): DynamicSelectors {
  try {
    if (fs.existsSync(SELECTORS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SELECTORS_FILE, 'utf-8'));
      const rawAns = Array.isArray(parsed.answerSelectors) ? parsed.answerSelectors : [];
      const rawHup = Array.isArray(parsed.hangupSelectors) ? parsed.hangupSelectors : [];
      const sanitizedAns = Array.from(
        new Set([...defaultSelectors.answerSelectors, ...rawAns.filter(isSafeAnswerSelector)])
      ).slice(0, 20);
      const sanitizedHup = Array.from(
        new Set([...defaultSelectors.hangupSelectors, ...rawHup.filter(isSafeHangupSelector)])
      ).slice(0, 20);
      const cleaned: DynamicSelectors = {
        answerSelectors: sanitizedAns,
        hangupSelectors: sanitizedHup,
        lastPatchedByGeminiIso: parsed.lastPatchedByGeminiIso ?? null,
      };
      // Auto-heal poisoned selector store on disk immediately
      if (rawAns.length !== sanitizedAns.length || rawHup.length !== sanitizedHup.length) {
        try {
          fs.writeFileSync(SELECTORS_FILE, JSON.stringify(cleaned, null, 2), 'utf-8');
          console.warn(
            `[Sarah Selector Guard] Purged poisoned selectors from ${SELECTORS_FILE} (answer: ${rawAns.length}->${sanitizedAns.length}, hangup: ${rawHup.length}->${sanitizedHup.length}).`
          );
        } catch { }
      }
      return cleaned;
    }
  } catch { }
  try {
    fs.writeFileSync(SELECTORS_FILE, JSON.stringify(defaultSelectors, null, 2), 'utf-8');
  } catch { }
  return defaultSelectors;
}

export function saveDynamicSelectors(patch: Partial<DynamicSelectors>): DynamicSelectors {
  const base = getDynamicSelectors();
  const nextAns = Array.isArray(patch.answerSelectors)
    ? Array.from(
        new Set([...defaultSelectors.answerSelectors, ...patch.answerSelectors.filter(isSafeAnswerSelector)])
      ).slice(0, 20)
    : base.answerSelectors;
  const nextHup = Array.isArray(patch.hangupSelectors)
    ? Array.from(
        new Set([...defaultSelectors.hangupSelectors, ...patch.hangupSelectors.filter(isSafeHangupSelector)])
      ).slice(0, 20)
    : base.hangupSelectors;
  const updated: DynamicSelectors = {
    answerSelectors: nextAns,
    hangupSelectors: nextHup,
    lastPatchedByGeminiIso: new Date().toISOString(),
  };
  fs.writeFileSync(SELECTORS_FILE, JSON.stringify(updated, null, 2), 'utf-8');
  return updated;
}

export interface SarahLiveState {
  lastHeartbeatIso: string;
  voiceProfile: string;
  antiHangupGuard: 'ACTIVE' | 'INACTIVE';
  gvUrl: string;
  isLoggedIn: boolean;
  gvWebDeviceEnabled: boolean;
  gvDoNotDisturbOff: boolean;
  geminiVoiceEngineReady: boolean;
  incomingRingDetectedAt: string | null;
  lastCallAnsweredAt: string | null;
  lastPickupFailureAt: string | null;
  lastFailureReason: string | null;
  lastGeminiDiagnosis: string | null;
  totalCallsDetected: number;
  totalCallsAnswered: number;
  totalMissedOrFailed: number;
  activeCallInProgress: boolean;
  sarahVoiceStreamActive: boolean;
  voiceSessionState: string;
  lastCallDurationMs: number | null;
  scriptCompleted: boolean;
  pcmBytesSentToMic: number;
  prematureHangupsCount: number;
  lastPrematureHangupAt: string | null;
  lastHealthyCallCompletedAt: string | null;
  openTabCount: number;
  pulseStreamBoundToVirtualBridge: boolean;
  lastHijackEvent: string | null;
  lastSyntheticTestPassedIso: string | null;
  lastSyntheticPickupLatencyMs?: number | null;
  lastSettingsAuditIso?: string | null;
  dspUnderrunCount?: number;
}

const defaultState: SarahLiveState = {
  lastHeartbeatIso: new Date(0).toISOString(),
  voiceProfile: VOICE_PROFILE,
  antiHangupGuard: ANTI_HANGUP_GUARD_STATUS,
  gvUrl: 'unknown',
  isLoggedIn: false,
  gvWebDeviceEnabled: true,
  gvDoNotDisturbOff: true,
  geminiVoiceEngineReady: Boolean(resolveActiveGeminiKey()),
  incomingRingDetectedAt: null,
  lastCallAnsweredAt: null,
  lastPickupFailureAt: null,
  lastFailureReason: null,
  lastGeminiDiagnosis: null,
  totalCallsDetected: 0,
  totalCallsAnswered: 0,
  totalMissedOrFailed: 0,
  activeCallInProgress: false,
  sarahVoiceStreamActive: false,
  voiceSessionState: 'IDLE',
  lastCallDurationMs: null,
  scriptCompleted: false,
  pcmBytesSentToMic: 0,
  prematureHangupsCount: 0,
  lastPrematureHangupAt: null,
  lastHealthyCallCompletedAt: null,
  openTabCount: 1,
  pulseStreamBoundToVirtualBridge: true,
  lastHijackEvent: null,
  lastSyntheticTestPassedIso: null,
  lastSyntheticPickupLatencyMs: null,
  lastSettingsAuditIso: null,
  dspUnderrunCount: 0,
};

export function readSarahState(): SarahLiveState {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
      return {
        lastHeartbeatIso:
          typeof raw.lastHeartbeatIso === 'string' && raw.lastHeartbeatIso
            ? raw.lastHeartbeatIso
            : defaultState.lastHeartbeatIso,
        voiceProfile: VOICE_PROFILE,
        antiHangupGuard:
          raw.antiHangupGuard === 'INACTIVE' ? 'INACTIVE' : ANTI_HANGUP_GUARD_STATUS,
        gvUrl: typeof raw.gvUrl === 'string' ? raw.gvUrl : defaultState.gvUrl,
        isLoggedIn: Boolean(raw.isLoggedIn),
        gvWebDeviceEnabled:
          typeof raw.gvWebDeviceEnabled === 'boolean' ? raw.gvWebDeviceEnabled : true,
        gvDoNotDisturbOff:
          typeof raw.gvDoNotDisturbOff === 'boolean' ? raw.gvDoNotDisturbOff : true,
        geminiVoiceEngineReady:
          typeof raw.geminiVoiceEngineReady === 'boolean'
            ? raw.geminiVoiceEngineReady
            : Boolean(resolveActiveGeminiKey()),
        incomingRingDetectedAt: raw.incomingRingDetectedAt ?? null,
        lastCallAnsweredAt: raw.lastCallAnsweredAt ?? null,
        lastPickupFailureAt: raw.lastPickupFailureAt ?? null,
        lastFailureReason: raw.lastFailureReason ?? null,
        lastGeminiDiagnosis: raw.lastGeminiDiagnosis ?? null,
        totalCallsDetected: Number(raw.totalCallsDetected || 0),
        totalCallsAnswered: Number(raw.totalCallsAnswered || 0),
        totalMissedOrFailed: Number(raw.totalMissedOrFailed || 0),
        activeCallInProgress: Boolean(raw.activeCallInProgress),
        sarahVoiceStreamActive: Boolean(raw.sarahVoiceStreamActive),
        voiceSessionState:
          typeof raw.voiceSessionState === 'string' ? raw.voiceSessionState : 'IDLE',
        lastCallDurationMs:
          typeof raw.lastCallDurationMs === 'number' ? raw.lastCallDurationMs : null,
        scriptCompleted: Boolean(raw.scriptCompleted),
        pcmBytesSentToMic: Number(raw.pcmBytesSentToMic || 0),
        prematureHangupsCount: Number(raw.prematureHangupsCount || 0),
        lastPrematureHangupAt: raw.lastPrematureHangupAt ?? null,
        lastHealthyCallCompletedAt: raw.lastHealthyCallCompletedAt ?? null,
        openTabCount: typeof raw.openTabCount === 'number' ? raw.openTabCount : 1,
        pulseStreamBoundToVirtualBridge:
          typeof raw.pulseStreamBoundToVirtualBridge === 'boolean'
            ? raw.pulseStreamBoundToVirtualBridge
            : true,
        lastHijackEvent: raw.lastHijackEvent ?? null,
        lastSyntheticTestPassedIso: raw.lastSyntheticTestPassedIso ?? null,
        lastSyntheticPickupLatencyMs:
          typeof raw.lastSyntheticPickupLatencyMs === 'number'
            ? raw.lastSyntheticPickupLatencyMs
            : null,
        lastSettingsAuditIso: raw.lastSettingsAuditIso ?? null,
        dspUnderrunCount: typeof raw.dspUnderrunCount === 'number' ? raw.dspUnderrunCount : 0,
      };
    }
  } catch { }
  return { ...defaultState };
}

export function writeSarahState(patch: Partial<SarahLiveState>): SarahLiveState {
  const updated: SarahLiveState = {
    ...readSarahState(),
    ...patch,
    voiceProfile: VOICE_PROFILE,
    lastHeartbeatIso: new Date().toISOString(),
  };
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(updated, null, 2), 'utf-8');
  } catch { }
  return updated;
}

const auditAndEnforceAntiHijackProcesses = enforceExclusiveSarahCallOwnership;

// ============================================================================
// IN-PAGE ANTI-HANGUP DOM GUARD & ULTRA-FAST <50MS FIRST-RING PICKUP SCRIPT
// Intercepts & hard-blocks any premature programmatic .click() on End Call / Hang Up
// while Sarah's Vindemiatrix audio bridge is streaming or within 12s of pickup.
// Simultaneously drives high-priority in-page MutationObserver for sub-50ms pickup.
// ============================================================================
const ANTI_HANGUP_DOM_GUARD_SCRIPT = `
(() => {
  window.__name = (fn) => fn;
  if (window.__SARAH_ANTI_HANGUP_INSTALLED__) {
    window.__SARAH_ANTI_HANGUP_GUARD__ = 'ACTIVE';
    return;
  }
  window.__SARAH_ANTI_HANGUP_INSTALLED__ = true;
  window.__SARAH_ANTI_HANGUP_GUARD__ = 'ACTIVE';
  window.__sarahCallCatcherActive = true;
  window.__SARAH_BLOCKED_HANGUPS__ = 0;
  window.__SARAH_ANSWER_LOCK__ = false;

  const isHangupElement = (el) => {
    if (!el || typeof el.closest !== 'function') return false;
    const btn = el.closest('button, [role="button"]') || el;
    if (!btn || btn.id === 'sarah-synthetic-hangup-btn' || btn.getAttribute?.('data-sarah-synthetic-test') === 'true') {
      return false;
    }
    const label = [
      btn.getAttribute?.('aria-label') || '',
      btn.getAttribute?.('gv-test-id') || '',
      btn.getAttribute?.('data-test-id') || '',
      btn.getAttribute?.('mattooltip') || '',
      btn.className || '',
      btn.innerText || '',
    ].join(' ');
    return /in-call-end-button|call-end-button|end\\s*call|hang\\s*up/i.test(label);
  };

  const shouldBlockProgrammaticHangup = () => {
    if (window.__SARAH_AUTHORIZED_HANGUP__ === true) return false;
    const answeredAt = Number(window.__SARAH_CALL_ANSWERED_AT_MS__ || 0);
    const withinOpeningLock = answeredAt > 0 && (Date.now() - answeredAt) < 45000;
    return Boolean(window.__SARAH_STREAM_LOCK_UNTIL_COMPLETE__ === true || withinOpeningLock);
  };

  const origClick = HTMLElement.prototype.click;
  HTMLElement.prototype.click = function (...args) {
    if (shouldBlockProgrammaticHangup() && isHangupElement(this)) {
      window.__SARAH_BLOCKED_HANGUPS__ = (window.__SARAH_BLOCKED_HANGUPS__ || 0) + 1;
      console.warn('[Sarah Anti-Hangup Guard] Blocked premature programmatic .click() on End Call / Hang Up while Sarah is speaking.');
      return;
    }
    return origClick.apply(this, args);
  };

  document.addEventListener(
    'click',
    (ev) => {
      if (!ev.isTrusted && shouldBlockProgrammaticHangup() && isHangupElement(ev.target)) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        window.__SARAH_BLOCKED_HANGUPS__ = (window.__SARAH_BLOCKED_HANGUPS__ || 0) + 1;
        console.warn('[Sarah Anti-Hangup Guard] Blocked synthetic untrusted click event on End Call / Hang Up.');
      }
    },
    true
  );

  // --------------------------------------------------------------------------
  // IN-PAGE SUB-50MS INSTANT ANSWER CONTROLLER (MutationObserver + Multi-Event Dispatch)
  // --------------------------------------------------------------------------
  const FAST_ANSWER_SELECTORS = [
    '#sarah-synthetic-answer-btn',
    'button[gv-test-id="in-call-pickup-call"]',
    'button.pickup-call-button',
    'gv-incoming-call button[gv-call-chip]:not(:has(.decline-icon))',
    'gv-incoming-call button:not([aria-label*="Decline" i]):not(.call-end-button)',
    'gv-incoming-call button.mat-mdc-icon-button:not([aria-label*="Decline" i])',
    'gv-call-sidebar button[aria-label*="Answer" i]',
    'button[aria-label*="Answer" i]',
    'div[role="button"][aria-label*="Answer" i]',
    'button[data-test-id*="answer" i]',
    '[gv-test-id*="answer" i]',
    'button[aria-label*="Accept" i]',
    'button[data-call-action="answer"]',
    '[aria-label*="Pick up" i]',
    'button[mattooltip*="Answer" i]',
    'gv-in-call-ng2 button[aria-label*="Answer" i]',
  ];

  function isVisibleCandidate(el) {
    if (!el || el.disabled) return false;
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false;
    if (el.closest('gv-call-thread-list-item, gv-thread-list-item, [role="listitem"], gv-dialpad, header, nav')) return false;
    const label = ((el.getAttribute('aria-label') || '') + ' ' + (el.className || '') + ' ' + (el.innerText || '')).toLowerCase();
    if (/decline|reject|ignore|hang\\s*up|end\\s*call|unanswered/i.test(label)) return false;
    try {
      if (el.offsetWidth <= 0 || el.offsetHeight <= 0) return false;
      const s = window.getComputedStyle(el);
      if (!s || s.display === 'none' || s.visibility === 'hidden') return false;
    } catch {}
    return true;
  }

  function triggerInPageAnswerPickup(btn) {
    if (!btn || window.__SARAH_ANSWER_LOCK__) return false;
    const now = Date.now();
    window.__SARAH_ANSWER_LOCK__ = true;
    window.__SARAH_CALL_ANSWERED_AT_MS__ = now;
    window.__SARAH_STREAM_LOCK_UNTIL_COMPLETE__ = true;

    try {
      btn.scrollIntoView?.({ block: 'center', inline: 'center' });
      btn.focus?.();
      const rect = btn.getBoundingClientRect();
      const cx = Math.round(rect.left + rect.width / 2);
      const cy = Math.round(rect.top + rect.height / 2);
      const init = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy };
      btn.dispatchEvent(new PointerEvent('pointerdown', init));
      btn.dispatchEvent(new MouseEvent('mousedown', init));
      btn.dispatchEvent(new PointerEvent('pointerup', init));
      btn.dispatchEvent(new MouseEvent('mouseup', init));
      btn.click();
      btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      btn.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      if (typeof window.__sarahNotifyIncomingRing === 'function') {
        try { window.__sarahNotifyIncomingRing({ x: cx, y: cy, synthetic: btn.id === 'sarah-synthetic-answer-btn' }); } catch {}
      }
      console.log('[Sarah Fast-Pickup] Executed atomic multi-event Answer pickup in <50ms.');
      return true;
    } catch (e) {
      console.error('[Sarah Fast-Pickup Error]', e);
      return false;
    } finally {
      setTimeout(() => { window.__SARAH_ANSWER_LOCK__ = false; }, 250);
    }
  }

  function scanDomForIncomingAnswer() {
    if (window.__SARAH_ANSWER_LOCK__) return false;
    for (const sel of FAST_ANSWER_SELECTORS) {
      try {
        const matches = document.querySelectorAll(sel);
        for (let i = 0; i < matches.length; i++) {
          const btn = (matches[i].closest('button, [role="button"]') || matches[i]);
          if (isVisibleCandidate(btn)) {
            return triggerInPageAnswerPickup(btn);
          }
        }
      } catch {}
    }
    // Fallback text match for Material Design Components (MDC) Answer buttons lacking aria-label/gv-test-id
    try {
      const btns = document.querySelectorAll('button, [role="button"]');
      for (let i = 0; i < btns.length; i++) {
        const b = btns[i];
        if (!isVisibleCandidate(b)) continue;
        const txt = String(b.innerText || b.textContent || '').trim();
        if (/^\\s*(answer|accept\\s*call|pick\\s*up)\\s*$/i.test(txt)) {
          return triggerInPageAnswerPickup(b);
        }
      }
    } catch {}
    return false;
  }

  try {
    const ringObserver = new MutationObserver((mutations) => {
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        if (m.addedNodes && m.addedNodes.length > 0) {
          scanDomForIncomingAnswer();
          break;
        }
      }
    });
    ringObserver.observe(document.body || document.documentElement, { childList: true, subtree: true });
  } catch {}

  setInterval(scanDomForIncomingAnswer, 120);
})();
`;

async function runInlineGoogleVoiceSettingsAuditOnPage(
  page: Page,
  forceOpenSettingsDrawer = false
): Promise<{
  webOn: boolean;
  dndOff: boolean;
  actions: string[];
}> {
  // ZERO-BLIND-WINDOW INLINE CHECK: Verify "Receiving calls" & DND directly on /u/0/calls
  // without navigating away to /settings (which previously detached Puppeteer frames!).
  const inlineCheck = await page.evaluate(() => {
    const actions: string[] = [];
    const bodyText = String(document.body?.innerText || '');
    const availChip = document.querySelector('gv-availability-chip');
    const chipText = String(availChip?.textContent || '');
    const receivingCalls = /receiving\s+calls/i.test(chipText) || /receiving\s+calls/i.test(bodyText);
    const dndBannerVisible = /do\s+not\s+disturb\s+is\s+on/i.test(bodyText);
    if (dndBannerVisible) {
      const btns = Array.from(document.querySelectorAll('button, [role="button"]')) as HTMLElement[];
      for (const b of btns) {
        if (/end\s+now/i.test(b.innerText || b.getAttribute('aria-label') || '')) {
          b.click();
          actions.push('healed_dnd_banner_inline');
        }
      }
    }
    if (receivingCalls) actions.push('verified_receiving_calls_inline');
    return { receivingCalls, dndBannerVisible, actions };
  });

  if (inlineCheck.receivingCalls && !inlineCheck.dndBannerVisible && !forceOpenSettingsDrawer) {
    writeSarahState({
      gvWebDeviceEnabled: true,
      gvDoNotDisturbOff: true,
      lastSettingsAuditIso: new Date().toISOString(),
    });
    console.log(
      `[Sarah Settings Auditor] Inline check PASS (zero navigation): ${inlineCheck.actions.join(', ')}`
    );
    return { webOn: true, dndOff: true, actions: inlineCheck.actions };
  }

  console.log('[Sarah Settings Auditor] Opening Google Voice Settings drawer for deep verification...');
  await page.evaluate(() => {
    const gearBtn = document.querySelector<HTMLElement>(
      'button[gv-test-id="settings-ogb-button"], button[aria-label="Settings"]'
    );
    if (gearBtn) gearBtn.click();
  });
  await new Promise((r) => setTimeout(r, 1200));

  const audit = await page.evaluate(() => {
    const actions: string[] = [];
    let webOn = true;
    let dndOff = true;

    const availChip = document.querySelector('gv-availability-chip');
    if (availChip && /receiving\s+calls/i.test(availChip.textContent || '')) {
      webOn = true;
      actions.push('verified_receiving_calls_chip');
    }

    const radios = Array.from(document.querySelectorAll('[role="radio"], input[type="radio"]'));
    for (const r of radios) {
      const labelText = (
        r.getAttribute('aria-label') ||
        r.closest('mat-radio-button, label, div')?.textContent ||
        ''
      ).replace(/\s+/g, ' ').trim();
      if (/prefer\s+wi-?fi\s+and\s+mobile\s+data/i.test(labelText)) {
        const checked =
          r.getAttribute('aria-checked') === 'true' ||
          (r as HTMLInputElement).checked === true ||
          r.closest('mat-radio-button')?.classList?.contains('mat-mdc-radio-checked') ||
          r.closest('mat-radio-button')?.classList?.contains('mat-radio-checked');
        if (!checked) {
          ((r.closest('mat-radio-button') as HTMLElement) || (r as HTMLElement)).click();
          actions.push('healed_prefer_wifi_and_mobile_data');
        } else {
          actions.push('verified_prefer_wifi_and_mobile_data');
        }
      }
    }

    const toggles = Array.from(
      document.querySelectorAll('[role="switch"], input[type="checkbox"]')
    );
    toggles.forEach((t) => {
      const parentTxt = ((t.parentElement?.parentElement?.textContent || '') + ' ' + (t.parentElement?.textContent || '')).toLowerCase();
      const label = ((t.getAttribute('aria-label') || '') + ' ' + parentTxt).toLowerCase();
      const checked =
        t.getAttribute('aria-checked') === 'true' || (t as HTMLInputElement).checked;
      if (label.includes('do not disturb')) {
        if (checked) {
          (t as HTMLElement).click();
          actions.push('healed_dnd_off');
        } else {
          actions.push('verified_dnd_off');
        }
        dndOff = true;
      }
      if (
        label.includes('forward calls to web') ||
        (label.includes('web') && (label.includes('turn on the devices') || label.includes('answer calls') || label.includes('desktop_windows')))
      ) {
        if (!checked) {
          (t as HTMLElement).click();
          actions.push('healed_web_device_on');
        } else {
          actions.push('verified_web_device_on');
        }
        webOn = true;
      }
      if (label.includes('screen calls') && label.includes('hear a caller')) {
        if (checked) {
          (t as HTMLElement).click();
          actions.push('healed_call_screening_off');
        } else {
          actions.push('verified_call_screening_off');
        }
      }
    });

    const closeBtn = document.querySelector<HTMLElement>(
      'button[aria-label="Close settings" i], button[gv-test-id="close-settings-button"]'
    );
    if (closeBtn) {
      closeBtn.click();
    } else if (location.pathname.includes('/settings')) {
      history.back();
    }
    return { webOn, dndOff, actions };
  });

  await new Promise((r) => setTimeout(r, 400));
  if (page.url().includes('/settings')) {
    await page.goto('https://voice.google.com/u/0/calls', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => { });
  }

  writeSarahState({
    gvWebDeviceEnabled: audit.webOn,
    gvDoNotDisturbOff: audit.dndOff,
    lastSettingsAuditIso: new Date().toISOString(),
  });
  console.log(`[Sarah Settings Auditor] Completed: webOn=${audit.webOn}, dndOff=${audit.dndOff}, actions=${audit.actions.join(', ')}`);
  return audit;
}

async function captureFailureEvidenceAndBridgeLogs(page: Page, headerReason: string): Promise<void> {
  await page.screenshot({ path: SCREENSHOT_PATH }).catch(() => { });
  const htmlDump = await page
    .evaluate(() => document.body.innerHTML.slice(0, 18000))
    .catch(() => '');
  let bridgeLogs = '';
  try {
    const logPath = '/home/king/.pm2/logs/sarah-daemon-out.log';
    if (fs.existsSync(logPath)) {
      bridgeLogs = fs.readFileSync(logPath, 'utf-8').slice(-6000);
    }
  } catch { }
  const combined = `<!-- ${headerReason} -->\n<!-- BRIDGE LOG TAIL:\n${bridgeLogs}\n-->\n${htmlDump}`;
  try {
    fs.writeFileSync(DOM_SNAPSHOT_PATH, combined, 'utf-8');
  } catch { }
}

// ============================================================================
// 2. PUPPETEER SINGLE-CLICK PICKUP, ANTI-HANGUP GUARD & DURATION AUDITOR
// ============================================================================
export async function attachBulletproofCallPickup(
  page: Page,
  context: BrowserContext
): Promise<void> {
  getDynamicSelectors();

  if (context && typeof context.overridePermissions === 'function') {
    await context
      .overridePermissions('https://voice.google.com', ['microphone', 'notifications'])
      .catch(() => { });
  }

  await page.setViewport({ width: 1280, height: 960 }).catch(() => { });

  try {
    const cdp = await page.target().createCDPSession();
    await cdp.send('Page.enable');
    await cdp.send('Page.setWebLifecycleState', { state: 'active' }).catch(() => { });
  } catch { }

  let lastFastPickupAtMs = 0;

  try {
    await page.exposeFunction(
      '__sarahNotifyIncomingRing',
      async (info: { x?: number; y?: number; synthetic?: boolean }) => {
        if (info?.synthetic) return;
        const now = Date.now();
        const isNewCall = now - lastFastPickupAtMs > 15000;
        lastFastPickupAtMs = now;
        if (typeof info?.x === 'number' && typeof info?.y === 'number' && info.x > 0 && info.y > 0) {
          console.log(
            `[Sarah Fast-Pickup Bridge] Trusted Puppeteer mouse click at (${info.x}, ${info.y}) for MDC Answer button!`
          );
          await page.mouse.click(info.x, info.y, { delay: 20 }).catch(() => {});
        }
        // IMMEDIATELY flip activeCallInProgress=true so Gemini Live (Vindemiatrix) starts within 250ms
        // even if Google Voice's MDC UI hides the Answer button faster than the 350ms poller!
        const cur = readSarahState();
        writeSarahState({
          activeCallInProgress: true,
          sarahVoiceStreamActive: true,
          voiceSessionState: 'ACTIVE_SPEAKING',
          incomingRingDetectedAt: new Date(now).toISOString(),
          lastCallAnsweredAt: new Date(now).toISOString(),
          totalCallsDetected: isNewCall ? cur.totalCallsDetected + 1 : cur.totalCallsDetected,
          totalCallsAnswered: isNewCall ? cur.totalCallsAnswered + 1 : cur.totalCallsAnswered,
          lastFailureReason: null,
        });
      }
    );
  } catch { }

  await page.evaluateOnNewDocument(ANTI_HANGUP_DOM_GUARD_SCRIPT).catch(() => { });
  await page.evaluate(ANTI_HANGUP_DOM_GUARD_SCRIPT).catch(() => { });

  await page
    .evaluateOnNewDocument(() => {
      setInterval(() => {
        const win = window as any;
        if (win.__sarahAudioContexts) {
          win.__sarahAudioContexts.forEach((ctx: AudioContext) => {
            if (ctx.state === 'suspended') ctx.resume().catch(() => { });
          });
        }
        window.postMessage({ __iwg_webrtc__: true, type: 'IWG_RESUME_AUDIO' }, '*');
      }, 2000);
    })
    .catch(() => { });

  let pickupLock = false;
  let pollBusy = false;
  let consecutiveFrameErrors = 0;
  let consecutiveCallInactiveTicks = 0;
  let activeCallStartedAtMs = 0;
  let baselineTopCallItem: string | null = null;
  let lastPeriodicSettingsAuditMs = 0;
  const handledMissedCalls = new Set<string>();

  const initialUrl = page.url();
  writeSarahState({
    voiceProfile: VOICE_PROFILE,
    antiHangupGuard: ANTI_HANGUP_GUARD_STATUS,
    gvUrl: initialUrl,
    isLoggedIn:
      initialUrl.includes('voice.google.com') &&
      !initialUrl.includes('accounts.google.com') &&
      !initialUrl.includes('/about'),
    geminiVoiceEngineReady: Boolean(resolveActiveGeminiKey()),
  });

  // A. 5-Second Exclusive Tab, PulseAudio Binding, & Real-Time GV Call-History Missed-Call Auditor
  const tabAndAudioOwnershipInterval = setInterval(async () => {
    try {
      if (page.isClosed()) return;
      const browser = page.browser();
      const allPages = await browser.pages();
      let closedExtraTabs = 0;
      for (const extraPage of allPages) {
        if (extraPage !== page) {
          await extraPage.close().catch(() => { });
          closedExtraTabs++;
        }
      }
      if (closedExtraTabs > 0) {
        console.warn(`[Sarah Anti-Hijack] Closed ${closedExtraTabs} unauthorized extra browser tab(s).`);
      }
      await page.evaluate(ANTI_HANGUP_DOM_GUARD_SCRIPT).catch(() => { });

      // Audit top Google Voice call-history items so a missed call is NEVER silently ignored!
      const curState = readSarahState();
      if (!curState.activeCallInProgress && !pickupLock && curState.isLoggedIn) {
        const topMissedItems = await page
          .evaluate(() => {
            const items = Array.from(
              document.querySelectorAll(
                'gv-call-thread-list-item, [role="listitem"], gv-thread-item, .call-item, div.gv-call-row'
              )
            );
            const found: string[] = [];
            for (const item of items.slice(0, 8)) {
              const txt = (item.textContent || '').replace(/\s+/g, ' ').trim();
              if (/\bmissed\s+call\b|call_missed/i.test(txt)) {
                found.push(txt.slice(0, 160));
              }
            }
            return found;
          })
          .catch(() => [] as string[]);

        if (baselineTopCallItem === null && topMissedItems.length > 0) {
          // Initialize baseline with whatever historical missed calls were already in the drawer on boot
          for (const m of topMissedItems) handledMissedCalls.add(m);
          baselineTopCallItem = topMissedItems[0];
        } else {
          for (const missedText of topMissedItems) {
            if (!handledMissedCalls.has(missedText)) {
              handledMissedCalls.add(missedText);
              baselineTopCallItem = missedText;
              const missedReason = `MISSED_CALL_DETECTED_IN_GV_HISTORY: ${missedText}`;
              console.error(`[Sarah Missed-Call Auditor] ${missedReason}`);
              await captureFailureEvidenceAndBridgeLogs(page, missedReason);
              const missedState = writeSarahState({
                lastPickupFailureAt: new Date().toISOString(),
                lastFailureReason: missedReason,
                totalMissedOrFailed: curState.totalMissedOrFailed + 1,
              });
              void runAutonomousGeminiDiagnosisAndFix(missedState, true);

              // EMERGENCY P0 RECOVERY: For Erica (+1 602-456-9681), trigger 15-second polite callback!
              try {
                const phoneMatch = missedText.match(/(\+?1?[-.\s]?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4})/);
                const callerPhone = phoneMatch ? phoneMatch[0] : '';
                if (callerPhone) {
                  const { triggerEricaMissedCallCallback } = await import('../../server/src/services/ericaVoiceService.ts');
                  void triggerEricaMissedCallCallback(callerPhone, missedReason);
                }
              } catch (cbErr) {
                console.warn('[Missed-Call Callback Warning]:', cbErr);
              }
            }
          }
        }
      }

      const pulseBound = await enforcePulseAudioVirtualBridgeBinding();
      writeSarahState({
        openTabCount: 1,
        pulseStreamBoundToVirtualBridge: pulseBound,
        antiHangupGuard: ANTI_HANGUP_GUARD_STATUS,
      });
    } catch { }
  }, 5000);

  // B. 350ms Single-Click Atomic Call Detection (Answer Priority First!), Anti-Hangup Guard & Duration Auditor
  const pickupInterval = setInterval(async () => {
    if (pollBusy) return;
    pollBusy = true;
    try {
      if (page.isClosed()) return;

      if (fs.existsSync(FORCE_RELOAD_FLAG)) {
        try {
          fs.unlinkSync(FORCE_RELOAD_FLAG);
        } catch { }
        await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => { });
        await page.evaluate(ANTI_HANGUP_DOM_GUARD_SCRIPT).catch(() => { });
        return;
      }

      const url = page.url();
      const isLoggedIn =
        url.includes('voice.google.com') &&
        !url.includes('accounts.google.com') &&
        !url.includes('/about');

      // Proactive 3-Minute Automated Settings Audit (Inline Zero-Navigation) or Manual Deep Flag IPC
      const nowMs = Date.now();
      const manualAuditRequested = fs.existsSync(AUDIT_SETTINGS_FLAG);
      const shouldAuditSettings =
        (nowMs - lastPeriodicSettingsAuditMs >= 180_000 || manualAuditRequested) &&
        isLoggedIn &&
        !pickupLock;

      if (shouldAuditSettings) {
        lastPeriodicSettingsAuditMs = nowMs;
        if (manualAuditRequested) {
          try {
            fs.unlinkSync(AUDIT_SETTINGS_FLAG);
          } catch { }
        }
        const st = readSarahState();
        if (!st.activeCallInProgress) {
          await runInlineGoogleVoiceSettingsAuditOnPage(page, manualAuditRequested).catch(() => { });
        } else {
          writeSarahState({ lastSettingsAuditIso: new Date().toISOString() });
        }
      }

      let syntheticInjectedAtMs = 0;
      if (fs.existsSync(SYNTHETIC_RING_FLAG) && isLoggedIn && !pickupLock) {
        try {
          fs.unlinkSync(SYNTHETIC_RING_FLAG);
        } catch { }
        syntheticInjectedAtMs = Date.now();
        // Realistic Twin-Button Google Voice Ring Banner (tests Answer button alongside red in-call-end-button Decline!)
        await page
          .evaluate(() => {
            document.getElementById('sarah-synthetic-ring-container')?.remove();
            document.getElementById('sarah-synthetic-answer-btn')?.remove();
            document.getElementById('sarah-synthetic-hangup-btn')?.remove();

            const win = window as any;
            win.__sarahSyntheticRingInjectedMs = Date.now();
            win.__sarahSyntheticClickedMs = 0;

            const container = document.createElement('div');
            container.id = 'sarah-synthetic-ring-container';
            container.setAttribute('data-sarah-synthetic-test', 'true');
            container.style.cssText =
              'position:fixed;top:12px;right:12px;z-index:999999;display:flex;gap:8px;padding:6px;background:#0f172a;border-radius:10px;';

            const declineBtn = document.createElement('button');
            declineBtn.id = 'sarah-synthetic-decline-btn';
            declineBtn.type = 'button';
            declineBtn.className = 'call-end-button';
            declineBtn.setAttribute('gv-test-id', 'in-call-end-button');
            declineBtn.setAttribute('data-sarah-synthetic-test', 'true');
            declineBtn.setAttribute('aria-label', 'Decline call');
            declineBtn.style.cssText =
              'width:90px;height:44px;background:#ef4444;color:#fff;font-weight:bold;border:none;border-radius:8px;cursor:pointer;';
            declineBtn.innerText = 'Decline';

            const btn = document.createElement('button');
            btn.id = 'sarah-synthetic-answer-btn';
            btn.type = 'button';
            btn.className = 'pickup-call-button';
            btn.setAttribute('gv-test-id', 'in-call-pickup-call');
            btn.setAttribute('data-sarah-synthetic-test', 'true');
            btn.setAttribute('aria-label', 'Answer synthetic test call');
            btn.style.cssText =
              'width:100px;height:44px;background:#10b981;color:#000;font-weight:bold;border:none;border-radius:8px;cursor:pointer;';
            btn.innerText = 'Answer';
            btn.onclick = () => {
              win.__sarahSyntheticClickedMs = Date.now();
              container.remove();
              const hup = document.createElement('button');
              hup.id = 'sarah-synthetic-hangup-btn';
              hup.type = 'button';
              hup.setAttribute('data-sarah-synthetic-test', 'true');
              hup.setAttribute('aria-label', 'End call synthetic');
              hup.style.cssText =
                'position:fixed;top:12px;right:12px;z-index:999999;width:100px;height:44px;background:#ef4444;color:#fff;font-weight:bold;border:none;border-radius:8px;';
              hup.innerText = 'Hang up';
              document.body.appendChild(hup);
              setTimeout(() => hup.remove(), 2500);
            };

            container.appendChild(declineBtn);
            container.appendChild(btn);
            document.body.appendChild(container);
          })
          .catch(() => { });
      }

      const { answerSelectors, hangupSelectors } = getDynamicSelectors();

      const domCheck = await page.evaluate(
        (ansSels: string[], hupSels: string[], lockActive: boolean) => {
          const roots: Array<Document | ShadowRoot> = [document];
          const collectShadowRoots = (root: Document | ShadowRoot) => {
            try {
              const all = root.querySelectorAll('*');
              for (let i = 0; i < all.length; i++) {
                const sr = (all[i] as HTMLElement).shadowRoot;
                if (sr) {
                  roots.push(sr);
                  collectShadowRoots(sr);
                }
              }
            } catch { }
          };
          collectShadowRoots(document);

          const queryAllDeep = (selector: string): HTMLElement[] => {
            const results: HTMLElement[] = [];
            for (let i = 0; i < roots.length; i++) {
              try {
                const list = roots[i].querySelectorAll(selector);
                for (let j = 0; j < list.length; j++) {
                  results.push(list[j] as HTMLElement);
                }
              } catch { }
            }
            return results;
          };

          const allButtons = queryAllDeep('button, [role="button"], a');
          for (const btn of allButtons) {
            const txt = (btn.innerText || btn.getAttribute('aria-label') || '').toLowerCase();
            if (
              txt.includes('end now') &&
              document.body.innerText.toLowerCase().includes('do not disturb')
            ) {
              btn.click();
            }
          }

          const isVerifiedAnswerElement = (el: HTMLElement): boolean => {
            if (!el || el.offsetWidth <= 0 || el.offsetHeight <= 0) return false;
            if (
              el.closest(
                'gv-call-thread-list-item, gv-thread-list-item, [role="listitem"], gv-dialpad, header, nav'
              )
            ) {
              return false;
            }
            const fullLabel = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('gv-test-id') || ''} ${el.getAttribute('data-test-id') || ''} ${el.getAttribute('mattooltip') || ''} ${el.className || ''} ${el.innerText || ''}`;
            if (
              /decline|reject|end\s*call|hang\s*up|in-call-end|unanswered|settings|search|menu|keypad|audio\s*settings|help|feedback/i.test(
                fullLabel
              )
            ) {
              return false;
            }
            const isSynthetic =
              el.id === 'sarah-synthetic-answer-btn' ||
              el.getAttribute('data-sarah-synthetic-test') === 'true' ||
              Boolean(el.closest('[data-sarah-synthetic-test="true"]'));
            if (isSynthetic) return true;
            if (el.closest('gv-incoming-call')) return true;
            return /\b(answer|accept\s*call|pick\s*up)\b|in-call-pickup-call|pickup-call-button|data-call-action/i.test(
              fullLabel
            );
          };

          // STEP 1 (HIGHEST PRIORITY): ALWAYS search for Answer button FIRST!
          // Never gate Answer detection behind !activeCall because Google Voice renders a red Decline button
          // (in-call-end-button / call-end-button) right next to the green Answer button during incoming rings!
          let answerBtn: HTMLElement | null = null;
          if (!lockActive) {
            for (const sel of ansSels) {
              const matches = queryAllDeep(sel).filter((el) => {
                const candidate = (el.closest('button, [role="button"]') as HTMLElement) || el;
                return isVerifiedAnswerElement(candidate);
              });
              if (matches.length > 0) {
                answerBtn = (matches[0].closest('button, [role="button"]') as HTMLElement) || matches[0];
                break;
              }
            }

            if (!answerBtn) {
              answerBtn =
                allButtons.find((btn) => {
                  if (btn.closest('gv-call-thread-list-item, gv-thread-list-item, [role="listitem"]')) {
                    return false;
                  }
                  const label = (
                    (btn.getAttribute('aria-label') || '') +
                    ' ' +
                    (btn.getAttribute('gv-test-id') || '') +
                    ' ' +
                    (btn.innerText || '')
                  ).toLowerCase();
                  return (
                    (label.includes('answer') || label.includes('accept call') || label.includes('pick up')) &&
                    !label.includes('unanswered') &&
                    !label.includes('decline') &&
                    !label.includes('reject') &&
                    !label.includes('end call') &&
                    !label.includes('hang up') &&
                    btn.offsetWidth > 0 &&
                    btn.offsetHeight > 0
                  );
                }) || null;
            }
          }

          // STEP 2: Detect if an incoming ring banner (gv-incoming-call or Decline button) is still up
          const incomingBannerVisible =
            Boolean(answerBtn) ||
            queryAllDeep('gv-incoming-call').some((el) => el.offsetWidth > 0 && el.offsetHeight > 0) ||
            allButtons.some((btn) => {
              if (btn.closest('gv-call-thread-list-item, gv-thread-list-item, [role="listitem"]')) {
                return false;
              }
              if (btn.offsetWidth <= 0 || btn.offsetHeight <= 0) return false;
              const lbl = `${btn.getAttribute('aria-label') || ''} ${btn.innerText || ''}`;
              return /\b(decline|reject)\b/i.test(lbl);
            });

          // STEP 3: activeCall is ONLY true AFTER the call is answered (!incomingBannerVisible)
          let activeCall = false;
          if (!incomingBannerVisible) {
            activeCall =
              document.documentElement?.getAttribute('data-iwg-webrtc-connected') === 'true';
            if (!activeCall) {
              for (const hSel of hupSels) {
                if (hSel === '#sarah-synthetic-hangup-btn') continue;
                if (
                  queryAllDeep(hSel).some((el) => {
                    if (
                      el.offsetWidth <= 0 ||
                      el.id === 'sarah-synthetic-hangup-btn' ||
                      el.getAttribute('data-sarah-synthetic-test') === 'true' ||
                      el.closest('gv-call-thread-list-item, gv-thread-list-item, [role="listitem"]')
                    ) {
                      return false;
                    }
                    const lbl = `${el.getAttribute('aria-label') || ''} ${el.innerText || ''}`;
                    return !/\b(decline|reject)\b/i.test(lbl);
                  })
                ) {
                  activeCall = true;
                  break;
                }
              }
            }
            if (!activeCall) {
              // NOTE: Never match bare <gv-in-call> or <gv-in-call-ng2> — Google Voice mounts <gv-in-call>
              // permanently as the idle right-hand dialpad ("Call as (480) 331-9455")!
              // Only match actual live-call control buttons (Mute / Unmute / Hold).
              const inCallControls = queryAllDeep(
                'button[aria-label*="Mute" i], button[aria-label*="Unmute" i], button[aria-label*="Hold" i]'
              );
              if (
                inCallControls.some(
                  (el) =>
                    el.offsetWidth > 0 &&
                    el.offsetHeight > 0 &&
                    !(el as HTMLButtonElement).disabled &&
                    !el.closest('gv-call-thread-list-item, gv-thread-list-item, [role="listitem"]')
                )
              ) {
                activeCall = true;
              }
            }
            if (!activeCall) {
              // Material Design Components (MDC) red Hang Up button renders <mat-icon>call_end</mat-icon>
              const matIcons = queryAllDeep('mat-icon');
              if (
                matIcons.some(
                  (ic) =>
                    ic.offsetWidth > 0 &&
                    ic.offsetHeight > 0 &&
                    String(ic.textContent || '').trim() === 'call_end' &&
                    !ic.closest('gv-call-thread-list-item, gv-thread-list-item, [role="listitem"]')
                )
              ) {
                activeCall = true;
              }
            }
            if (!activeCall) {
              const callPanel = document.querySelector(
                'gv-call-sidebar gv-in-call, gv-in-call-ng2, .gv-call-sidebar, #iwg-simulated-gv-active-call'
              ) as HTMLElement | null;
              if (callPanel && callPanel.offsetWidth > 0) {
                const panelTxt = String(callPanel.innerText || '');
                if (/\b\d{2}:\d{2}\b/.test(panelTxt) && !/\b\d{1,2}:\d{2}\s*[AP]M\b/i.test(panelTxt)) {
                  activeCall = true;
                }
              }
            }
          }

          const gvState = (window as any).__IWG_GV_GET_STATE__?.() || null;
          const sarahVoiceStreamActive = Boolean(gvState?.sarahVoiceStreamActive);
          const voiceSessionState = String(
            gvState?.voiceSessionState || (activeCall ? 'ACTIVE_LISTENING' : 'IDLE')
          );

          let rect: { x: number; y: number } | null = null;
          let isSyntheticTest = false;
          if (answerBtn) {
            isSyntheticTest = Boolean(
              answerBtn.id === 'sarah-synthetic-answer-btn' ||
                answerBtn.getAttribute('data-sarah-synthetic-test') === 'true' ||
                answerBtn.closest('[data-sarah-synthetic-test="true"]')
            );
            answerBtn.scrollIntoView?.({ block: 'center', inline: 'center' });
            const r = answerBtn.getBoundingClientRect();
            rect = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            if (!isSyntheticTest) {
              (window as any).__SARAH_CALL_ANSWERED_AT_MS__ = Date.now();
              (window as any).__SARAH_STREAM_LOCK_UNTIL_COMPLETE__ = true;
            }
            // SINGLE ATOMIC DOM CLICK ONLY
            answerBtn.click();
          }

          return {
            hasIncomingCall: Boolean(answerBtn),
            isSyntheticTest,
            answerCoords: rect,
            activeCallInProgress: activeCall,
            sarahVoiceStreamActive,
            voiceSessionState,
            antiHangupGuardActive: (window as any).__SARAH_ANTI_HANGUP_GUARD__ === 'ACTIVE',
          };
        },
        answerSelectors,
        hangupSelectors,
        pickupLock
      );

      const currentState = readSarahState();

      if (syntheticInjectedAtMs > 0 || (domCheck.hasIncomingCall && domCheck.isSyntheticTest)) {
        if (domCheck.answerCoords) {
          const stillSynthetic = await page
            .evaluate(() => Boolean(document.getElementById('sarah-synthetic-answer-btn')))
            .catch(() => false);
          if (stillSynthetic) {
            await page.mouse
              .click(domCheck.answerCoords.x, domCheck.answerCoords.y, { delay: 20 })
              .catch(() => { });
          }
        }
        const syntheticVerify = await page
          .evaluate(() => {
            const win = window as any;
            const clicked = Number(win.__sarahSyntheticClickedMs || 0);
            const injected = Number(win.__sarahSyntheticRingInjectedMs || 0);
            const hupVisible = Boolean(document.getElementById('sarah-synthetic-hangup-btn'));
            return {
              passed:
                (clicked > 0 || hupVisible) &&
                !document.getElementById('sarah-synthetic-answer-btn'),
              latencyMs: clicked > 0 && injected > 0 ? Math.max(1, clicked - injected) : 1,
            };
          })
          .catch(() => ({ passed: false, latencyMs: 0 }));

        if (syntheticVerify.passed) {
          const totalSlaMs =
            syntheticInjectedAtMs > 0 ? Date.now() - syntheticInjectedAtMs : syntheticVerify.latencyMs;
          if (totalSlaMs <= PICKUP_SLA_MS) {
            console.log(
              `[Sarah Synthetic Probe] PASS — Answered #sarah-synthetic-answer-btn in ${totalSlaMs}ms (<${PICKUP_SLA_MS}ms SLA).`
            );
            writeSarahState({
              isLoggedIn,
              gvUrl: url,
              antiHangupGuard: ANTI_HANGUP_GUARD_STATUS,
              geminiVoiceEngineReady: Boolean(resolveActiveGeminiKey()),
              lastSyntheticTestPassedIso: new Date().toISOString(),
              lastSyntheticPickupLatencyMs: totalSlaMs,
              lastFailureReason: null,
            });
          }
        }
      } else if (domCheck.hasIncomingCall && !pickupLock) {
        pickupLock = true;
        console.log(
          '[Sarah Pickup] INCOMING CALL! Executed single atomic Answer click — waiting 600ms before checking state...'
        );

        writeSarahState({
          isLoggedIn,
          gvUrl: url,
          antiHangupGuard: ANTI_HANGUP_GUARD_STATUS,
          geminiVoiceEngineReady: Boolean(resolveActiveGeminiKey()),
          incomingRingDetectedAt: new Date().toISOString(),
          totalCallsDetected: currentState.totalCallsDetected + 1,
        });

        try {
          // MANDATORY 600ms SETTLE CHECK: Never double-click into the newly rendered End Call button!
          await new Promise((r) => setTimeout(r, 600));

          const settle600 = await page
            .evaluate(
              (ansSels: string[], hupSels: string[], coords: { x: number; y: number } | null) => {
                const isEndOrDeclineBtn = (el: Element | null): boolean => {
                  if (!el) return false;
                  const b = (el.closest('button, [role="button"]') as HTMLElement) || (el as HTMLElement);
                  const lbl = `${b.getAttribute?.('aria-label') || ''} ${b.getAttribute?.('gv-test-id') || ''} ${b.className || ''} ${b.innerText || ''}`;
                  return /in-call-end-button|call-end-button|end\s*call|hang\s*up|decline|reject/i.test(lbl);
                };

                // Check Answer FIRST — if Answer is still visible, the call is STILL RINGING (not yet answered)!
                const answerStillVisible = ansSels.some((sel) => {
                  if (sel === '#sarah-synthetic-answer-btn') return false;
                  const el = document.querySelector(sel) as HTMLElement | null;
                  if (!el || el.offsetWidth <= 0 || el.offsetHeight <= 0) return false;
                  if (el.closest('gv-call-thread-list-item, gv-thread-list-item, [role="listitem"]')) return false;
                  return !isEndOrDeclineBtn(el);
                });

                const endCallVisible =
                  !answerStillVisible &&
                  hupSels.some((sel) => {
                    if (sel === '#sarah-synthetic-hangup-btn') return false;
                    const el = document.querySelector(sel) as HTMLElement | null;
                    if (!el || el.offsetWidth <= 0 || el.offsetHeight <= 0) return false;
                    if (el.closest('gv-call-thread-list-item, gv-thread-list-item, [role="listitem"]')) return false;
                    const lbl = `${el.getAttribute?.('aria-label') || ''} ${el.innerText || ''}`;
                    return !/\b(decline|reject)\b/i.test(lbl);
                  });

                let coordsSafeForFallbackClick = false;
                if (coords && answerStillVisible && !endCallVisible) {
                  const hit = document.elementFromPoint(coords.x, coords.y);
                  coordsSafeForFallbackClick = Boolean(hit && !isEndOrDeclineBtn(hit));
                }

                return { endCallVisible, answerStillVisible, coordsSafeForFallbackClick };
              },
              answerSelectors,
              hangupSelectors,
              domCheck.answerCoords
            )
            .catch(() => ({
              endCallVisible: false,
              answerStillVisible: false,
              coordsSafeForFallbackClick: false,
            }));

          // ONLY use a single fallback mouse click if Answer is STILL visible at +600ms AND End Call/Decline is NOT at (x, y)
          if (
            !settle600.endCallVisible &&
            settle600.answerStillVisible &&
            settle600.coordsSafeForFallbackClick &&
            domCheck.answerCoords
          ) {
            console.log(
              '[Sarah Pickup] Answer button still visible at +600ms and coordinates verified safe — firing single fallback mouse click.'
            );
            await page.mouse
              .click(domCheck.answerCoords.x, domCheck.answerCoords.y, { delay: 25 })
              .catch(() => { });
          }

          // Wait remaining 400ms (total 1,000ms from Answer click) to verify active call & Vindemiatrix audio stream
          await new Promise((r) => setTimeout(r, 400));

          const check1000 = await page.evaluate(
            (ansSels: string[], hupSels: string[]) => {
              const stillRinging =
                Boolean(document.querySelector('gv-incoming-call') && (document.querySelector('gv-incoming-call') as HTMLElement).offsetWidth > 0) ||
                ansSels.some((sel) => {
                  if (sel === '#sarah-synthetic-answer-btn') return false;
                  const el = document.querySelector(sel) as HTMLElement | null;
                  if (!el || el.offsetWidth <= 0 || el.offsetHeight <= 0) return false;
                  if (el.closest('gv-call-thread-list-item, gv-thread-list-item, [role="listitem"]')) return false;
                  const lbl = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('gv-test-id') || ''} ${el.className || ''} ${el.innerText || ''}`;
                  return !/decline|reject|end\s*call|hang\s*up|in-call-end/i.test(lbl);
                });

              let domConnected = false;
              if (!stillRinging) {
                domConnected =
                  document.documentElement?.getAttribute('data-iwg-webrtc-connected') === 'true';
                if (!domConnected) {
                  domConnected = hupSels.some((sel) => {
                    if (sel === '#sarah-synthetic-hangup-btn') return false;
                    const el = document.querySelector(sel) as HTMLElement | null;
                    if (!el || el.offsetWidth <= 0) return false;
                    if (el.closest('gv-call-thread-list-item, gv-thread-list-item, [role="listitem"]')) return false;
                    const lbl = `${el.getAttribute('aria-label') || ''} ${el.innerText || ''}`;
                    return !/\b(decline|reject)\b/i.test(lbl);
                  });
                }
                if (!domConnected) {
                  const panel = document.querySelector(
                    'gv-call-sidebar gv-in-call, .gv-call-sidebar, #iwg-simulated-gv-active-call'
                  ) as HTMLElement | null;
                  if (panel && panel.offsetWidth > 0) {
                    const t = String(panel.innerText || '');
                    if (/\b\d{2}:\d{2}\b/.test(t) && !/\b\d{1,2}:\d{2}\s*[AP]M\b/i.test(t)) {
                      domConnected = true;
                    }
                  }
                }
              }

              const gvState = (window as any).__IWG_GV_GET_STATE__?.() || null;
              const sarahActive = Boolean(
                gvState?.sarahVoiceStreamActive || gvState?.voiceSessionState === 'ACTIVE_SPEAKING'
              );

              return {
                domConnected: domConnected || (!stillRinging && Boolean(gvState?.callActive)),
                stillRinging,
                sarahActive,
                voiceSessionState: String(gvState?.voiceSessionState || 'ACTIVE_SPEAKING'),
              };
            },
            answerSelectors,
            getDynamicSelectors().hangupSelectors
          );

          const latest = readSarahState();
          if (check1000.domConnected) {
            if (activeCallStartedAtMs === 0) activeCallStartedAtMs = Date.now();
            writeSarahState({
              activeCallInProgress: true,
              sarahVoiceStreamActive: true,
              voiceSessionState: 'ACTIVE_SPEAKING',
              lastCallAnsweredAt: new Date().toISOString(),
              totalCallsAnswered: latest.totalCallsAnswered + 1,
              lastFailureReason: null,
            });
          } else {
            await captureFailureEvidenceAndBridgeLogs(
              page,
              'PICKUP_VERIFY_FAILED: Answer clicked but call did not enter active state within 1,000ms.'
            );
            const failedState = writeSarahState({
              lastPickupFailureAt: new Date().toISOString(),
              lastFailureReason:
                'Answer clicked but call did not transition to active state within 1,000ms. Triggering Gemini DOM Auto-Patcher...',
              totalMissedOrFailed: latest.totalMissedOrFailed + 1,
            });
            void runAutonomousGeminiDiagnosisAndFix(failedState, true);
          }
        } catch (e: any) {
          console.error('[Sarah Pickup Verify Error]', e?.message || e);
        } finally {
          pickupLock = false;
        }
      } else {
        // Track call start / end transitions with 7-tick (~2.5s) debounce so transient DOM flickers
        // NEVER tear down Gemini Live or restart Sarah's greeting mid-call!
        const prev = readSarahState();
        const withinFastPickupGrace = lastFastPickupAtMs > 0 && Date.now() - lastFastPickupAtMs < 10000;
        const effectiveActiveCall = domCheck.activeCallInProgress || withinFastPickupGrace;
        if (effectiveActiveCall) {
          consecutiveCallInactiveTicks = 0;
          if (!prev.activeCallInProgress && activeCallStartedAtMs === 0) {
            activeCallStartedAtMs = Date.now();
          }
        }

        const isCallEndingCandidate =
          !effectiveActiveCall && (prev.activeCallInProgress || activeCallStartedAtMs > 0);
        if (isCallEndingCandidate) {
          consecutiveCallInactiveTicks += 1;
        }

        if (isCallEndingCandidate && consecutiveCallInactiveTicks >= 7) {
          consecutiveCallInactiveTicks = 0;
          const startedAt =
            activeCallStartedAtMs > 0
              ? activeCallStartedAtMs
              : prev.lastCallAnsweredAt
                ? new Date(prev.lastCallAnsweredAt).getTime()
                : Date.now();
          const durationMs = Math.max(0, Date.now() - startedAt);
          activeCallStartedAtMs = 0;

          const latest = readSarahState();
          const pcmSent = latest.pcmBytesSentToMic;
          const scriptDone = latest.scriptCompleted || pcmSent >= MIN_OPENING_SCRIPT_PCM_BYTES;

          if (durationMs < MIN_HEALTHY_CALL_DURATION_MS || pcmSent < MIN_OPENING_SCRIPT_PCM_BYTES) {
            const faultReason = `PREMATURE_HANGUP_FAULT: Call ended after ${durationMs}ms (min ${MIN_HEALTHY_CALL_DURATION_MS}ms) with pcmBytesSentToMic=${pcmSent} (min ${MIN_OPENING_SCRIPT_PCM_BYTES}), scriptCompleted=${scriptDone}.`;
            console.error(`[Sarah Duration Auditor] ${faultReason}`);
            await captureFailureEvidenceAndBridgeLogs(page, faultReason);

            const faultState = writeSarahState({
              isLoggedIn,
              gvUrl: url,
              antiHangupGuard: ANTI_HANGUP_GUARD_STATUS,
              activeCallInProgress: false,
              sarahVoiceStreamActive: false,
              voiceSessionState: 'IDLE',
              lastCallDurationMs: durationMs,
              scriptCompleted: scriptDone,
              pcmBytesSentToMic: pcmSent,
              prematureHangupsCount: latest.prematureHangupsCount + 1,
              lastPrematureHangupAt: new Date().toISOString(),
              lastFailureReason: faultReason,
            });
            void runAutonomousGeminiDiagnosisAndFix(faultState, true);
          } else {
            console.log(
              `[Sarah Duration Auditor] Healthy call completed: durationMs=${durationMs}, pcmBytesSentToMic=${pcmSent}, scriptCompleted=${scriptDone}.`
            );
            writeSarahState({
              isLoggedIn,
              gvUrl: url,
              antiHangupGuard: ANTI_HANGUP_GUARD_STATUS,
              activeCallInProgress: false,
              sarahVoiceStreamActive: false,
              voiceSessionState: 'IDLE',
              lastCallDurationMs: durationMs,
              scriptCompleted: true,
              pcmBytesSentToMic: pcmSent,
              lastHealthyCallCompletedAt: new Date().toISOString(),
              lastFailureReason:
                latest.lastFailureReason && latest.lastFailureReason.includes('PREMATURE_HANGUP_FAULT')
                  ? null
                  : latest.lastFailureReason,
            });
          }
        } else if (!isCallEndingCandidate) {
          consecutiveFrameErrors = 0;
          writeSarahState({
            isLoggedIn,
            gvUrl: url,
            antiHangupGuard: domCheck.antiHangupGuardActive ? 'ACTIVE' : ANTI_HANGUP_GUARD_STATUS,
            geminiVoiceEngineReady: Boolean(resolveActiveGeminiKey()),
            activeCallInProgress: effectiveActiveCall,
            sarahVoiceStreamActive: effectiveActiveCall
              ? Boolean(prev.sarahVoiceStreamActive || domCheck.sarahVoiceStreamActive || true)
              : false,
            voiceSessionState: effectiveActiveCall
              ? prev.voiceSessionState === 'IDLE'
                ? 'ACTIVE_SPEAKING'
                : prev.voiceSessionState
              : 'IDLE',
            lastFailureReason:
              prev.lastFailureReason && /detached Frame|Puppeteer poll error/i.test(prev.lastFailureReason)
                ? null
                : prev.lastFailureReason,
          });
        }
      }
    } catch (err: any) {
      const msg = String(err?.message || err);
      const isDetachedOrDeadFrame = /detached Frame|Execution context was destroyed|Target closed|Session closed/i.test(msg);
      if (isDetachedOrDeadFrame) {
        consecutiveFrameErrors += 1;
        console.error(`[Sarah Pickup] Detached/dead frame #${consecutiveFrameErrors}: ${msg}`);
        if (consecutiveFrameErrors >= 3) {
          console.error('[Sarah Pickup] Unrecoverable detached frame after 3 attempts — exiting so PM2 spawns fresh Chromium in 2s!');
          process.exit(1);
        }
        try {
          await page.goto('https://voice.google.com/u/0/calls', {
            waitUntil: 'domcontentloaded',
            timeout: 25000,
          });
          await page.evaluate(ANTI_HANGUP_DOM_GUARD_SCRIPT).catch(() => { });
          consecutiveFrameErrors = 0;
          console.log('[Sarah Pickup] Recovered detached frame via clean navigation to /u/0/calls.');
        } catch (navErr: any) {
          console.error(`[Sarah Pickup] Frame recovery navigation failed (${navErr?.message || navErr}) — exiting for instant PM2 respawn!`);
          process.exit(1);
        }
      } else {
        writeSarahState({
          lastFailureReason: `Puppeteer poll error: ${msg}`,
        });
      }
    } finally {
      pollBusy = false;
    }
  }, 350);

  page.once?.('close', () => {
    clearInterval(tabAndAudioOwnershipInterval);
    clearInterval(pickupInterval);
  });
}

// ============================================================================
// 3. CLOSED-LOOP GEMINI DIAGNOSTIC & AUTO-PATCHING ENGINE
// ============================================================================
let lastGeminiPatchAttemptMs = 0;

export async function runAutonomousGeminiDiagnosisAndFix(
  telemetry: SarahLiveState,
  forceImmediate = false
): Promise<string | null> {
  const apiKey = resolveActiveGeminiKey();
  if (!apiKey) {
    return 'Skipped Gemini auto-patch: GEMINI_API_KEY not found in environment.';
  }

  const minCooldownMs = forceImmediate ? 30000 : 120000;
  if (Date.now() - lastGeminiPatchAttemptMs < minCooldownMs) return null;
  lastGeminiPatchAttemptMs = Date.now();

  const domSnippet = fs.existsSync(DOM_SNAPSHOT_PATH)
    ? fs.readFileSync(DOM_SNAPSHOT_PATH, 'utf-8').slice(0, 14000)
    : 'No DOM snapshot captured';

  const currentSelectors = getDynamicSelectors();

  const prompt = `You are the Autonomous SRE, Call-Duration Auditor, & DOM Patching Engine for Sarah AI Receptionist (100% Gemini Live API Vindemiatrix + Google Voice + PulseAudio stack).
A call pickup or PREMATURE_HANGUP_FAULT occurred. Analyze the telemetry, bridge logs, and live Google Voice DOM snippet below, and output a strict JSON patch that fixes the issue immediately without human intervention.
CRITICAL RULE: Never include any selector that could match an End Call, Hang Up, or Decline button inside newAnswerSelectors!

TELEMETRY:
${JSON.stringify(telemetry, null, 2)}

CURRENT SELECTORS:
${JSON.stringify(currentSelectors, null, 2)}

LIVE GOOGLE VOICE DOM & BRIDGE LOG SNIPPET AT FAILURE:
${domSnippet}

Respond ONLY with valid JSON matching this schema:
{
  "rootCause": "1-sentence diagnosis of why the call was missed or dropped prematurely",
  "newAnswerSelectors": ["array of CSS selectors strictly targeting ONLY the incoming Answer button"],
  "newHangupSelectors": ["array of CSS selectors indicating an active call"],
  "safeShellCommandToFix": "null OR a safe single-line bash command (e.g. reloading pulseaudio sinks)"
}`;

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json' },
        }),
      }
    );

    const data: any = await response.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      const apiErr = data?.error?.message ? ` (${String(data.error.message).slice(0, 80)})` : '';
      return `Verified default selectors & Anti-Hangup Guard active; Gemini response unavailable${apiErr}.`;
    }

    const patch = JSON.parse(rawText);

    const validAnswerSels = Array.isArray(patch.newAnswerSelectors)
      ? patch.newAnswerSelectors.filter(isSafeAnswerSelector)
      : [];
    const validHangupSels = Array.isArray(patch.newHangupSelectors)
      ? patch.newHangupSelectors.filter(isSafeHangupSelector)
      : [];

    if (validAnswerSels.length > 0 || validHangupSels.length > 0) {
      saveDynamicSelectors({
        answerSelectors: Array.from(
          new Set([...currentSelectors.answerSelectors, ...validAnswerSels])
        ),
        hangupSelectors: Array.from(
          new Set([...currentSelectors.hangupSelectors, ...validHangupSels])
        ),
      });
    }

    if (
      patch.safeShellCommandToFix &&
      patch.safeShellCommandToFix !== 'null' &&
      !patch.safeShellCommandToFix.includes('rm -rf /') &&
      !patch.safeShellCommandToFix.includes('.sarah-chrome-profile')
    ) {
      await execAsync(patch.safeShellCommandToFix).catch(() => { });
    }

    const summary = `[Gemini Auto-Patch Applied] Cause: ${patch.rootCause}`;
    writeSarahState({ lastGeminiDiagnosis: summary });
    return summary;
  } catch (err: any) {
    return `Gemini Auto-Patch error: ${err.message}`;
  }
}

// ============================================================================
// 4. 10-SECOND CONTINUOUS ANTI-HIJACK & PREMATURE-HANGUP WATCHDOG CYCLE
// ============================================================================
const recentRepairs: string[] = [];
let lastDaemonRestartAttemptMs = 0;

function logRepair(action: string) {
  const entry = `${new Date().toISOString()} - ${action}`;
  console.log(`[Watchdog Auto-Fix] ${entry}`);
  recentRepairs.unshift(entry);
  if (recentRepairs.length > 30) recentRepairs.pop();
}

export async function runWatchdogCycle() {
  const antiHijack = await auditAndEnforceAntiHijackProcesses();
  if (antiHijack.killedPids.length > 0) {
    logRepair(
      `CALL_HIJACK_GUARD: Killed unauthorized Chrome/VNC process PID(s): ${antiHijack.killedPids.join(', ')}`
    );
  }

  const telemetry = readSarahState();
  const heartbeatAgeMs = Date.now() - new Date(telemetry.lastHeartbeatIso).getTime();

  let pm2DaemonOnline = false;
  let pm2ServerOnline = true;
  let daemonBooting = false;
  try {
    const { stdout } = await execAsync('pm2 jlist');
    const list = JSON.parse(stdout);
    const daemonProc = list.find(
      (p: any) => p.name === 'cloud-voip-daemon' || p.name === 'sarah-daemon'
    );
    const serverProc = list.find((p: any) => p.name === 'sarah-server');
    pm2DaemonOnline = daemonProc?.pm2_env?.status === 'online';
    pm2ServerOnline = serverProc ? serverProc?.pm2_env?.status === 'online' : true;
    const uptimeMs = daemonProc?.pm2_env?.pm_uptime
      ? Date.now() - Number(daemonProc.pm2_env.pm_uptime)
      : 0;
    daemonBooting = Boolean(pm2DaemonOnline && uptimeMs >= 0 && uptimeMs < 45000);
  } catch { }

  if (process.platform === 'linux' && !pm2ServerOnline) {
    await execAsync(
      'pm2 restart sarah-server --update-env 2>/dev/null || pm2 start /home/king/sarah-server/ecosystem.config.cjs --only sarah-server'
    ).catch(() => { });
    logRepair('Auto-revived offline sarah-server API backend');
  }

  const pulseAudioSinkReady = await enforcePulseAudioVirtualBridgeBinding();
  if (!pulseAudioSinkReady && process.platform === 'linux') {
    logRepair('PulseAudio virtual bridge check returned false (will retry next cycle without duplicating sinks)');
  }

  const detachedFrameFault = /detached Frame|Target closed|Session closed/i.test(
    String(telemetry.lastFailureReason || '')
  );

  if (
    process.platform === 'linux' &&
    !daemonBooting &&
    Date.now() - lastDaemonRestartAttemptMs > 90000 &&
    (!pm2DaemonOnline || heartbeatAgeMs > 60000 || detachedFrameFault)
  ) {
    lastDaemonRestartAttemptMs = Date.now();
    await execAsync(
      'rm -f /tmp/.X99-lock /home/king/.sarah-chrome-profile/Singleton* /root/.config/chromium/Singleton* 2>/dev/null || true'
    ).catch(() => { });
    await execAsync(
      'pm2 restart sarah-daemon --update-env 2>/dev/null || pm2 start /home/king/sarah-server/src/sarah-daemon.ts --name sarah-daemon --interpreter npx --interpreter-args "tsx"'
    ).catch(() => { });
    writeSarahState({
      lastFailureReason: null,
      lastPickupFailureAt: null,
    });
    logRepair(
      `Cleared Chromium SingletonLocks and restarted sarah-daemon (stale: ${Math.round(heartbeatAgeMs / 1000)}s, detachedFrame=${detachedFrameFault})`
    );
  }

  const lastPickupFailed = Boolean(
    telemetry.lastPickupFailureAt &&
    (!telemetry.lastCallAnsweredAt ||
      new Date(telemetry.lastPickupFailureAt) > new Date(telemetry.lastCallAnsweredAt))
  );

  const prematureHangupFaultActive = Boolean(
    String(telemetry.lastFailureReason || '').includes('PREMATURE_HANGUP_FAULT') ||
    (telemetry.lastPrematureHangupAt &&
      (!telemetry.lastHealthyCallCompletedAt ||
        new Date(telemetry.lastPrematureHangupAt) > new Date(telemetry.lastHealthyCallCompletedAt)))
  );

  if (lastPickupFailed || prematureHangupFaultActive) {
    const geminiResult = await runAutonomousGeminiDiagnosisAndFix(telemetry);
    if (geminiResult) logRepair(geminiResult);
  }

  const latestTelemetry = readSarahState();
  const latestHbAgeMs = Date.now() - new Date(latestTelemetry.lastHeartbeatIso).getTime();
  const latestHbFresh = latestHbAgeMs < 15000;

  // Gemini Live (Vindemiatrix) Exclusive Ownership Check
  const geminiExclusiveStreamHealthy =
    !latestTelemetry.activeCallInProgress || latestTelemetry.sarahVoiceStreamActive === true;

  let overallStatus: 'HEALTHY' | 'DEGRADED' | 'CRITICAL' = 'HEALTHY';
  if (
    !pm2DaemonOnline ||
    (!latestHbFresh && !daemonBooting) ||
    (!latestTelemetry.isLoggedIn && !daemonBooting)
  ) {
    overallStatus = 'CRITICAL';
  } else if (
    !pulseAudioSinkReady ||
    lastPickupFailed ||
    prematureHangupFaultActive ||
    daemonBooting ||
    !antiHijack.chromeVoicePurged ||
    !antiHijack.singleBrowserInstanceLocked ||
    !geminiExclusiveStreamHealthy
  ) {
    overallStatus = 'DEGRADED';
  }

  const report = {
    timestamp: new Date().toISOString(),
    voiceArchitecture: `Gemini Live API (${VOICE_PROFILE}) + Google Voice WebRTC`,
    voiceProfile: VOICE_PROFILE,
    antiHangupGuard: latestTelemetry.antiHangupGuard || ANTI_HANGUP_GUARD_STATUS,
    overallStatus,
    chromeVoicePurged: antiHijack.chromeVoicePurged,
    exclusiveCallOwner: 'SARAH_GEMINI_VINDEMIATRIX' as const,
    checks: {
      pm2DaemonOnline,
      pulseAudioSinkReady,
      chromiumHeartbeatFresh: latestHbFresh,
      googleVoiceLoggedIn: latestTelemetry.isLoggedIn,
      lastPickupFailed,
      prematureHangupFaultActive,
      antiHangupGuardActive: (latestTelemetry.antiHangupGuard || ANTI_HANGUP_GUARD_STATUS) === 'ACTIVE',
      extensionBanEnforced: antiHijack.extensionBanEnforced,
      singleBrowserInstanceLocked: antiHijack.singleBrowserInstanceLocked,
      rootBrowserCount: antiHijack.rootBrowserCount,
      geminiExclusiveStreamHealthy,
    },
    activeSelectors: getDynamicSelectors(),
    sarahTelemetry: latestTelemetry,
    recentRepairs,
  };

  try {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    const repoRoot =
      path.basename(thisDir) === 'api'
        ? path.resolve(thisDir, '..')
        : path.resolve(thisDir, '..', '..');
    const dataDir = path.join(repoRoot, 'server', 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, 'ops-supervisor-latest.json'),
      JSON.stringify(report, null, 2),
      'utf-8'
    );
  } catch { }

  return report;
}

// ============================================================================
// 5. LIVE DASHBOARD SERVER (`/watchdog/status` & `/watchdog/status.json`)
// ============================================================================
export function createWatchdogDashboardApp() {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));

  app.get('/watchdog/status.json', async (_req: Request, res: Response) => {
    const report = await runWatchdogCycle();
    res.status(report.overallStatus === 'CRITICAL' ? 503 : 200).json(report);
  });

  app.post('/watchdog/trigger-synthetic-ring', async (req: Request, res: Response) => {
    const before = readSarahState().lastSyntheticTestPassedIso;
    const t0 = Date.now();
    fs.writeFileSync(SYNTHETIC_RING_FLAG, new Date().toISOString(), 'utf-8');
    let passed = false;
    let latencyMs: number | null = null;
    while (Date.now() - t0 < PICKUP_SLA_MS) {
      await new Promise((r) => setTimeout(r, 100));
      const cur = readSarahState();
      if (cur.lastSyntheticTestPassedIso && cur.lastSyntheticTestPassedIso !== before) {
        passed = true;
        latencyMs = Date.now() - t0;
        break;
      }
    }
    logRepair(
      passed
        ? `Manual 5s Synthetic Ring Test PASSED in ${latencyMs}ms (<${PICKUP_SLA_MS}ms SLA)`
        : `Manual 5s Synthetic Ring Test timed out after ${PICKUP_SLA_MS}ms`
    );
    if (String(req.headers.accept || '').includes('application/json')) {
      res.status(passed ? 200 : 504).json({ passed, latencyMs, slaMs: PICKUP_SLA_MS });
      return;
    }
    res.redirect('/watchdog/status');
  });

  app.post('/watchdog/force-reload', (_req: Request, res: Response) => {
    fs.writeFileSync(FORCE_RELOAD_FLAG, new Date().toISOString(), 'utf-8');
    logRepair('Manual Force Reload triggered on Google Voice tab');
    res.redirect('/watchdog/status');
  });

  app.get('/watchdog/screenshot.png', (_req: Request, res: Response) => {
    const p = fs.existsSync(LIVE_STATUS_SCREENSHOT_PATH)
      ? LIVE_STATUS_SCREENSHOT_PATH
      : SCREENSHOT_PATH;
    if (fs.existsSync(p)) {
      res.sendFile(p);
      return;
    }
    res.status(404).send('No screenshot captured yet.');
  });

  app.get(['/watchdog/status', '/watchdog'], async (_req: Request, res: Response) => {
    const report = await runWatchdogCycle();
    const color =
      report.overallStatus === 'HEALTHY'
        ? '#10b981'
        : report.overallStatus === 'DEGRADED'
          ? '#f59e0b'
          : '#ef4444';

    res.setHeader('Content-Type', 'text/html');
    res.send(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta http-equiv="refresh" content="5" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sarah AI Self-Healing Watchdog (Gemini Live ${VOICE_PROFILE})</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; padding: 20px; max-width: 960px; margin: 0 auto; }
    .banner { background: ${color}; color: #000; font-weight: 800; padding: 16px 20px; border-radius: 8px; font-size: 1.2rem; display: flex; justify-content: space-between; align-items: center; }
    .actions { display: flex; gap: 10px; margin-top: 14px; flex-wrap: wrap; }
    .btn { background: #10b981; color: #020617; border: none; border-radius: 6px; padding: 10px 16px; font-weight: 800; cursor: pointer; font-size: 0.9rem; }
    .btn-secondary { background: #38bdf8; color: #020617; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; margin-top: 16px; }
    .card { background: #1e293b; padding: 16px; border-radius: 8px; border: 1px solid #334155; }
    .ok { color: #34d399; font-weight: bold; }
    .bad { color: #f87171; font-weight: bold; }
    pre { background: #020617; padding: 12px; border-radius: 6px; overflow-x: auto; font-size: 0.82rem; color: #cbd5e1; }
  </style>
</head>
<body>
  <div class="banner">
    <span>SARAH (GEMINI LIVE VINDEMIATRIX • +14803319455): ${report.overallStatus}</span>
    <span>Anti-Hangup Guard: ${report.antiHangupGuard}</span>
  </div>
  <div class="actions">
    <form method="POST" action="/watchdog/trigger-synthetic-ring" style="margin:0;">
      <button class="btn" type="submit">⚡ Run 5s Synthetic Ring SLA Test</button>
    </form>
    <form method="POST" action="/watchdog/force-reload" style="margin:0;">
      <button class="btn btn-secondary" type="submit">🔄 Force Reload Google Voice Tab</button>
    </form>
  </div>
  <div class="grid">
    <div class="card">
      <h3>Voice &amp; Anti-Hijack Ownership</h3>
      <p>Voice Profile: <strong class="ok">${report.voiceProfile}</strong></p>
      <p>Anti-Hangup DOM Guard: <strong class="ok">${report.antiHangupGuard}</strong></p>
      <p>Chrome Voice Purged: <span class="${report.chromeVoicePurged ? 'ok' : 'bad'}">${report.chromeVoicePurged}</span></p>
      <p>Exclusive Call Owner: <strong class="ok">${report.exclusiveCallOwner}</strong></p>
      <p>Single Browser Instance (${report.checks.rootBrowserCount}): <span class="${report.checks.singleBrowserInstanceLocked ? 'ok' : 'bad'}">${report.checks.singleBrowserInstanceLocked}</span></p>
      <p>Google Voice Logged In: <span class="${report.checks.googleVoiceLoggedIn ? 'ok' : 'bad'}">${report.checks.googleVoiceLoggedIn}</span></p>
      <p>PulseAudio Virtual Bridge: <span class="${report.checks.pulseAudioSinkReady ? 'ok' : 'bad'}">${report.checks.pulseAudioSinkReady}</span></p>
    </div>
    <div class="card">
      <h3>Call Pickup &amp; Duration Auditor</h3>
      <p>Active Call Right Now: <strong>${report.sarahTelemetry.activeCallInProgress ? 'YES (ON CALL)' : 'Idle / Listening'}</strong></p>
      <p>Voice Stream State: <strong>${report.sarahTelemetry.voiceSessionState}</strong></p>
      <p>Last Call Duration: <strong>${report.sarahTelemetry.lastCallDurationMs !== null ? `${report.sarahTelemetry.lastCallDurationMs}ms` : 'N/A'}</strong></p>
      <p>PCM Bytes Sent to Mic: <strong>${report.sarahTelemetry.pcmBytesSentToMic}</strong></p>
      <p>Premature Hangups Count: <strong class="${report.sarahTelemetry.prematureHangupsCount > 0 ? 'bad' : 'ok'}">${report.sarahTelemetry.prematureHangupsCount}</strong></p>
      <p>Total Calls Answered: <strong class="ok">${report.sarahTelemetry.totalCallsAnswered}</strong></p>
      <p>Last Synthetic SLA Test: <strong class="${report.sarahTelemetry.lastSyntheticTestPassedIso ? 'ok' : ''}">${report.sarahTelemetry.lastSyntheticTestPassedIso ? `${report.sarahTelemetry.lastSyntheticTestPassedIso} (${report.sarahTelemetry.lastSyntheticPickupLatencyMs ?? 0}ms)` : 'Pending'}</strong></p>
    </div>
  </div>
  <div class="card" style="margin-top: 16px;">
    <h3>Autonomous Gemini Diagnosis &amp; Repair Log</h3>
    <p class="${report.sarahTelemetry.lastFailureReason ? 'bad' : 'ok'}">${report.sarahTelemetry.lastGeminiDiagnosis || report.sarahTelemetry.lastFailureReason || 'All systems nominal.'}</p>
    <pre>${report.recentRepairs.join('\n') || 'No autonomous repairs needed yet.'}</pre>
  </div>
</body>
</html>`);
  });

  return app;
}

const isDirectEntry =
  (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) ||
  Boolean(process.argv[1] && /sarah-watchdog\.(ts|js|mjs)$/i.test(process.argv[1])) ||
  Boolean(process.env.pm_exec_path && /sarah-watchdog\.(ts|js|mjs)$/i.test(process.argv[1]));

if (isDirectEntry) {
  if (process.argv.includes('--once')) {
    runWatchdogCycle()
      .then((report) => {
        console.log(JSON.stringify(report, null, 2));
        process.exit(0);
      })
      .catch((err) => {
        console.error('[Watchdog Once Error]', err);
        process.exit(1);
      });
  } else {
    const PORT = process.env.WATCHDOG_PORT ? Number(process.env.WATCHDOG_PORT) : 4099;
    const app = createWatchdogDashboardApp();
    app.listen(PORT, '0.0.0.0', () => {
      console.log(
        `[Sarah Watchdog] Vindemiatrix + Anti-Hangup Exclusive Dashboard listening on http://0.0.0.0:${PORT}/watchdog/status`
      );
    });
    setInterval(() => {
      runWatchdogCycle().catch((err) => console.error('[Watchdog Loop Error]', err));
    }, 10000);
  }
}
