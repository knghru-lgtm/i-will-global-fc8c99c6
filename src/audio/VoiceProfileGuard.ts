import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export type AssistantRole = 'sarah' | 'erica';

export const SARAH_LOCKED_VOICE = 'Vindemiatrix' as const;
export const ERICA_LOCKED_VOICE = 'Despina' as const;

export const LOCKED_VOICE_BY_ROLE: Record<AssistantRole, 'Vindemiatrix' | 'Despina'> = {
  sarah: SARAH_LOCKED_VOICE,
  erica: ERICA_LOCKED_VOICE,
};

/**
 * Permanently banned voices (Puck + all Gemini male voices).
 * Any attempt to connect a WebSocket or boot a daemon with these throws a hard Error.
 */
const BANNED_VOICE_NAMES = new Set<string>([
  'puck',
  'charon',
  'fenrir',
  'orus',
  'enceladus',
  'iapetus',
  'umbriel',
  'algieba',
  'algenib',
  'rasalgethi',
  'alnilam',
  'schedar',
  'gacrux',
  'achird',
  'zubenelgenubi',
  'sadaltager',
  'sadachbia',
  'male',
  'default',
]);

export const SARAH_VOCAL_STYLE_DIRECTIVE =
  'VOCAL STYLE LOCK (Vindemiatrix — Ultra-Natural Human Telephone Presence): ' +
  'Speak like a real, warm, smiling person having an unhurried one-on-one phone conversation from Scottsdale, Arizona—never like a script reader or IVR. ' +
  'Always use natural contractions ("I\'m", "we\'re", "you\'re", "that\'s", "let\'s", "I\'d love to") and speak in short, relaxed 1–2 sentence turns with gentle breath pauses at commas and periods. ' +
  'Use authentic, warm conversational acknowledgments ("Oh, wonderful!", "Gotcha, let me check that for you...", "Of course, I completely understand", "Sounds great!") with natural pitch inflection and warmth. ' +
  'Never read bullet numbers, lists, or corporate jargon aloud; match the caller\'s pace gently and let every sentence land naturally before listening.';

export const ERICA_VOCAL_STYLE_DIRECTIVE =
  'VOCAL STYLE LOCK (Despina): Speak in a smooth, poised, articulate feminine executive-assistant cadence. Sound composed, sharp, and warmly professional for King Amen Ra—never rushed, abrupt, or robotic.';

export function getVocalStyleDirective(role: AssistantRole): string {
  return role === 'sarah' ? SARAH_VOCAL_STYLE_DIRECTIVE : ERICA_VOCAL_STYLE_DIRECTIVE;
}

/**
 * Hard runtime assertion: refuses to proceed if voiceName is missing, undefined,
 * resolves to Puck or any male voice, or violates the role's locked voice.
 */
export function assertValidVoiceName(
  voiceName: unknown,
  role?: AssistantRole
): 'Vindemiatrix' | 'Despina' {
  if (typeof voiceName !== 'string' || !voiceName.trim()) {
    throw new Error(
      `[VoiceProfileGuard] FATAL: Missing or undefined voiceName for ${role || 'assistant'}. Refusing WebSocket connection to prevent default Puck fallback.`
    );
  }
  const trimmed = voiceName.trim();
  const lower = trimmed.toLowerCase();

  if (BANNED_VOICE_NAMES.has(lower) || lower.includes('puck')) {
    throw new Error(
      `[VoiceProfileGuard] FATAL: Banned voice "${trimmed}" detected (Puck/male voices are permanently prohibited).`
    );
  }

  if (role) {
    const expected = LOCKED_VOICE_BY_ROLE[role];
    if (trimmed !== expected) {
      throw new Error(
        `[VoiceProfileGuard] FATAL: Role "${role}" is hard-locked to "${expected}", received "${trimmed}".`
      );
    }
    return expected;
  }

  if (trimmed !== SARAH_LOCKED_VOICE && trimmed !== ERICA_LOCKED_VOICE) {
    throw new Error(
      `[VoiceProfileGuard] FATAL: Unapproved voice "${trimmed}". Only "${SARAH_LOCKED_VOICE}" (Sarah) and "${ERICA_LOCKED_VOICE}" (Erica) are permitted.`
    );
  }
  return trimmed;
}

export function isCustomVoiceEnabled(role: AssistantRole): boolean {
  const flag =
    role === 'sarah'
      ? process.env.SARAH_CUSTOM_VOICE_ENABLED
      : process.env.ERICA_CUSTOM_VOICE_ENABLED;
  return String(flag || 'false').trim().toLowerCase() === 'true';
}

function resolveCustomVoicePcmPath(role: AssistantRole): string {
  const envPath =
    role === 'sarah'
      ? process.env.SARAH_CUSTOM_VOICE_PCM_PATH
      : process.env.ERICA_CUSTOM_VOICE_PCM_PATH;
  if (envPath && envPath.trim()) return envPath.trim();

  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(thisDir, '..', '..');
  return path.join(repoRoot, 'voices', `${role}_custom_24k.pcm`);
}

