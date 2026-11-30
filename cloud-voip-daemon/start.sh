#!/bin/sh
set -e

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_DIR="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)"
TARGET_DISPLAY="${DISPLAY:-:99}"
DISP_NUM="${TARGET_DISPLAY#:}"

if [ -n "$CHROME_USER_DATA_DIR" ]; then
  PROFILE_DIR="$CHROME_USER_DATA_DIR"
elif [ -d "/home/king" ]; then
  PROFILE_DIR="/home/king/.sarah-chrome-profile"
else
  PROFILE_DIR="$REPO_DIR/server/data/chrome-gv-profile"
fi

mkdir -p "$PROFILE_DIR"

# 1. Reap rogue processes for THIS profile & display
pkill -9 -f "$PROFILE_DIR" 2>/dev/null || true
pkill -f "Xvfb $TARGET_DISPLAY" 2>/dev/null || true
rm -f "/tmp/.X${DISP_NUM}-lock" "/tmp/.X11-unix/X${DISP_NUM}" "/tmp/sarah-browser-${DISP_NUM}.pid"
rm -rf "$PROFILE_DIR"/Singleton* 2>/dev/null || true
rm -rf "$PROFILE_DIR/Default/Service Worker" "$PROFILE_DIR/Default/Extensions/kcnhkahnjcbndmmehfkdnkjomaanaooo" "$REPO_DIR/google-voice-extension" 2>/dev/null || true

# 2. Ultra-low-latency 20ms mono 48kHz PulseAudio virtual bridge isolated per line (Sarah vs Erica)
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export PULSE_LATENCY_MSEC=20
unset DBUS_SESSION_BUS_ADDRESS
if [ "$GOOGLE_VOICE_NUMBER" = "+16024569681" ] || echo "$PROFILE_DIR" | grep -qi "erica"; then
  export PULSE_SINK=erica_speaker
  export PULSE_SOURCE=erica_virtual_mic
  if command -v pulseaudio >/dev/null 2>&1; then
    pulseaudio --check 2>/dev/null || pulseaudio --start --exit-idle-time=-1 >/dev/null 2>&1 || true
    pactl list short sinks 2>/dev/null | grep -q "erica_speaker" || pactl load-module module-null-sink sink_name=erica_speaker rate=48000 channels=1 2>/dev/null || true
    pactl list short sinks 2>/dev/null | grep -q "erica_mic_sink" || pactl load-module module-null-sink sink_name=erica_mic_sink rate=48000 channels=1 2>/dev/null || true
    pactl list short sources 2>/dev/null | grep -q "erica_virtual_mic" || pactl load-module module-remap-source master=erica_mic_sink.monitor source_name=erica_virtual_mic rate=48000 channels=1 2>/dev/null || true
    pactl set-sink-mute erica_speaker 0 2>/dev/null || true
    pactl set-sink-mute erica_mic_sink 0 2>/dev/null || true
    pactl set-source-mute erica_virtual_mic 0 2>/dev/null || true
  fi
else
  export PULSE_SINK=gv_speaker
  export PULSE_SOURCE=sarah_virtual_mic
  if command -v pulseaudio >/dev/null 2>&1; then
    pulseaudio --check 2>/dev/null || pulseaudio --start --exit-idle-time=-1 >/dev/null 2>&1 || true
    pactl list short sinks 2>/dev/null | grep -q "gv_speaker" || pactl load-module module-null-sink sink_name=gv_speaker rate=48000 channels=1 2>/dev/null || true
    pactl list short sinks 2>/dev/null | grep -q "gv_mic_sink" || pactl load-module module-null-sink sink_name=gv_mic_sink rate=48000 channels=1 2>/dev/null || true
    pactl list short sources 2>/dev/null | grep -q "sarah_virtual_mic" || pactl load-module module-remap-source master=gv_mic_sink.monitor source_name=sarah_virtual_mic rate=48000 channels=1 2>/dev/null || true
    pactl set-default-sink gv_speaker 2>/dev/null || true
    pactl set-default-source sarah_virtual_mic 2>/dev/null || true
    pactl set-sink-mute gv_speaker 0 2>/dev/null || true
    pactl set-sink-mute gv_mic_sink 0 2>/dev/null || true
    pactl set-source-mute sarah_virtual_mic 0 2>/dev/null || true
  fi
fi

# 3. Full 1280x960x24 Xvfb display on target display
if command -v Xvfb >/dev/null 2>&1; then
  Xvfb "$TARGET_DISPLAY" -screen 0 1280x960x24 -nolisten tcp -ac -noreset >/dev/null 2>&1 &
  sleep 0.6
  export DISPLAY="$TARGET_DISPLAY"
fi

if [ -f /usr/local/bin/sarah-chrome ]; then
  chmod +x /usr/local/bin/sarah-chrome 2>/dev/null || true
  export CHROME_PATH=/usr/local/bin/sarah-chrome
  export PUPPETEER_EXECUTABLE_PATH=/usr/local/bin/sarah-chrome
elif [ -x /usr/bin/google-chrome ]; then
  export CHROME_PATH=/usr/bin/google-chrome
  export PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome
elif [ -x /usr/bin/google-chrome-stable ]; then
  export CHROME_PATH=/usr/bin/google-chrome-stable
  export PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome-stable
elif [ -x /usr/bin/chromium ]; then
  export CHROME_PATH=/usr/bin/chromium
  export PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
elif [ -x /usr/bin/chromium-browser ]; then
  export CHROME_PATH=/usr/bin/chromium-browser
  export PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-browser
fi

export CHROME_USER_DATA_DIR="$PROFILE_DIR"

# 4. Cap worker V8 heap at 160MB & run under nice -n 5 on e2-small (2 vCPUs, 2GB RAM)
if command -v nice >/dev/null 2>&1; then
  exec nice -n 5 node --max-old-space-size=160 "$SCRIPT_DIR/worker.mjs"
else
  exec node --max-old-space-size=160 "$SCRIPT_DIR/worker.mjs"
fi
