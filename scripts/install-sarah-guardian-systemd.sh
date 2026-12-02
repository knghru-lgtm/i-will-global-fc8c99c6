#!/usr/bin/env bash
# Installs Ubuntu systemd service sarah-guardian.service so even if PM2 crashes,
# systemd resurrects PM2 + Sarah within 5 seconds automatically.
set -euo pipefail

cat << 'EOF' | sudo tee /etc/systemd/system/sarah-guardian.service >/dev/null
[Unit]
Description=IWG Sarah 24/7 Out-of-Process Guardian & PM2 Resurrector
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=king
WorkingDirectory=/home/king/sarah-server
Environment=HOME=/home/king
Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Environment=XDG_RUNTIME_DIR=/run/user/1001
ExecStartPre=/bin/bash -lc 'pm2 ping >/dev/null 2>&1 || pm2 resurrect'
ExecStart=/usr/bin/npx tsx /home/king/sarah-server/src/watchdog/sarahGuardian.ts
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now sarah-guardian.service
sudo systemctl is-active sarah-guardian.service
