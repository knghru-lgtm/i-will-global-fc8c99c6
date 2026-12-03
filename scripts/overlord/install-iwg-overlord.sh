#!/usr/bin/env bash
# Installs /opt/iwg-overlord/overlord.mjs and /etc/systemd/system/iwg-overlord.service
set -euo pipefail

sudo mkdir -p /opt/iwg-overlord
sudo cp -f /home/king/sarah-server/scripts/overlord/overlord.mjs /opt/iwg-overlord/overlord.mjs
sudo chmod 755 /opt/iwg-overlord/overlord.mjs

# Disable legacy sarah-guardian.service so iwg-overlord is the single PID 1 master manager
sudo systemctl disable --now sarah-guardian.service 2>/dev/null || true

NODE_BIN="$(command -v node || echo /usr/bin/node)"

cat << EOF | sudo tee /etc/systemd/system/iwg-overlord.service >/dev/null
[Unit]
Description=IWG Overlord OS-Level Master Agent Manager (Sarah, Erica, PulseAudio, PM2, Caddy, PostgreSQL)
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
Type=simple
User=king
WorkingDirectory=/opt/iwg-overlord
Environment=HOME=/home/king
Environment=XDG_RUNTIME_DIR=/run/user/1001
Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Environment=OVERLORD_PORT=4999
ExecStart=${NODE_BIN} /opt/iwg-overlord/overlord.mjs
Restart=always
RestartSec=2s

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now iwg-overlord.service
sudo systemctl is-active iwg-overlord.service
