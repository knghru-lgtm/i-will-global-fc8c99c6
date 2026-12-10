import { exec, execSync, spawn, ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import WebSocket from 'ws';
import { writeSarahState } from '../watchdog/sarah-watchdog.ts';
import {
  assertGuardedSetupPayload,
  assertStartupVoiceProfiles,
  buildGuardedSpeechConfig,
  getVocalStyleDirective,
  isCustomVoiceNotAllowlistedClose,
  SARAH_LOCKED_VOICE,
} from './VoiceProfileGuard.ts';

const execAsync = promisify(exec);

export const VOICE_PROFILE = SARAH_LOCKED_VOICE;
assertStartupVoiceProfiles();
export const CALLER_SINK = 'gv_speaker'; // Chromium outputs caller voice here (16kHz)
export const SARAH_OUT_SINK = 'gv_mic_sink'; // Gemini writes Vindemiatrix voice here (24kHz)
export const SARAH_VIRTUAL_MIC = 'sarah_virtual_mic'; // Chromium reads mic input from here
export const MIN_OPENING_SCRIPT_PCM_BYTES = 96000; // >= 2.0s of 24kHz 16-bit mono PCM audio
export const INITIAL_BARGE_IN_GUARD_MS = 6000; // 6s immunity against connection static/click barge-in

const AFTER_HOURS_CLOSED_GREETING =
  "Hi there, thank you for calling I Will Global. Our licensed advisors have stepped away for the evening, but I'm right here to get you set up for a quick complimentary phone review during business hours. Who do I have the pleasure of speaking with?";

const BUSINESS_HOURS_OPENING_GREETING =
  "Hi there, thank you for calling I Will Global! This is Sarah—who do I have the pleasure of speaking with, and how can I help you today?";

function hydrateDotEnv(): void {
  try {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    const repoRoot = path.resolve(thisDir, '..', '..');
    for (const p of [path.join(repoRoot, '.env'), path.join(repoRoot, 'server', '.env')]) {
      if (!fs.existsSync(p)) continue;
      for (const line of fs.readFileSync(p, 'utf-8').split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t.startsWith('#')) continue;
        const eq = t.indexOf('=');
        if (eq <= 0) continue;
        const k = t.slice(0, eq).trim();
        let v = t.slice(eq + 1).trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1);
        }
        if (process.env[k] === undefined) process.env[k] = v;
      }
    }
  } catch {}
}
hydrateDotEnv();

