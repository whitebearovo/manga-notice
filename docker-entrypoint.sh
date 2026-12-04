#!/bin/sh
set -e

if [ "$(id -u)" = "0" ]; then
  STATE_DIR="$(dirname "${MANGA_STATE_FILE:-/data/manga-notifications.json}")"
  mkdir -p /data "$STATE_DIR"
  chown -R node:node /data "$STATE_DIR"
  exec su-exec node "$@"
fi

exec "$@"
