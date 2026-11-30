#!/usr/bin/env bash
# ==============================================================================
# Isolated 48kHz PulseAudio Topology Setup for Sarah & Erica
# Sarah (480-331-9455 | Display :101): gv_speaker, gv_mic_sink, sarah_virtual_mic
# Erica (602-456-9681 | Display :102): erica_speaker, erica_mic_sink, erica_virtual_mic
# ==============================================================================
set -euo pipefail

PULSE_CONFIG_DIR="${HOME}/.config/pulse"
mkdir -p "${PULSE_CONFIG_DIR}"

cat <<'EOF' > "${PULSE_CONFIG_DIR}/daemon.conf"
default-sample-rate = 48000
alternate-sample-rate = 48000
default-sample-format = s16le
resample-method = soxr-vhq
exit-idle-time = -1
EOF

echo "[PulseAudio] daemon.conf locked to 48kHz soxr-vhq."

# Ensure PulseAudio daemon is running
pulseaudio --check 2>/dev/null || pulseaudio -D --exit-idle-time=-1 --realtime=true --system=false --disallow-module-loading=false 2>/dev/null || true

# Unload any pre-existing custom sinks/sources to prevent duplication
EXISTING_MODULES=$(pactl list short modules 2>/dev/null || true)
for mod_id in $(echo "${EXISTING_MODULES}" | grep -E "gv_speaker|gv_mic_sink|sarah_virtual_mic|erica_speaker|erica_mic_sink|erica_virtual_mic" | awk '{print $1}'); do
  pactl unload-module "${mod_id}" 2>/dev/null || true
done

echo "[PulseAudio] Initializing Sarah (480-331-9455) 48kHz topology..."
pactl load-module module-null-sink sink_name=gv_speaker rate=48000 channels=1 sink_properties=device.description="Sarah_Caller_From_GoogleVoice"
pactl load-module module-null-sink sink_name=gv_mic_sink rate=48000 channels=1 sink_properties=device.description="Sarah_Vindemiatrix_Output"
pactl load-module module-remap-source master=gv_mic_sink.monitor source_name=sarah_virtual_mic rate=48000 channels=1 source_properties=device.description="Sarah_Virtual_Mic"

pactl set-sink-mute gv_speaker 0 2>/dev/null || true
pactl set-sink-volume gv_speaker 65536 2>/dev/null || true
pactl set-sink-mute gv_mic_sink 0 2>/dev/null || true
pactl set-sink-volume gv_mic_sink 65536 2>/dev/null || true
pactl set-source-mute sarah_virtual_mic 0 2>/dev/null || true
pactl set-source-volume sarah_virtual_mic 65536 2>/dev/null || true

echo "[PulseAudio] Initializing Erica (602-456-9681) 48kHz topology..."
pactl load-module module-null-sink sink_name=erica_speaker rate=48000 channels=1 sink_properties=device.description="Erica_Caller_From_GoogleVoice"
pactl load-module module-null-sink sink_name=erica_mic_sink rate=48000 channels=1 sink_properties=device.description="Erica_Neural_Output"
pactl load-module module-remap-source master=erica_mic_sink.monitor source_name=erica_virtual_mic rate=48000 channels=1 source_properties=device.description="Erica_Virtual_Mic"

pactl set-sink-mute erica_speaker 0 2>/dev/null || true
pactl set-sink-volume erica_speaker 65536 2>/dev/null || true
pactl set-sink-mute erica_mic_sink 0 2>/dev/null || true
pactl set-sink-volume erica_mic_sink 65536 2>/dev/null || true
pactl set-source-mute erica_virtual_mic 0 2>/dev/null || true
pactl set-source-volume erica_virtual_mic 65536 2>/dev/null || true

echo "[PulseAudio] Isolated 48kHz audio topology successfully locked for Sarah and Erica."
