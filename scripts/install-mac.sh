#!/bin/sh
# ============================================================
# Runs Docket in the background on a Mac: now, and again at every login
# (a LaunchAgent), and installs the /docket command for Claude Code.
#
#   scripts/install-mac.sh               install, or update after moving the folder
#   scripts/install-mac.sh --uninstall   stop it and take both out again
#
# Settings, from the environment or from local/mac.env:
#   DOCKET_LABEL    the LaunchAgent's name   (default local.docket)
#   DOCKET_PORT     the port                 (default: the settings file's, else 4890)
#   DOCKET_CONFIG   a settings file other than local/config.json
# ============================================================
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$ROOT/local/mac.env" ] && . "$ROOT/local/mac.env"
LABEL="${DOCKET_LABEL:-local.docket}"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/docket.log"
DOMAIN="gui/$(id -u)"

stop() {
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || return 0
  # bootout returns before the service is gone; starting again too soon fails.
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || return 0
    sleep 0.5
  done
}

if [ "$1" = "--uninstall" ]; then
  stop
  rm -f "$PLIST"
  node "$ROOT/scripts/install-command.mjs" --remove || true
  echo "✓ Docket no longer runs in the background. Your projects, tasks and settings are untouched."
  exit 0
fi

# launchd starts with a bare PATH, so the agent needs node's full path.
command -v node >/dev/null || { echo "! node isn't on your PATH. Install Node 18 or newer, then run this again."; exit 1; }
NODE="$(node -e 'console.log(process.execPath)')"
PORT="${DOCKET_PORT:-$(node -e '
  const fs = require("fs"), path = require("path");
  const file = process.env.DOCKET_CONFIG ? path.resolve(process.env.DOCKET_CONFIG) : path.join(process.argv[1], "local", "config.json");
  let port = 0;
  try { port = Number(JSON.parse(fs.readFileSync(file, "utf8")).port) || 0; } catch {}
  console.log(port || 4890);
' "$ROOT")}"

xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
ENVIRONMENT=""
[ -n "$DOCKET_PORT" ] && ENVIRONMENT="$ENVIRONMENT<key>PORT</key><string>$(xml "$DOCKET_PORT")</string>"
[ -n "$DOCKET_CONFIG" ] && ENVIRONMENT="$ENVIRONMENT<key>DOCKET_CONFIG</key><string>$(xml "$(cd "$(dirname "$DOCKET_CONFIG")" && pwd)/$(basename "$DOCKET_CONFIG")")</string>"

echo "→ writing $PLIST"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
stop
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$(xml "$LABEL")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$NODE")</string>
    <string>$(xml "$ROOT/app/server.mjs")</string>
  </array>
  <key>EnvironmentVariables</key><dict>$ENVIRONMENT</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>$(xml "$LOG")</string>
  <key>StandardErrorPath</key><string>$(xml "$LOG")</string>
</dict>
</plist>
EOF

echo "→ starting $LABEL"
launchctl bootstrap "$DOMAIN" "$PLIST"

UP=""
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  if curl -fs "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then UP=1; break; fi
  sleep 0.5
done
if [ -n "$UP" ]; then
  echo "✓ Docket is running at http://localhost:$PORT and will start at every login"
else
  echo "! Docket didn't answer on port $PORT. The log says:"
  tail -5 "$LOG" 2>/dev/null || true
  echo "  If macOS asked whether node may read your folders, allow it, then run:"
  echo "  launchctl kickstart -k $DOMAIN/$LABEL"
fi

node "$ROOT/scripts/install-command.mjs" --port "$PORT" --restart "run \`launchctl kickstart -k gui/\$(id -u)/$LABEL\`." \
  || echo "  (Docket runs fine without it. See the message above to install /docket.)"
