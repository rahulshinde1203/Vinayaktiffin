#!/usr/bin/env bash
# Get the latest code from GitHub and restart the app.
# Run from the project folder:   sudo bash server/update.sh
set -euo pipefail
APP=vinayak-tiffin
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[ "$(id -u)" -eq 0 ] || { echo "Please run with sudo:  sudo bash server/update.sh"; exit 1; }

cd "$APP_DIR"
git pull --ff-only

ENV_FILE="$APP_DIR/server/.env"
get() { grep "^$1=" "$ENV_FILE" | cut -d= -f2-; }
MYSQL_PWD="$(get DB_PASSWORD)" mysql -h "$(get DB_HOST)" -u "$(get DB_USER)" "$(get DB_NAME)" < server/schema.sql

NPM_BIN="$(dirname "$(command -v node)")/npm"; [ -x "$NPM_BIN" ] || NPM_BIN="$(command -v npm)"
(cd server && "$NPM_BIN" install --omit=dev --no-audit --no-fund)

systemctl restart "$APP"
sleep 2
systemctl is-active --quiet "$APP" && echo "Updated and running." || journalctl -u "$APP" -n 20 --no-pager