function pulseEnv(): NodeJS.ProcessEnv {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  return {
    ...process.env,
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`,
    PULSE_SINK: CALLER_SINK,
    PULSE_SOURCE: SARAH_VIRTUAL_MIC,
    PULSE_LATENCY_MSEC: '10',
  };
}

function isArizonaBusinessHoursNow(): boolean {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Phoenix',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date());
    const wk = parts.find((p) => p.type === 'weekday')?.value || '';
    const hr = Number(parts.find((p) => p.type === 'hour')?.value || 0);
    if (wk === 'Sun') return false;
    return hr >= 9 && hr < 19;
  } catch {
    return true;
  }
}

export function setupZeroLagPulseAudioTopology(): void {
  if (process.platform !== 'linux') return;
  const env = pulseEnv();
  try {
    execSync(
      'pulseaudio --check 2>/dev/null || pulseaudio -D --exit-idle-time=-1 --realtime=true --system=false --disallow-module-loading=false 2>/dev/null || true',
      { stdio: 'ignore', env }
    );

    const existingSinks = execSync('pactl list short sinks 2>/dev/null || true', { env }).toString();
    const existingSources = execSync('pactl list short sources 2>/dev/null || true', { env }).toString();
    const hasDuplicates =
      existingSinks.includes(`${CALLER_SINK}.2`) ||
      existingSinks.includes(`${SARAH_OUT_SINK}.2`) ||
      existingSources.includes(`${SARAH_VIRTUAL_MIC}.2`);
    const alreadyClean48k =
      !hasDuplicates &&
      existingSinks.includes(`\t${CALLER_SINK}\t`) &&
      existingSinks.includes(`\t${SARAH_OUT_SINK}\t`) &&
      existingSources.includes(`\t${SARAH_VIRTUAL_MIC}\t`) &&
      existingSinks.includes('48000Hz');

    if (!alreadyClean48k) {
      const existingModules = execSync('pactl list short modules', { env }).toString();
      for (const line of existingModules.split('\n')) {
        if (
          line.includes(CALLER_SINK) ||
          line.includes(SARAH_OUT_SINK) ||
          line.includes(SARAH_VIRTUAL_MIC) ||
          line.includes('virtual_speaker') ||
          line.includes('SarahCloudNullSink')
        ) {
          const modId = line.trim().split(/\s+/)[0];
          if (modId) {
            try {
              execSync(`pactl unload-module ${modId}`, { stdio: 'ignore', env });
            } catch {}
          }
        }
      }

      execSync(
        `pactl load-module module-null-sink sink_name=${CALLER_SINK} rate=48000 channels=1 format=s16le sink_properties=device.description="Caller_From_GoogleVoice"`,
        { env }
      );
      execSync(
        `pactl load-module module-null-sink sink_name=${SARAH_OUT_SINK} rate=48000 channels=1 format=s16le sink_properties=device.description="Sarah_Vindemiatrix_Output"`,
        { env }
      );
      execSync(
        `pactl load-module module-remap-source master=${SARAH_OUT_SINK}.monitor source_name=${SARAH_VIRTUAL_MIC} rate=48000 channels=1 format=s16le source_properties=device.description="Sarah_Virtual_Mic"`,
        { env }
      );
    }

    execSync(`pactl set-sink-mute ${CALLER_SINK} 0 && pactl set-sink-volume ${CALLER_SINK} 65536`, {
      env,
    });
    execSync(
      `pactl set-sink-mute ${SARAH_OUT_SINK} 0 && pactl set-sink-volume ${SARAH_OUT_SINK} 65536`,
      { env }
    );
    execSync(
      `pactl set-source-mute ${SARAH_VIRTUAL_MIC} 0 && pactl set-source-volume ${SARAH_VIRTUAL_MIC} 65536`,
      { env }
    );

    execSync(`pactl set-default-sink ${CALLER_SINK}`, { env });
    execSync(`pactl set-default-source ${SARAH_VIRTUAL_MIC}`, { env });
    process.env.PULSE_SINK = CALLER_SINK;
    process.env.PULSE_SOURCE = SARAH_VIRTUAL_MIC;
    process.env.PULSE_LATENCY_MSEC = '10';

    console.log(
      `[PulseAudio] 48kHz Zero-lag topology locked: ${CALLER_SINK}.monitor <-> ${SARAH_VIRTUAL_MIC} (${VOICE_PROFILE})`
    );
  } catch (err: any) {
    console.error('[PulseAudio Setup Error]', err.message);
  }
}

let lastPulseBindAtMs = 0;
let pulseBindInFlight = false;

export function enforceChromiumPulseBinding(forceImmediate = false): void {
  if (process.platform !== 'linux') return;
  const now = Date.now();
  if (!forceImmediate && (pulseBindInFlight || now - lastPulseBindAtMs < 3000)) return;
  lastPulseBindAtMs = now;
  pulseBindInFlight = true;

  const env = pulseEnv();
  void (async () => {
    try {
      const { stdout: sinkInputsRaw } = await execAsync('pactl list sink-inputs', { env });
      for (const blk of sinkInputsRaw.split(/Sink Input #/)) {
        const idMatch = blk.match(/^(\d+)/);
        if (!idMatch) continue;
        if (/pacat|parec|PulseAudio Volume Control/i.test(blk)) continue;
        await execAsync(`pactl move-sink-input ${idMatch[1]} ${CALLER_SINK}`, { env }).catch(() => {});
      }

      const { stdout: sourceOutputsRaw } = await execAsync('pactl list source-outputs', { env });
      for (const blk of sourceOutputsRaw.split(/Source Output #/)) {
        const idMatch = blk.match(/^(\d+)/);
        if (!idMatch) continue;
        if (/pacat|parec|PulseAudio Volume Control/i.test(blk)) continue;
        await execAsync(`pactl move-source-output ${idMatch[1]} ${SARAH_VIRTUAL_MIC}`, {
          env,
        }).catch(() => {});
      }
    } catch {
    } finally {
      pulseBindInFlight = false;
    }
  })();
}

export class GeminiVindemiatrixCallBridge {
  private ws: WebSocket | null = null;
  private parecProc: ChildProcessWithoutNullStreams | null = null;
  private pacatProc: ChildProcessWithoutNullStreams | null = null;
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private drainTimer: NodeJS.Timeout | null = null;
  private firstByteWatchdogTimer: NodeJS.Timeout | null = null;
  private pacerTimer: NodeJS.Timeout | null = null;

  private isRunning = false;
  private isSpeaking = false;
  private playbackDrainUntilMs = 0;
  private callStartedAtMs = 0;
  private pcmBytesSentToMic = 0;
  private scriptCompleted = false;
  private openingTurnFinished = false;
  private sessionResumptionHandle: string | null = null;
  private forcePrebuiltFallback = false;
  private reconnectAttempts = 0;
  private lastTelemetryFlushMs = 0;
  private onEndCallRequest?: () => void;

  // DSP Audio QA & Jitter Buffer State:
  private jitterBuffer: Buffer = Buffer.alloc(0);
  private isPacing = false;
  private dspUnderrunCount = 0;
  private latestCallerRmsDb = -100;
  private callerSpeechActiveSinceMs = 0;
  private lastSpeechSampleMs = 0;
  private turnCompleteReceived = false;

  constructor(opts?: { onEndCallRequest?: () => void }) {
    this.onEndCallRequest = opts?.onEndCallRequest;
  }

  public getBridgeStatus(): {
    isRunning: boolean;
    isSpeaking: boolean;
    pcmBytesSentToMic: number;
    scriptCompleted: boolean;
    parecAlive: boolean;
    dspUnderrunCount: number;
    latestCallerRmsDb: number;
  } {
    return {
      isRunning: this.isRunning,
      isSpeaking: this.isSpeaking || Date.now() < this.playbackDrainUntilMs,
      pcmBytesSentToMic: this.pcmBytesSentToMic,
      scriptCompleted: this.scriptCompleted,
      parecAlive: Boolean(this.parecProc && this.parecProc.exitCode === null && !this.parecProc.killed),
      dspUnderrunCount: this.dspUnderrunCount,
      latestCallerRmsDb: this.latestCallerRmsDb,
    };
  }

  private ensurePacatPlayback(forceFlush = false): void {
    if (
      this.pacatProc &&
      this.pacatProc.exitCode === null &&
      this.pacatProc.stdin.writable &&
      !this.pacatProc.stdin.destroyed &&
      !forceFlush
    ) {
      return;
    }
    try {
      this.pacatProc?.kill('SIGKILL');
    } catch {}
    const proc = spawn(
      'pacat',
      [
        '--playback',
        '-d',
        SARAH_OUT_SINK,
        '--rate=24000',
        '--format=s16le',
        '--channels=1',
        '--raw',
        '--latency-msec=10',
      ],
      { env: pulseEnv() }
    );
    // CRITICAL: Suppress EPIPE on pacat stdin so closing audio pipe never crashes sarah-daemon!
    proc.stdin.on('error', () => {});
    proc.on('error', () => {});
    this.pacatProc = proc;
  }

  private startPacerTimer(): void {
    if (this.pacerTimer) return;
    this.pacerTimer = setInterval(() => {
      this.tickPacer();
    }, 20);
  }

  private stopPacerTimer(): void {
    if (this.pacerTimer) {
      clearInterval(this.pacerTimer);
      this.pacerTimer = null;
    }
    this.isPacing = false;
  }

  private tickPacer(): void {
    if (!this.isRunning) {
      this.stopPacerTimer();
      return;
    }

    this.ensurePacatPlayback();

    // 20ms of 24kHz 16-bit mono PCM = 960 bytes
    const FRAME_BYTES = 960;
    const PRE_ROLL_BYTES = 2880; // 60ms

    if (!this.isPacing) {
      if (this.jitterBuffer.length >= PRE_ROLL_BYTES) {
        this.isPacing = true;
      } else {
        return;
      }
    }

    if (this.jitterBuffer.length >= FRAME_BYTES) {
      const frame = this.jitterBuffer.subarray(0, FRAME_BYTES);
      this.jitterBuffer = this.jitterBuffer.subarray(FRAME_BYTES);

      try {
        if (this.pacatProc?.stdin.writable && !this.pacatProc.stdin.destroyed) {
          this.pacatProc.stdin.write(frame);
        }
      } catch {}

      this.pcmBytesSentToMic += FRAME_BYTES;
      this.isSpeaking = true;
      this.playbackDrainUntilMs = Date.now() + 60;

      if (this.pcmBytesSentToMic >= MIN_OPENING_SCRIPT_PCM_BYTES && !this.scriptCompleted) {
        this.scriptCompleted = true;
      }
    } else {
      if (this.turnCompleteReceived) {
        if (this.jitterBuffer.length > 0) {
          const rem = Buffer.alloc(FRAME_BYTES);
          this.jitterBuffer.copy(rem, 0);
          this.jitterBuffer = Buffer.alloc(0);
          try {
            if (this.pacatProc?.stdin.writable && !this.pacatProc.stdin.destroyed) {
              this.pacatProc.stdin.write(rem);
            }
          } catch {}
          this.pcmBytesSentToMic += FRAME_BYTES;
        }
        this.stopPacerTimer();
        this.isSpeaking = false;
        this.turnCompleteReceived = false;
      } else {
        // Jitter buffer underrun: turn is not finished, but buffer is temporarily dry
        this.dspUnderrunCount++;
        this.isPacing = false; // Pause pacing until buffer re-accumulates 60ms
      }
    }

    const now = Date.now();
    if (now - this.lastTelemetryFlushMs > 400 || this.scriptCompleted) {
      this.lastTelemetryFlushMs = now;
      writeSarahState({
        voiceProfile: VOICE_PROFILE,
        sarahVoiceStreamActive: true,
        voiceSessionState: this.isSpeaking ? 'ACTIVE_SPEAKING' : 'ACTIVE_LISTENING',
        pcmBytesSentToMic: this.pcmBytesSentToMic,
        scriptCompleted: this.scriptCompleted,
      });
    }
  }

  private applyWarmStudioDsp(pcm: Buffer, isTurnStart: boolean): Buffer {
    // Gentle broadcast warmth + soft-limiter (-1.5 dBFS) + 4ms de-click fade-in at turn start
    const out = Buffer.from(pcm);
    const totalSamples = Math.floor(out.length / 2);
    const fadeSamples = isTurnStart ? Math.min(totalSamples, 96) : 0; // 4ms @ 24kHz
    const gain = 0.92;
    for (let i = 0; i < totalSamples; i++) {
      let s = (out.readInt16LE(i * 2) / 32768.0) * gain;
      // Soft tanh saturation for warm studio microphone character without harsh digital clipping
      s = Math.tanh(s * 1.08) / Math.tanh(1.08);
      if (fadeSamples > 0 && i < fadeSamples) {
        s *= i / fadeSamples;
      }
      const clamped = Math.max(-32767, Math.min(32767, Math.round(s * 32767)));
      out.writeInt16LE(clamped, i * 2);
    }
    return out;
  }

  private writePcmToSarahMic(pcm: Buffer): void {
    if (!pcm || pcm.length === 0 || !this.isRunning) return;
    const isTurnStart = !this.isSpeaking && this.jitterBuffer.length === 0;
    const warmPcm = this.applyWarmStudioDsp(pcm, isTurnStart);
    this.jitterBuffer = Buffer.concat([this.jitterBuffer, warmPcm]);
    this.ensurePacatPlayback();

    // 60ms continuous jitter buffer (2880 bytes)
    if (this.jitterBuffer.length >= 2880 && !this.isPacing) {
      this.isPacing = true;
      this.startPacerTimer();
    }
  }

  private flushPlaybackBuffer(): void {
    this.jitterBuffer = Buffer.alloc(0);
    this.stopPacerTimer();
    this.isSpeaking = false;
    this.turnCompleteReceived = false;
    this.playbackDrainUntilMs = 0;
    try {
      this.pacatProc?.kill('SIGKILL');
    } catch {}
    this.pacatProc = null;
    this.ensurePacatPlayback();
  }

  private ensureParecCapture(): void {
    if (this.parecProc && this.parecProc.exitCode === null && !this.parecProc.killed) return;
    // NOTE: Ubuntu PulseAudio 17 parec does NOT accept --fragsize; use --latency-msec=20 only!
    const proc = spawn(
      'parec',
      [
        '-d',
        `${CALLER_SINK}.monitor`,
        '--rate=16000',
        '--format=s16le',
        '--channels=1',
        '--raw',
        '--latency-msec=20',
      ],
      { env: pulseEnv() }
    );
    proc.on('error', () => {});
    proc.stdout.on('error', () => {});
    proc.stderr.on('data', () => {});

    proc.stdout.on('data', (pcmChunk: Buffer) => {
      if (!this.isRunning || this.ws?.readyState !== WebSocket.OPEN) return;

      // Compute RMS dBFS of incoming 16kHz caller audio
      let sumSq = 0;
      const numSamples = Math.floor(pcmChunk.length / 2);
      for (let i = 0; i < numSamples; i++) {
        const val = pcmChunk.readInt16LE(i * 2) / 32768.0;
        sumSq += val * val;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, numSamples));
      const rmsDb = rms <= 1e-5 ? -100 : 20 * Math.log10(rms);
      this.latestCallerRmsDb = rmsDb;

      const now = Date.now();
      if (rmsDb > -32.0) {
        if (this.callerSpeechActiveSinceMs === 0) {
          this.callerSpeechActiveSinceMs = now;
        }
      } else {
        if (this.callerSpeechActiveSinceMs > 0 && now - this.lastSpeechSampleMs > 150) {
          this.callerSpeechActiveSinceMs = 0;
        }
      }
      this.lastSpeechSampleMs = now;

      // 6-SECOND INITIAL BARGE-IN GUARD: Gate line static / connection clicks to silence while Sarah delivers her opening greeting
      const inOpeningImmunityWindow =
        Date.now() - this.callStartedAtMs < INITIAL_BARGE_IN_GUARD_MS && !this.openingTurnFinished;
      const outboundPcm = inOpeningImmunityWindow ? Buffer.alloc(pcmChunk.length) : pcmChunk;

      try {
        this.ws.send(
          JSON.stringify({
            realtimeInput: {
              audio: {
                mimeType: 'audio/pcm;rate=16000',
                data: outboundPcm.toString('base64'),
              },
            },
          })
        );
      } catch {}
    });

    this.parecProc = proc;
  }

  private async waitForPlaybackDrain(maxWaitMs = 5000): Promise<void> {
    const remainingMs = this.playbackDrainUntilMs - Date.now();
    if (remainingMs > 0) {
      await new Promise((r) => setTimeout(r, Math.min(maxWaitMs, remainingMs + 250)));
    }
    this.isSpeaking = false;
  }

  private async playNeuralTtsToSarahMic(text: string): Promise<void> {
    if (!this.isRunning) return;
    try {
      const res = await fetch('http://127.0.0.1:4000/api/sarah/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice: VOICE_PROFILE }),
      });
      if (!res.ok) return;
      const data: any = await res.json();
      if (!data?.audio_base64 || !this.isRunning) return;
      const audioBuf = Buffer.from(data.audio_base64, 'base64');

      await new Promise<void>((resolve) => {
        const ff = spawn(
          'ffmpeg',
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-i',
            'pipe:0',
            '-f',
            's16le',
            '-ar',
            '24000',
            '-ac',
            '1',
            'pipe:1',
          ],
          { env: pulseEnv() }
        );
        ff.stdin.on('error', () => {});
        ff.stdout.on('error', () => {});
        ff.on('error', () => resolve());
        ff.stdout.on('data', (pcm: Buffer) => {
          this.writePcmToSarahMic(pcm);
        });
        ff.on('close', () => resolve());
        try {
          ff.stdin.write(audioBuf);
          ff.stdin.end();
        } catch {
          resolve();
        }
      });
      await this.waitForPlaybackDrain(10000);
    } catch (err: any) {
      console.error('[Sarah Pulse TTS Fallback Error]', err?.message || err);
    }
  }

  private connectGeminiLiveSession(systemInstruction: string, isReconnect: boolean): void {
    if (!this.isRunning) return;

    const apiKey =
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_GENAI_API_KEY ||
      process.env.GOOGLE_API_KEY;
    if (!apiKey) {
      console.error(
        `[Gemini Live ${VOICE_PROFILE}] Missing GEMINI_API_KEY — using local neural bridge`
      );
      void this.playNeuralTtsToSarahMic(BUSINESS_HOURS_OPENING_GREETING);
      return;
    }

    let setupCompleted = false;
    let receivedLiveAudioThisSocket = false;
    const liveModel = process.env.GEMINI_LIVE_MODEL || 'models/gemini-3.8-live';
    const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`;
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
    this.keepAliveTimer = setInterval(() => {
      if (this.isRunning && ws.readyState === WebSocket.OPEN) {
        try {
          ws.ping();
        } catch {}
      }
    }, 15000);

    ws.on('open', () => {
      const speechRes = buildGuardedSpeechConfig('sarah', {
        forcePrebuiltFallback: this.forcePrebuiltFallback,
      });
      console.log(
        `[Gemini Live ${VOICE_PROFILE}] ${isReconnect ? 'Resumed' : 'Connected'} (${liveModel}). Streaming 24kHz ${speechRes.usingCustomVoice ? 'Custom Replicated Voice' : speechRes.lockedFallbackVoice} audio...`
      );

      const styledSystemInstruction = `${systemInstruction}\n\n${getVocalStyleDirective('sarah')}`;

      const setupPayload: Record<string, any> = {
        model: liveModel,
        generationConfig: {
          responseModalities: ['AUDIO'],
          temperature: 0.78,
          speechConfig: speechRes.speechConfig,
        },
        realtimeInputConfig: {
          automaticActivityDetection: {
            startOfSpeechSensitivity: 'START_SENSITIVITY_LOW',
            endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
            prefixPaddingMs: 220,
            silenceDurationMs: 650,
          },
        },
        systemInstruction: {
          parts: [{ text: styledSystemInstruction }],
        },
        sessionResumption: this.sessionResumptionHandle
          ? { handle: this.sessionResumptionHandle }
          : {},
      };

      // Hard zero-Puck WebSocket assertion before sending setup frame
      assertGuardedSetupPayload(setupPayload, 'sarah');
      ws.send(JSON.stringify({ setup: setupPayload }));
    });

    ws.on('message', (raw: WebSocket.RawData) => {
      try {
        const msg = JSON.parse(raw.toString());

        if (msg?.sessionResumptionUpdate?.newHandle) {
          this.sessionResumptionHandle = String(msg.sessionResumptionUpdate.newHandle);
        }

        if (msg?.setupComplete && !setupCompleted) {
          setupCompleted = true;
          this.reconnectAttempts = 0;

          if (!isReconnect && this.pcmBytesSentToMic === 0) {
            const initialGreetingInstruction = isArizonaBusinessHoursNow()
              ? 'The caller just connected to (480) 331-9455. Deliver your complete, warm, unhurried Sarah reception greeting for I Will Global Insurance and Financial Services right now, ask for their name and how you can assist them today, offer to set up a telephone appointment, and stay attentively on the line—never hang up before asking to set up a telephone appointment and saying "Have a nice day, goodbye!" after they respond.'
              : 'The caller just connected to (480) 331-9455. Our advisors are currently offline for the evening. Deliver your warm, unhurried after-hours greeting letting them know our advisors are offline for the evening, and immediately ask to set up a telephone appointment during our regular business hours (Monday through Friday from 8 AM to 5 PM Arizona time, offering two specific slots such as 10:00 AM or 2:00 PM). Ask for their full name and callback number, stay attentively on the line to book their telephone appointment, and NEVER hang up before asking to set up the telephone appointment, confirming next steps, and saying "Have a nice day, goodbye!" after they respond.';

            ws.send(
              JSON.stringify({
                clientContent: {
                  turns: [
                    {
                      role: 'user',
                      parts: [
                        {
                          text: initialGreetingInstruction,
                        },
                      ],
                    },
                  ],
                  turnComplete: true,
                },
              })
            );
          } else if (isReconnect && !this.scriptCompleted) {
            ws.send(
              JSON.stringify({
                clientContent: {
                  turns: [
                    {
                      role: 'user',
                      parts: [
                        {
                          text: 'Continue the live reception call smoothly as Sarah without repeating yourself unnecessarily, asking how you may assist the caller today.',
                        },
                      ],
                    },
                  ],
                  turnComplete: true,
                },
              })
            );
          }

          this.ensureParecCapture();
          return;
        }

        if (msg?.serverContent?.interrupted) {
          const elapsedMs = Date.now() - this.callStartedAtMs;
          if (elapsedMs < INITIAL_BARGE_IN_GUARD_MS || !this.scriptCompleted) {
            return;
          }
          const callerSpeakingDuration =
            this.callerSpeechActiveSinceMs > 0 ? Date.now() - this.callerSpeechActiveSinceMs : 0;
          if (callerSpeakingDuration < 280 || this.latestCallerRmsDb <= -32.0) {
            // Echo, line click, or micro-interruption: ignore! Sarah continues speaking!
            return;
          }
          // Valid human caller barge-in:
          this.flushPlaybackBuffer();
          return;
        }

        const parts = msg?.serverContent?.modelTurn?.parts || [];
        for (const part of parts) {
          const b64Audio = part?.inlineData?.data;
          if (b64Audio) {
            receivedLiveAudioThisSocket = true;
            this.writePcmToSarahMic(Buffer.from(b64Audio, 'base64'));
          }
        }

        if (msg?.serverContent?.turnComplete) {
          this.openingTurnFinished = true;
          this.turnCompleteReceived = true;
          if (!this.isPacing && this.jitterBuffer.length > 0) {
            this.isPacing = true;
            this.startPacerTimer();
          }
          if (this.pcmBytesSentToMic >= MIN_OPENING_SCRIPT_PCM_BYTES) {
            this.scriptCompleted = true;
            writeSarahState({
              scriptCompleted: true,
              pcmBytesSentToMic: this.pcmBytesSentToMic,
            });
          }
        }
      } catch {}
    });

    ws.on('close', (code, reasonBuf) => {
      const reason = reasonBuf?.toString('utf8') || '';
      if (!this.isRunning || this.ws !== ws) return;

      console.warn(
        `[Gemini Live ${VOICE_PROFILE}] WebSocket closed mid-call (code=${code}, reason=${reason.slice(0, 100)}, pcmBytes=${this.pcmBytesSentToMic})`
      );

      // Custom voice 1007 not allowlisted -> fall back ONLY to Vindemiatrix (NEVER Puck)
      if (!this.forcePrebuiltFallback && isCustomVoiceNotAllowlistedClose(code, reason)) {
        console.warn(
          `[Gemini Live ${VOICE_PROFILE}] Custom replicatedVoiceConfig not allowlisted (${code}) — falling back strictly to ${VOICE_PROFILE}.`
        );
        this.forcePrebuiltFallback = true;
        this.connectGeminiLiveSession(systemInstruction, true);
        return;
      }

      if (
        !receivedLiveAudioThisSocket &&
        this.pcmBytesSentToMic === 0 &&
        (code === 1011 || code === 1008) &&
        /credit|quota|billing|not found/i.test(reason)
      ) {
        this.ws = null;
        void this.playNeuralTtsToSarahMic(BUSINESS_HOURS_OPENING_GREETING);
        return;
      }

      if (this.isRunning && code !== 1000 && this.reconnectAttempts < 6) {
        this.reconnectAttempts += 1;
        const backoffMs = Math.min(1500, 300 * this.reconnectAttempts);
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => {
          this.connectGeminiLiveSession(systemInstruction, true);
        }, backoffMs);
      }
    });

    ws.on('error', (err) => {
      console.error(`[Gemini Live ${VOICE_PROFILE} Error]`, err.message);
    });
  }

  public startCallBridge(systemInstruction: string): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.isSpeaking = false;
    this.playbackDrainUntilMs = 0;
    this.callStartedAtMs = Date.now();
    this.pcmBytesSentToMic = 0;
    this.scriptCompleted = false;
    this.openingTurnFinished = false;
    this.sessionResumptionHandle = null;
    this.reconnectAttempts = 0;

    enforceChromiumPulseBinding(true);
    setTimeout(() => {
      if (this.isRunning) enforceChromiumPulseBinding(true);
    }, 1200);

    this.ensurePacatPlayback(true);
    writeSarahState({
      voiceProfile: VOICE_PROFILE,
      sarahVoiceStreamActive: true,
      voiceSessionState: 'ACTIVE_SPEAKING',
      pcmBytesSentToMic: 0,
      scriptCompleted: false,
    });

    const isBiz = isArizonaBusinessHoursNow();
    console.log(
      `[Sarah Bridge] Incoming call starting on line (480) 331-9455 (${isBiz ? 'Business Hours Mon–Sat 9AM–7PM MST' : 'After-Hours Appointment Booking'}). Connecting Gemini Live 24kHz Vindemiatrix session...`
    );

    this.connectGeminiLiveSession(systemInstruction, false);

    // 3.2-SECOND ZERO-DEAD-AIR FIRST-BYTE GUARANTEE:
    // If Gemini Live has not emitted its first audio chunk within 3,200ms, immediately speak Sarah's opening greeting via neural TTS while keeping the live session open!
    if (this.firstByteWatchdogTimer) clearTimeout(this.firstByteWatchdogTimer);
    this.firstByteWatchdogTimer = setTimeout(() => {
      if (this.isRunning && this.pcmBytesSentToMic === 0) {
        console.warn(
          `[Gemini Live ${VOICE_PROFILE}] First audio byte >3.2s — injecting immediate zero-dead-air neural greeting while keeping live session active!`
        );
        const greeting = isArizonaBusinessHoursNow()
          ? BUSINESS_HOURS_OPENING_GREETING
          : AFTER_HOURS_CLOSED_GREETING;
        void this.playNeuralTtsToSarahMic(greeting);
      }
    }, 3200);
  }

  public stopCallBridge(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.stopPacerTimer();
    this.jitterBuffer = Buffer.alloc(0);
    console.log(
      `[Gemini Live ${VOICE_PROFILE}] Call ended (pcmBytesSentToMic=${this.pcmBytesSentToMic}, scriptCompleted=${this.scriptCompleted}, underruns=${this.dspUnderrunCount}). Draining & closing audio streams.`
    );

    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
    if (this.firstByteWatchdogTimer) {
      clearTimeout(this.firstByteWatchdogTimer);
      this.firstByteWatchdogTimer = null;
    }

    try {
      this.parecProc?.kill('SIGKILL');
    } catch {}
    this.parecProc = null;

    try {
      this.ws?.close(1000, 'call_ended');
    } catch {}
    this.ws = null;

    const pacatRef = this.pacatProc;
    this.pacatProc = null;
    const drainDelayMs = Math.max(0, Math.min(2500, this.playbackDrainUntilMs - Date.now() + 150));
    this.isSpeaking = false;
    this.playbackDrainUntilMs = 0;

    if (pacatRef) {
      try {
        pacatRef.stdin.end();
      } catch {}
      setTimeout(() => {
        try {
          pacatRef.kill('SIGKILL');
        } catch {}
      }, drainDelayMs + 100);
    }

    writeSarahState({
      voiceProfile: VOICE_PROFILE,
      sarahVoiceStreamActive: false,
      voiceSessionState: 'IDLE',
      pcmBytesSentToMic: this.pcmBytesSentToMic,
      scriptCompleted: this.scriptCompleted,
    });
  }
}

export { PulseAudioBridge, type PulseAudioBridgeOptions } from './PulseAudioBridge.ts';
