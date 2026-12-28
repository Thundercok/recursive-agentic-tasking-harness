#!/usr/bin/env bash
# Package RAT Desk as a native macOS desktop launcher app at /Applications/RAT Desk.app
# and register it with LaunchServices + Spotlight (Cmd+Space).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="${RAT_APP_DIR:-/Applications/RAT Desk.app}"
CONTENTS="$APP_DIR/Contents"
MACOS="$CONTENTS/MacOS"
RESOURCES="$CONTENTS/Resources"
CLI_BIN="$HOME/.local/bin/rat-desk"

echo "1/4 Building RAT Desk web production bundle (dist-web/)..."
cd "$ROOT"
if command -v bun >/dev/null 2>&1; then
  bun run build
else
  npm run build
fi

echo "2/4 Creating macOS app bundle at: $APP_DIR"
mkdir -p "$MACOS" "$RESOURCES" "$HOME/.local/bin"

cat >"$CONTENTS/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>rat-desk</string>
  <key>CFBundleIdentifier</key>
  <string>local.rat.desk</string>
  <key>CFBundleName</key>
  <string>RAT Desk</string>
  <key>CFBundleDisplayName</key>
  <string>RAT Desk</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
PLIST

if [ -f "$ROOT/public/pwa-512x512.png" ] && command -v iconutil >/dev/null 2>&1 && command -v sips >/dev/null 2>&1; then
  TMP_ICONSET="$(mktemp -d)/AppIcon.iconset"
  mkdir -p "$TMP_ICONSET"
  for sz in 16 32 128 256 512; do
    sips -z "$sz" "$sz" "$ROOT/public/pwa-512x512.png" --out "$TMP_ICONSET/icon_${sz}x${sz}.png" >/dev/null 2>&1 || true
    dbl=$((sz * 2))
    if [ "$dbl" -le 512 ]; then
      sips -z "$dbl" "$dbl" "$ROOT/public/pwa-512x512.png" --out "$TMP_ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null 2>&1 || true
    fi
  done
  iconutil -c icns "$TMP_ICONSET" -o "$RESOURCES/AppIcon.icns" >/dev/null 2>&1 || true
  rm -rf "$(dirname "$TMP_ICONSET")"
fi

NODE_BIN="$(command -v node || echo /opt/homebrew/bin/node)"
NODE_DIR="$(dirname "$NODE_BIN")"

cat >"$MACOS/rat-desk" <<LAUNCHER
#!/usr/bin/env bash
set -euo pipefail
export PATH="$NODE_DIR:/opt/homebrew/bin:/usr/local/bin:\$HOME/.bun/bin:\$HOME/.local/bin:\$PATH"
ROOT="$ROOT"
PORT="\${RAT_DESK_PORT:-3000}"
BASE_URL="http://127.0.0.1:\$PORT"
LOG_DIR="\$HOME/.local/state/rat"
LOG_FILE="\$LOG_DIR/desktop-app.log"
mkdir -p "\$LOG_DIR"

# Auto-load RAT_API_TOKEN from .env.local so the browser window never hits 401 or Sample fallback
TOKEN=""
if [ -f "\$ROOT/.env.local" ]; then
  TOKEN="\$(grep -E '^RAT_API_TOKEN=' "\$ROOT/.env.local" 2>/dev/null | head -n 1 | cut -d= -f2- | tr -d '\r\"'\'' ' || true)"
fi
if [ -n "\$TOKEN" ]; then
  OPEN_URL="\${BASE_URL}/#token=\${TOKEN}"
else
  OPEN_URL="\$BASE_URL"
fi

is_healthy() {
  # Any answer means it runs: with an API token set, this one is a 401
  curl -sS --max-time 1 "\${BASE_URL}/api/health" >/dev/null 2>&1
}

if ! is_healthy; then
  # Try direct spawn first (works from Terminal/shell); if macOS TCC blocks unsigned .app from ~/Documents,
  # delegate server start to Terminal so it inherits Documents access cleanly.
  START_CMD="cd '\$ROOT' && NODE_ENV=production PORT='\$PORT' nohup '\$ROOT/node_modules/.bin/tsx' '\$ROOT/server.ts' >>'\$LOG_FILE' 2>&1 &"
  # Read a byte for real: under that block "-r" still says yes, and the server then died with EPERM.
  if head -c 1 "\$ROOT/server.ts" >/dev/null 2>&1 && head -c 1 "\$ROOT/node_modules/tsx/dist/cli.mjs" >/dev/null 2>&1; then
    (cd "\$ROOT" && NODE_ENV=production PORT="\$PORT" nohup "\$ROOT/node_modules/.bin/tsx" "\$ROOT/server.ts" >>"\$LOG_FILE" 2>&1 &)
  else
    osascript -e "tell application \"Terminal\" to do script \"\$START_CMD\"" >/dev/null 2>&1 || true
  fi
  for _ in \$(seq 1 80); do
    if is_healthy; then
      break
    fi
    sleep 0.25
  done
fi

# Open in a standalone chromeless app window when a Chromium browser is installed.
# Force native arm64 on Apple Silicon so Chrome never accidentally inherits Rosetta 2 x86_64 emulation.
ARCH_PREFIX=()
if [ "\$(uname -m)" = "arm64" ] && command -v arch >/dev/null 2>&1; then
  ARCH_PREFIX=(arch -arm64)
fi

for BIN in \\
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \\
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" \\
  "/Applications/Chromium.app/Contents/MacOS/Chromium" \\
  "/Applications/Arc.app/Contents/MacOS/Arc"
do
  if [ -x "\$BIN" ]; then
    nohup "\${ARCH_PREFIX[@]}" "\$BIN" --app="\$OPEN_URL" >/dev/null 2>&1 &
    exit 0
  fi
done

open "\$OPEN_URL"
LAUNCHER

chmod +x "$MACOS/rat-desk"
ln -sf "$MACOS/rat-desk" "$CLI_BIN"
touch "$APP_DIR"

echo "3/4 Registering app with LaunchServices & Spotlight..."
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$LSREGISTER" ]; then
  "$LSREGISTER" -f "$APP_DIR" >/dev/null 2>&1 || true
fi
if command -v mdimport >/dev/null 2>&1; then
  mdimport "$APP_DIR" >/dev/null 2>&1 || true
fi

echo "4/4 Done! Installed: $APP_DIR and CLI: $CLI_BIN"
echo "    Open anytime via Cmd+Space -> RAT Desk, CLI 'rat-desk', or: open \"$APP_DIR\""
