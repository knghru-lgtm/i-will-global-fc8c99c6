# Turnkey Custom Voice Replication (`replicatedVoiceConfig` + `/v1beta/voices` Prep)

This directory stores normalized 24kHz 16-bit mono PCM voice samples (`audio/pcm;rate=24000`) for optional custom voice replication on **Sarah (`+1 480-331-9455`)** and **Erica (`+1 602-456-9681`)**.

## 1. Recording Guidelines (10–20 Seconds)
- Record **10–20 seconds** of clean, studio-quiet speech in natural conversational cadence (no background music, echo, or clipping).
- Save the raw recording as WAV/MP3/M4A (e.g., `voices/sarah_raw.wav` or `voices/erica_raw.wav`).

## 2. Normalize to 24kHz 16-bit Mono PCM
Run the helper script:
```bash
./scripts/prepare-custom-voice.sh voices/sarah_raw.wav voices/sarah_custom_24k.pcm
./scripts/prepare-custom-voice.sh voices/erica_raw.wav voices/erica_custom_24k.pcm
```
Under the hood, it runs:
```bash
ffmpeg -y -i input.wav -ar 24000 -ac 1 -f s16le output_24k.pcm
```

## 3. Activate Custom Voice Replication
In `.env` (local and on `35.202.66.108`), flip the feature flag from `false` to `true`:
```env
SARAH_CUSTOM_VOICE_ENABLED=true
ERICA_CUSTOM_VOICE_ENABLED=true
```
Then restart PM2 (`pm2 restart sarah-daemon sarah-server --update-env`).

## 4. Zero-Puck Automatic Safety Fallback (`1007 not allowlisted`)
`src/audio/VoiceProfileGuard.ts` wires `replicatedVoiceConfig` (`mimeType: "audio/pcm;rate=24000"`) into Gemini Live setup payloads when enabled.
- If Google returns WebSocket close `1007` (`not allowlisted`) for `replicatedVoiceConfig`, `VoiceProfileGuard.ts` automatically reconnects using **ONLY**:
  - **Sarah:** `Vindemiatrix`
  - **Erica:** `Despina`
- `Puck` and all male voices are permanently banned by runtime assertion.
