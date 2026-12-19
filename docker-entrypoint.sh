#!/bin/sh
set -e

if [ "$(id -u)" = "0" ]; then
  MANGA_STATE_DIR="$(dirname "${MANGA_STATE_FILE:-/data/manga-notifications.json}")"
  STEAM_STATE_DIR="$(dirname "${STEAM_STATE_FILE:-/data/steam-monitor.json}")"
  mkdir -p /data "$MANGA_STATE_DIR" "$STEAM_STATE_DIR"
  chown -R node:node /data "$MANGA_STATE_DIR" "$STEAM_STATE_DIR"
  exec su-exec node "$@"
fi

exec "$@"
