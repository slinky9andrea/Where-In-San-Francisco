#!/bin/bash
# Rebuild after you change code or .env, then restart the background service.
set -e
cd "$(dirname "$0")/.."
# Pick up any new dependencies (quick when nothing changed).
npm --prefix server install --no-audit --no-fund --silent
npm run build --silent
launchctl kickstart -k "gui/$(id -u)/com.whereinsf.assistant"
echo "Rebuilt and restarted. Reload http://localhost:3001"
