#!/usr/bin/env bash
set -euo pipefail

# Normalize any 10-20s voice recording into 24kHz 16-bit signed little-endian mono PCM
# for Gemini Live replicatedVoiceConfig (audio/pcm;rate=24000).

INPUT_FILE="${1:-input.wav}"
OUTPUT_FILE="${2:-output_24k.pcm}"

if [ ! -f "$INPUT_FILE" ]; then
  echo "Usage: $0 <input.wav> <output_24k.pcm>"
  echo "Error: Input file '$INPUT_FILE' not found."
  exit 1
fi

mkdir -p "$(dirname "$OUTPUT_FILE")"
ffmpeg -y -i "$INPUT_FILE" -ar 24000 -ac 1 -f s16le "$OUTPUT_FILE"

BYTES="$(wc -c < "$OUTPUT_FILE")"
SECONDS_APPROX="$(( BYTES / 48000 ))"
echo "[prepare-custom-voice] Normalized $INPUT_FILE -> $OUTPUT_FILE (${BYTES} bytes, ~${SECONDS_APPROX}s @ 24kHz s16le mono)"
