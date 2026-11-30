#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# IWG VM GIT AUTO-PULL & ZERO-DOWNTIME PM2 SYNC DAEMON
# Target VM: 35.202.66.108 (~/sarah-server) | TZ: America/Phoenix
# Polls origin/main every 30s; on new commit, builds api/index.js & api/sarah-watchdog.js
# and reloads PM2 processes without touching .env or server/data/.
# ============================================================================

REPO_DIR="${IWG_REPO_DIR:-/home/king/sarah-server}"
BRANCH="${IWG_GIT_BRANCH:-main}"
POLL_INTERVAL_SEC="${IWG_POLL_SEC:-30}"

cd "$REPO_DIR"
echo "[vm-git-autopull] Watching $REPO_DIR ($BRANCH) every ${POLL_INTERVAL_SEC}s..."

sync_once() {
  git fetch origin "$BRANCH" --quiet || return 0
  LOCAL_SHA="$(git rev-parse HEAD)"
  REMOTE_SHA="$(git rev-parse "origin/$BRANCH")"

  if [ "$LOCAL_SHA" = "$REMOTE_SHA" ]; then
    return 0
  fi

  echo "[vm-git-autopull] New commit detected: $LOCAL_SHA -> $REMOTE_SHA. Deploying..."
  git pull --ff-only origin "$BRANCH" || {
    echo "[vm-git-autopull] Fast-forward failed; resetting tracked files to origin/$BRANCH (preserving .env & server/data)..."
    git reset --hard "origin/$BRANCH"
  }

  npm run build:api
  node scripts/validate.cjs

  if command -v pm2 >/dev/null 2>&1; then
    pm2 restart sarah-server --update-env 2>/dev/null || pm2 start ecosystem.config.cjs --only sarah-server
    pm2 restart sarah-daemon --update-env 2>/dev/null || true
    pm2 restart sarah-watchdog --update-env 2>/dev/null || true
    pm2 save --force >/dev/null 2>&1 || true
  fi

  echo "[vm-git-autopull] Deployed $REMOTE_SHA cleanly at $(date -Iseconds)."
}

if [ "${1:-}" = "--once" ]; then
  sync_once
  exit 0
fi

ensure_pm2_services_alive() {
  if ! command -v pm2 >/dev/null 2>&1; then
    return 0
  fi
  local jlist
  jlist="$(pm2 jlist 2>/dev/null || true)"
  for app in sarah-watchdog sarah-daemon sarah-server; do
    if ! printf '%s' "$jlist" | grep -q "\"name\":\"$app\".*\"status\":\"online\""; then
      echo "[vm-git-autopull] Detected offline PM2 service '$app' — reviving immediately..."
      pm2 restart "$app" --update-env 2>/dev/null || pm2 resurrect 2>/dev/null || true
    fi
  done
}

while true; do
  ensure_pm2_services_alive || true
  sync_once || true
  sleep "$POLL_INTERVAL_SEC"
done
