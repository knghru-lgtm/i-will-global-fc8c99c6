import { spawn } from 'child_process';
import type { ChildProcessWithoutNullStreams } from 'child_process';
import { EventEmitter } from 'node:events';

export interface PulseAudioBridgeOptions {
  agentId: 'sarah' | 'erica';
  callerSink?: string; // e.g. 'gv_speaker' | 'erica_speaker'
  outputSink?: string; // e.g. 'gv_mic_sink' | 'erica_mic_sink'
  virtualMicSource?: string; // e.g. 'sarah_virtual_mic' | 'erica_virtual_mic'
  targetSampleRate?: number; // 48000
}

/**
 * High-Precision 48kHz PulseAudio Bridge with 24kHz->48kHz Linear Upsampler,
 * 60ms Pre-Buffer, Monotonic hrtime.bigint() 20ms Frame Pacer, and -32 dBFS / 280ms VAD Gate.
 */
export class PulseAudioBridge extends EventEmitter {
  public underrunCount = 0;

  private readonly agentId: 'sarah' | 'erica';
  private readonly callerSink: string;
  private readonly outputSink: string;
  private readonly virtualMicSource: string;
  private readonly targetRate: number = 48000;

  // 48kHz 16-bit mono: 48,000 samples/sec * 2 bytes = 96,000 bytes/sec
  // 20ms frame = 1,920 bytes (960 samples)
  // 60ms pre-buffer = 5,760 bytes (2,880 samples)
  private readonly FRAME_BYTES = 1920;
  private readonly PRE_BUFFER_BYTES = 5760;

  private ringBuffer: Buffer = Buffer.alloc(0);
  private pacatProc: ChildProcessWithoutNullStreams | null = null;
  private parecProc: ChildProcessWithoutNullStreams | null = null;
  private pacerTimer: NodeJS.Timeout | null = null;
  private nextFrameTimeNs = 0n;

  private isActivelyPacing = false;
  private playbackDrainUntilMs = 0;
  private isRunning = false;

  // VAD & Inbound Caller Speech Gate:
  public latestCallerRmsDb = -100;
  private callerSpeechActiveSinceMs = 0;
  private lastSpeechSampleMs = 0;

  constructor(opts: PulseAudioBridgeOptions) {
    super();
    this.agentId = opts.agentId;
    this.callerSink = opts.callerSink || (opts.agentId === 'sarah' ? 'gv_speaker' : 'erica_speaker');
    this.outputSink = opts.outputSink || (opts.agentId === 'sarah' ? 'gv_mic_sink' : 'erica_mic_sink');
    this.virtualMicSource =
      opts.virtualMicSource || (opts.agentId === 'sarah' ? 'sarah_virtual_mic' : 'erica_virtual_mic');
    this.targetRate = opts.targetSampleRate || 48000;
  }

  /**
   * Linear 2x Upsampler: Converts 24kHz 16-bit mono PCM into 48kHz 16-bit mono PCM.
   * Smoothly interpolates between adjacent samples to eliminate high-frequency aliasing and clicks.
   */
  public static upsample24kTo48k(pcm24k: Buffer): Buffer {
    if (!pcm24k || pcm24k.length < 2) return Buffer.alloc(0);

    const numInSamples = Math.floor(pcm24k.length / 2);
    const numOutSamples = numInSamples * 2;
    const outBuf = Buffer.alloc(numOutSamples * 2);

    for (let i = 0; i < numInSamples; i++) {
      const s0 = pcm24k.readInt16LE(i * 2);
      const s1 = i + 1 < numInSamples ? pcm24k.readInt16LE((i + 1) * 2) : s0;

      // Sample 2*i: exact sample
      outBuf.writeInt16LE(s0, i * 4);

      // Sample 2*i + 1: linear midpoint
      const sMid = Math.max(-32768, Math.min(32767, Math.round((s0 + s1) / 2)));
      outBuf.writeInt16LE(sMid, i * 4 + 2);
    }

    return outBuf;
  }

