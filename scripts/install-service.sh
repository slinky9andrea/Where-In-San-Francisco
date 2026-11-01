#!/bin/bash
# Installs Where in San Francisco Assistant as a background service on this Mac.
# After this, the app runs at http://localhost:3001 whenever you're logged in,
# restarts if it crashes, and you never need Terminal to use it.
set -e
cd "$(dirname "$0")/.."
APP_DIR="$(pwd)"
LABEL="com.whereinsf.assistant"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_DIR="$HOME/Library/Logs/WhereInSF"

NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then
  echo "Node.js isn't installed. Install it from https://nodejs.org (LTS), then run this again."
  exit 1
fi

if [ ! -f .env ]; then
  echo "No .env file found. Copy .env.example to .env and add your keys first."
  exit 1
fi

echo "Installing dependencies…"
npm run install:all --silent
echo "Building the website…"
npm run build --silent

mkdir -p "$LOG_DIR" "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$APP_DIR/server/index.js</string>
  </array>
  <key>WorkingDirectory</key><string>$APP_DIR/server</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$(dirname "$NODE"):/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG_DIR/server.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/server.log</string>
</dict>
</plist>
PLIST

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

# Give the server up to 20 seconds to start answering.
for i in $(seq 1 20); do
  curl -fs http://localhost:3001/api/health >/dev/null && break
  sleep 1
done
if curl -fs http://localhost:3001/api/health >/dev/null; then
  echo ""
  echo "Running at http://localhost:3001 — bookmark it. It starts automatically when you log in."
  open http://localhost:3001
else
  echo "The service was installed but isn't answering yet. Check the log: $LOG_DIR/server.log"
fi
