/**
 * ============================================================================
 * PRE-WARMED GEMINI LIVE CONNECTION POOL (LAYER 3)
 * Provides pre-authenticated, ready-to-stream Gemini Live WebSockets
 * Target Voices:
 *   - Sarah: Vindemiatrix (Line: +1 480-331-9455)
 *   - Erica: Aoede / Vindemiatrix (Line: +1 602-456-9681)
 * ============================================================================
 */
import WebSocket from 'ws';
import EventEmitter from 'node:events';
import {
  assertGuardedSetupPayload,
  assertStartupVoiceProfiles,
  assertValidVoiceName,
  buildGuardedSpeechConfig,
  ERICA_LOCKED_VOICE,
  getVocalStyleDirective,
  isCustomVoiceNotAllowlistedClose,
  SARAH_LOCKED_VOICE,
} from './VoiceProfileGuard.ts';

export interface PrewarmedSession {
  id: string;
  ws: WebSocket;
  profileName: 'sarah' | 'erica';
  voice: 'Vindemiatrix' | 'Despina';
  createdAt: number;
  isReady: boolean;
  systemPrompt: string;
}

export class PrewarmedGeminiPool extends EventEmitter {
  private static instance: PrewarmedGeminiPool;
  private pool: Map<string, PrewarmedSession> = new Map();
  private apiKey: string;
  private model: string;
  private ttlMs: number = 8 * 60 * 1000; // 8 minutes (reconnect before Google 10m cutoff)
  private refreshInterval: NodeJS.Timeout | null = null;

  private constructor() {
    super();
    this.apiKey = String(
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_GENAI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      ''
    ).trim();
    this.model = process.env.GEMINI_LIVE_MODEL || 'gemini-2.5-flash';
  }

  public static getInstance(): PrewarmedGeminiPool {
    if (!PrewarmedGeminiPool.instance) {
      PrewarmedGeminiPool.instance = new PrewarmedGeminiPool();
    }
    return PrewarmedGeminiPool.instance;
  }

  public async start(): Promise<void> {
    assertStartupVoiceProfiles();
    if (!this.apiKey) {
      console.warn('[PrewarmedGeminiPool] No GEMINI_API_KEY set — Live pool disabled.');
      return;
    }

    // Pre-warm Sarah (Vindemiatrix) & Erica (Despina)
    await Promise.allSettled([
      this.warmSession('sarah', SARAH_LOCKED_VOICE),
      this.warmSession('erica', ERICA_LOCKED_VOICE),
    ]);

    // Background cycle: auto-refresh sessions before TTL
    if (!this.refreshInterval) {
      this.refreshInterval = setInterval(() => {
        this.auditAndRefreshPool();
      }, 30000);
    }
  }

  public async warmSession(
    profileName: 'sarah' | 'erica',
    voice: 'Vindemiatrix' | 'Despina',
    forcePrebuiltFallback = false
  ): Promise<PrewarmedSession | null> {
    const validatedVoice = assertValidVoiceName(voice, profileName);
    const key = `${profileName}_${validatedVoice}`;
    const existing = this.pool.get(key);
    if (existing && existing.isReady && existing.ws.readyState === WebSocket.OPEN && Date.now() - existing.createdAt < this.ttlMs) {
      return existing;
    }

    try {
      const sessionId = `live-${profileName}-${Date.now()}`;
      const url = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${this.apiKey}`;
      const ws = new WebSocket(url);

      const session: PrewarmedSession = {
        id: sessionId,
        ws,
        profileName,
        voice: validatedVoice,
        createdAt: Date.now(),
        isReady: false,
        systemPrompt: profileName === 'sarah'
          ? `You are Sarah, the warm, poised, fiduciary receptionist for I Will Global on (480) 331-9455.\n${getVocalStyleDirective('sarah')}`
          : `You are Erica, Executive Personal Assistant to King Amen Ra on (602) 456-9681.\n${getVocalStyleDirective('erica')}`,
      };

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          ws.close();
          reject(new Error('Prewarm socket timeout after 6000ms'));
        }, 6000);

        ws.on('open', () => {
          clearTimeout(timeout);
          const speechRes = buildGuardedSpeechConfig(profileName, { forcePrebuiltFallback });
          const setupPayload = {
            model: `models/${this.model}`,
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: speechRes.speechConfig,
            },
            systemInstruction: {
              parts: [{ text: session.systemPrompt }],
            },
          };
          assertGuardedSetupPayload(setupPayload, profileName);
          ws.send(JSON.stringify({ setup: setupPayload }));
          session.isReady = true;
          this.pool.set(key, session);
          console.log(`[PrewarmedGeminiPool] ⚡ Pre-warmed socket ready for ${profileName} (${validatedVoice}) [id=${sessionId}]`);
          resolve();
        });

        ws.on('error', (err) => {
          clearTimeout(timeout);
          session.isReady = false;
          reject(err);
        });

        ws.on('close', (code, reasonBuf) => {
          session.isReady = false;
          if (this.pool.get(key)?.id === sessionId) {
            this.pool.delete(key);
          }
          if (!forcePrebuiltFallback && isCustomVoiceNotAllowlistedClose(code, reasonBuf?.toString('utf8') || '')) {
            void this.warmSession(profileName, validatedVoice, true);
          }
        });
      });

      return session;
    } catch (err: any) {
      console.warn(`[PrewarmedGeminiPool] Prewarm failed for ${profileName}:`, err?.message || err);
      return null;
    }
  }

  /**
   * Acquire a pre-warmed connection for instantaneous zero-lag call handoff
   */
  public acquireSession(
    profileName: 'sarah' | 'erica',
    voice?: 'Vindemiatrix' | 'Despina'
  ): PrewarmedSession | null {
    const validatedVoice = assertValidVoiceName(
      voice || (profileName === 'sarah' ? SARAH_LOCKED_VOICE : ERICA_LOCKED_VOICE),
      profileName
    );
    const key = `${profileName}_${validatedVoice}`;
    const session = this.pool.get(key);

    if (session && session.isReady && session.ws.readyState === WebSocket.OPEN) {
      // Remove from pool since it's now owned by an active live call
      this.pool.delete(key);
      console.log(`[PrewarmedGeminiPool] Handed off pre-warmed socket for active call on ${profileName}!`);
      // Immediately spin up a fresh background replacement
      setTimeout(() => {
        this.warmSession(profileName, validatedVoice).catch(() => {});
      }, 500);
      return session;
    }

    // If no ready pre-warmed socket, trigger warm and return null (caller falls back to standard HTTP/WAV)
    this.warmSession(profileName, validatedVoice).catch(() => {});
    return null;
  }

  private auditAndRefreshPool(): void {
    const now = Date.now();
    for (const [key, session] of this.pool.entries()) {
      const isExpired = now - session.createdAt > this.ttlMs;
      const isDead = session.ws.readyState !== WebSocket.OPEN;
      if (isExpired || isDead) {
        console.log(`[PrewarmedGeminiPool] Cycling expired/closed socket ${session.id} (${key})...`);
        try {
          session.ws.close();
        } catch {}
        this.pool.delete(key);
        this.warmSession(session.profileName, session.voice).catch(() => {});
      }
    }
  }

  public stop(): void {
    if (this.refreshInterval) {
      clearInterval(this.refreshInterval);
      this.refreshInterval = null;
    }
    for (const session of this.pool.values()) {
      try {
        session.ws.close();
      } catch {}
    }
    this.pool.clear();
  }
}