export interface GuardedSpeechConfigResult {
  speechConfig: Record<string, any>;
  usingCustomVoice: boolean;
  lockedFallbackVoice: 'Vindemiatrix' | 'Despina';
}

/**
 * Builds a validated Gemini Live `speechConfig`.
 * - When `*_CUSTOM_VOICE_ENABLED=true` and a 24kHz s16le PCM reference file exists,
 *   activates `replicatedVoiceConfig` (`audio/pcm;rate=24000`).
 * - Otherwise uses `prebuiltVoiceConfig` locked strictly to Vindemiatrix (Sarah) or Despina (Erica).
 * - Always validates via `assertValidVoiceName` before returning.
 */
export function buildGuardedSpeechConfig(
  role: AssistantRole,
  opts?: { forcePrebuiltFallback?: boolean }
): GuardedSpeechConfigResult {
  const lockedVoice = assertValidVoiceName(LOCKED_VOICE_BY_ROLE[role], role);

  if (!opts?.forcePrebuiltFallback && isCustomVoiceEnabled(role)) {
    const pcmPath = resolveCustomVoicePcmPath(role);
    if (fs.existsSync(pcmPath)) {
      const pcmBuf = fs.readFileSync(pcmPath);
      if (pcmBuf.length >= 48000) {
        return {
          usingCustomVoice: true,
          lockedFallbackVoice: lockedVoice,
          speechConfig: {
            replicatedVoiceConfig: {
              mimeType: 'audio/pcm;rate=24000',
              voiceSampleAudio: pcmBuf.toString('base64'),
            },
          },
        };
      }
    }
  }

  return {
    usingCustomVoice: false,
    lockedFallbackVoice: lockedVoice,
    speechConfig: {
      voiceConfig: {
        prebuiltVoiceConfig: {
          voiceName: lockedVoice,
        },
      },
    },
  };
}

/**
 * Checks whether a Gemini Live close code indicates `replicatedVoiceConfig` is not allowlisted (1007).
 * If so, callers must reconnect with `buildGuardedSpeechConfig(role, { forcePrebuiltFallback: true })`
 * which falls back ONLY to Vindemiatrix (Sarah) or Despina (Erica) — NEVER Puck.
 */
export function isCustomVoiceNotAllowlistedClose(code: number, reason: string): boolean {
  return code === 1007 || /not\s+allowlisted|replicatedVoiceConfig/i.test(String(reason || ''));
}

/**
 * Validates any outgoing Gemini Live WebSocket setup payload before `ws.send(...)`.
 * Throws a hard error if `voiceName` is missing/undefined/Puck/male when not using replicatedVoiceConfig.
 */
export function assertGuardedSetupPayload(
  setupPayload: Record<string, any>,
  role?: AssistantRole
): void {
  const speechConfig = setupPayload?.generationConfig?.speechConfig;
  if (!speechConfig) {
    throw new Error(
      `[VoiceProfileGuard] FATAL: Gemini Live setup payload is missing generationConfig.speechConfig for ${role || 'assistant'}.`
    );
  }
  if (speechConfig.replicatedVoiceConfig?.voiceSampleAudio) {
    if (speechConfig.replicatedVoiceConfig.mimeType !== 'audio/pcm;rate=24000') {
      throw new Error(
        `[VoiceProfileGuard] FATAL: replicatedVoiceConfig requires mimeType "audio/pcm;rate=24000".`
      );
    }
    return;
  }
  const voiceName = speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName;
  assertValidVoiceName(voiceName, role);
}

/**
 * Startup assertion for daemon/server boot.
 * Rejects any banned voice in process.env and confirms Sarah=Vindemiatrix & Erica=Despina.
 */
export function assertStartupVoiceProfiles(): {
  sarah: 'Vindemiatrix';
  erica: 'Despina';
} {
  for (const key of ['VOICE_PROFILE', 'SARAH_VOICE_NAME', 'ERICA_VOICE_NAME', 'ASSISTANT_VOICE_NAME']) {
    const val = process.env[key];
    if (val && val.trim()) {
      const lower = val.trim().toLowerCase();
      if (BANNED_VOICE_NAMES.has(lower) || lower.includes('puck')) {
        throw new Error(
          `[VoiceProfileGuard] FATAL: Environment variable ${key}="${val}" is banned (Puck/male voice prohibited).`
        );
      }
    }
  }
  assertValidVoiceName(SARAH_LOCKED_VOICE, 'sarah');
  assertValidVoiceName(ERICA_LOCKED_VOICE, 'erica');
  return { sarah: SARAH_LOCKED_VOICE, erica: ERICA_LOCKED_VOICE };
}