  /**
   * Computes the RMS energy in dBFS of a 16-bit mono PCM buffer.
   */
  public static computeRmsDb(pcm16: Buffer): number {
    if (!pcm16 || pcm16.length < 2) return -100;
    const numSamples = Math.floor(pcm16.length / 2);
    let sumSq = 0;
    for (let i = 0; i < numSamples; i++) {
      const val = pcm16.readInt16LE(i * 2) / 32768.0;
      sumSq += val * val;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, numSamples));
    if (rms <= 1e-5) return -100;
    return 20 * Math.log10(rms);
  }

  /**
   * Starts the 48kHz audio pipeline, pacat playback process, and parec capture process.
   */
  public start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.flushRingBuffer();
    this.ensurePacatProc();
    this.ensureParecProc();
    this.startMonotonicPacer();
  }

  /**
   * Whether the bridge is actively playing frames or audio is currently draining out to the callers.
   */
  public isSpeaking(): boolean {
    return this.isActivelyPacing || Date.now() < this.playbackDrainUntilMs;
  }

  /**
   * Flushes the ring buffer and resets pacer state immediately (e.g. on verified caller barge-in).
   */
  public flushRingBuffer(): void {
    this.ringBuffer = Buffer.alloc(0);
    this.isActivelyPacing = false;
    this.playbackDrainUntilMs = 0;
  }

  /**
   * Enqueues incoming 24kHz or 48kHz PCM audio into the ring buffer.
   * If input is 24kHz (Gemini Live default), automatically upsamples to 48kHz.
   */
  public enqueueAudioChunk(pcm: Buffer, inputRate = 24000): void {
    if (!pcm || pcm.length === 0 || !this.isRunning) return;

    const pcm48k = inputRate === 24000 ? PulseAudioBridge.upsample24kTo48k(pcm) : pcm;
    this.ringBuffer = Buffer.concat([this.ringBuffer, pcm48k]);

    // Start pacing once 60ms pre-buffer (5,760 bytes @ 48kHz) is reached
    if (!this.isActivelyPacing && this.ringBuffer.length >= this.PRE_BUFFER_BYTES) {
      this.isActivelyPacing = true;
      this.nextFrameTimeNs = process.hrtime.bigint();
    }
  }

  /**
   * Evaluates if caller speech is genuine (> -32 dBFS sustained for >= 280ms)
   * to prevent micro-clicks and echo from triggering self-cutoffs.
   */
  public isCallerSpeechValid(): boolean {
    const now = Date.now();
    const duration = this.callerSpeechActiveSinceMs > 0 ? now - this.callerSpeechActiveSinceMs : 0;
    return duration >= 280 && this.latestCallerRmsDb > -32.0;
  }

  private startMonotonicPacer(): void {
    if (this.pacerTimer) return;
    this.nextFrameTimeNs = process.hrtime.bigint();

    this.pacerTimer = setInterval(() => {
      this.tickMonotonicPacer();
    }, 5); // Fast 5ms poll checking hrtime for zero drift
  }

  private tickMonotonicPacer(): void {
    if (!this.isRunning) return;

    const nowNs = process.hrtime.bigint();
    const FRAME_INTERVAL_NS = 20_000_000n; // 20ms in nanoseconds

    if (this.nextFrameTimeNs === 0n) {
      this.nextFrameTimeNs = nowNs;
    }

    if (nowNs < this.nextFrameTimeNs) return;

    // Advance monotonic schedule by 20ms
    this.nextFrameTimeNs += FRAME_INTERVAL_NS;

    // If drift fell behind > 40ms, resync schedule
    if (nowNs - this.nextFrameTimeNs > 40_000_000n) {
      this.nextFrameTimeNs = nowNs + FRAME_INTERVAL_NS;
    }

    if (!this.isActivelyPacing) {
      if (this.ringBuffer.length >= this.PRE_BUFFER_BYTES) {
        this.isActivelyPacing = true;
      } else {
        return;
      }
    }

    if (this.ringBuffer.length >= this.FRAME_BYTES) {
      const frame = this.ringBuffer.subarray(0, this.FRAME_BYTES);
      this.ringBuffer = this.ringBuffer.subarray(this.FRAME_BYTES);

      this.writeFrameToPulse(frame);
      this.playbackDrainUntilMs = Date.now() + 60;
    } else {
      // Buffer ran out mid-utterance: buffer underrun
      this.underrunCount++;
      this.isActivelyPacing = false; // Pause until 60ms pre-buffer accumulates again
    }
  }

  private writeFrameToPulse(frame: Buffer): void {
    if (this.pacatProc?.stdin?.writable && !this.pacatProc.stdin.destroyed) {
      try {
        this.pacatProc.stdin.write(frame);
      } catch {
        // Handled on process error
      }
    }
  }

  private ensurePacatProc(): void {
    if (process.platform !== 'linux') return;
    if (this.pacatProc && this.pacatProc.exitCode === null && !this.pacatProc.killed) return;

    try {
      this.pacatProc?.kill('SIGKILL');
    } catch {}

    const proc = spawn(
      'pacat',
      [
        '--playback',
        '-d',
        this.outputSink,
        '--rate=48000',
        '--format=s16le',
        '--channels=1',
        '--raw',
        '--latency-msec=10',
      ],
      {
        env: {
          ...process.env,
          PULSE_LATENCY_MSEC: '10',
        },
      }
    );

    proc.stdin.on('error', () => {});
    proc.on('error', () => {});
    this.pacatProc = proc;
  }

  private ensureParecProc(): void {
    if (process.platform !== 'linux') return;
    if (this.parecProc && this.parecProc.exitCode === null && !this.parecProc.killed) return;

    try {
      this.parecProc?.kill('SIGKILL');
    } catch {}

    const proc = spawn(
      'parec',
      [
        '-d',
        `${this.callerSink}.monitor`,
        '--rate=48000',
        '--format=s16le',
        '--channels=1',
        '--raw',
        '--latency-msec=20',
      ],
      {
        env: {
          ...process.env,
          PULSE_LATENCY_MSEC: '20',
        },
      }
    );

    proc.on('error', () => {});
    proc.stdout.on('error', () => {});
    proc.stdout.on('data', (chunk: Buffer) => {
      this.handleIncomingCallerPcm(chunk);
    });

    this.parecProc = proc;
  }

  private handleIncomingCallerPcm(chunk: Buffer): void {
    const rmsDb = PulseAudioBridge.computeRmsDb(chunk);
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

    this.emit('callerAudio', {
      chunk,
      rmsDb,
      isValidSpeech: this.isCallerSpeechValid(),
    });
  }

  public shutdown(): void {
    this.isRunning = false;
    if (this.pacerTimer) {
      clearInterval(this.pacerTimer);
      this.pacerTimer = null;
    }
    this.flushRingBuffer();

    try {
      this.pacatProc?.kill('SIGKILL');
    } catch {}
    this.pacatProc = null;

    try {
      this.parecProc?.kill('SIGKILL');
    } catch {}
    this.parecProc = null;
  }
}
