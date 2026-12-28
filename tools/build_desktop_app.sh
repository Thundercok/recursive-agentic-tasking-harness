#!/usr/bin/env bash
# Package RAT Desk as a native macOS desktop launcher app at ~/Applications/RAT Desk.app
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="${RAT_APP_DIR:-/Applications/RAT Desk.app}"
CONTENTS="$APP_DIR/Contents"
MACOS="$CONTENTS/MacOS"
RESOURCES="$CONTENTS/Resources"

echo "1/3 Building RAT Desk web production bundle (dist-web/)..."
cd "$ROOT"
if command -v bun >/dev/null 2>&1; then
  bun run build
else
  npm run build
fi

echo "2/3 Creating macOS app bundle at: $APP_DIR"
mkdir -p "$MACOS" "$RESOURCES"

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

cat >"$MACOS/rat-desk" <<LAUNCHER
#!/usr/bin/env bash
set -euo pipefail
NODE_DIR="$(dirname "$(command -v node || echo /opt/homebrew/bin/node)")"
export PATH="\$NODE_DIR:/opt/homebrew/bin:/usr/local/bin:\$HOME/.bun/bin:\$PATH"
ROOT="$ROOT"
PORT="\${RAT_DESK_PORT:-3000}"
URL="http://127.0.0.1:\$PORT"
LOG_DIR="\$HOME/.local/state/rat"
LOG_FILE="\$LOG_DIR/desktop-app.log"
mkdir -p "\$LOG_DIR"

if ! curl -fsS "\$URL" >/dev/null 2>&1; then
  cd "\$ROOT"
  if [ -x "\$ROOT/node_modules/.bin/tsx" ]; then
    NODE_ENV=production PORT="\$PORT" nohup "\$ROOT/node_modules/.bin/tsx" "\$ROOT/server.ts" >>"\$LOG_FILE" 2>&1 &
  elif command -v bun >/dev/null 2>&1; then
    NODE_ENV=production PORT="\$PORT" nohup bun "\$ROOT/server.ts" >>"\$LOG_FILE" 2>&1 &
  else
    NODE_ENV=production PORT="\$PORT" nohup node "\$ROOT/server.ts" >>"\$LOG_FILE" 2>&1 &
  fi
  for _ in \$(seq 1 30); do
    if curl -fsS "\$URL" >/dev/null 2>&1; then
      break
    fi
    sleep 0.2
  done
fi

# Open in a standalone chromeless app window when a Chromium browser is installed
for BIN in \\
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \\
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" \\
  "/Applications/Chromium.app/Contents/MacOS/Chromium" \\
  "/Applications/Arc.app/Contents/MacOS/Arc"
do
  if [ -x "\$BIN" ]; then
    nohup "\$BIN" --app="\$URL" >/dev/null 2>&1 &
    exit 0
  fi
done

open "\$URL"
LAUNCHER

chmod +x "$MACOS/rat-desk"
touch "$APP_DIR"

echo "3/3 Done! Installed: $APP_DIR"
echo "    Open it anytime from Finder, Spotlight (RAT Desk), or run: open \"$APP_DIR\""
