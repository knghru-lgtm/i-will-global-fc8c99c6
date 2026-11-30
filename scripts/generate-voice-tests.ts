/**
 * Generate Local 24kHz 16-bit Mono RIFF WAV Audition Clips
 *   - Sarah (+1 480-331-9455): Vindemiatrix -> ./voice-samples/sarah_vindemiatrix_test.wav
 *   - Erica (+1 602-456-9681): Despina      -> ./voice-samples/erica_despina_test.wav
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import {
  assertStartupVoiceProfiles,
  assertValidVoiceName,
  ERICA_LOCKED_VOICE,
  SARAH_LOCKED_VOICE,
} from '../src/audio/VoiceProfileGuard.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const OUTPUT_DIR = path.join(REPO_ROOT, 'voice-samples');

function loadDotEnv(): void {
  for (const envPath of [path.join(REPO_ROOT, '.env'), path.join(REPO_ROOT, 'server', '.env')]) {
    if (!fs.existsSync(envPath)) continue;
    for (const line of fs.readFileSync(envPath, 'utf-8').split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const eq = t.indexOf('=');
      if (eq <= 0) continue;
      const k = t.slice(0, eq).trim();
      let v = t.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (!process.env[k]) process.env[k] = v;
    }
  }
}

function wrapPcmAsRiffWav(pcm: Buffer, sampleRate = 24000, channels = 1, bitsPerSample = 16): Buffer {
  if (pcm.length >= 4 && pcm.subarray(0, 4).toString('ascii') === 'RIFF') {
    return pcm;
  }
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function generateWavSample(
  ai: GoogleGenAI,
  role: 'sarah' | 'erica',
  voiceName: 'Vindemiatrix' | 'Despina',
  prompt: string,
  filename: string
): Promise<{ filePath: string; bytes: number }> {
  const locked = assertValidVoiceName(voiceName, role);
  const model = 'gemini-2.5-flash-preview-tts';
  console.log(`[Voice Test] Generating ${filename} via ${model} (voice=${locked})...`);

  const response = await ai.models.generateContent({
    model,
    contents: [{ parts: [{ text: prompt }] }],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: locked,
          },
        },
      },
    },
  });

  const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  if (!inlineData?.data) {
    throw new Error(`No audio data returned from ${model} for ${role} (${locked})`);
  }

  const rawBuf = Buffer.from(inlineData.data, 'base64');
  const wavBuf = wrapPcmAsRiffWav(rawBuf, 24000, 1, 16);
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const filePath = path.join(OUTPUT_DIR, filename);
  fs.writeFileSync(filePath, wavBuf);

  const stat = fs.statSync(filePath);
  if (stat.size <= 100 * 1024) {
    throw new Error(`Generated WAV ${filePath} is too small (${stat.size} bytes <= 100KB)`);
  }
  console.log(`[Voice Test] Wrote ${filePath} (${(stat.size / 1024).toFixed(1)} KB, 24kHz 16-bit mono RIFF WAV)`);
  return { filePath, bytes: stat.size };
}

async function main(): Promise<void> {
  loadDotEnv();
  assertStartupVoiceProfiles();

  const apiKey = String(
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_GENAI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    ''
  ).trim();
  if (!apiKey) {
    throw new Error('Missing GEMINI_API_KEY / GOOGLE_GENAI_API_KEY in environment or .env');
  }

  const ai = new GoogleGenAI({ apiKey });

  const sarahPrompt =
    'Speak in a gentle, warm, unhurried feminine cadence: Thank you for calling I Will Global Insurance and Financial Services, this is Sarah speaking. Whom do I have the pleasure of speaking with, and how may I help you today? Whether you are reviewing Medicare, life insurance, or retirement protection, I would be delighted to set up a dedicated telephone appointment with our advisors during regular business hours.';

  const ericaPrompt =
    'Speak in a smooth, poised, articulate feminine executive-assistant cadence: Thank you for calling the executive office of King Amen Ra. This is Erica, his personal assistant. How are you doing today, and how may I assist you? I can coordinate directly with King Amen Ra, check his open availability windows, or schedule your priority follow-up right now.';

  const [sarah, erica] = await Promise.all([
    generateWavSample(ai, 'sarah', SARAH_LOCKED_VOICE, sarahPrompt, 'sarah_vindemiatrix_test.wav'),
    generateWavSample(ai, 'erica', ERICA_LOCKED_VOICE, ericaPrompt, 'erica_despina_test.wav'),
  ]);

  console.log('\n=== AUDITION WAV VERIFICATION ===');
  console.log(JSON.stringify({ sarah, erica }, null, 2));
}

main().catch((err) => {
  console.error('[Voice Test Fatal Error]', err?.message || err);
  process.exit(1);
});
