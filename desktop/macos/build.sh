#!/usr/bin/env bash
# Build the native macOS RAT Desk app (Swift + AppKit + WKWebView, no browser)
# and install it to /Applications/RAT Desk.app.
#
#   desktop/macos/build.sh              build, sign and install
#   desktop/macos/build.sh --no-install build only, into desktop/macos/build/
#
# RAT_DESK_EMBED_ROOT overrides the repo path compiled in (for builds from a worktree).
# The repo path is compiled into the app, so rebuild if the repo moves
# (or set RAT_DESK_ROOT, or: defaults write local.rat.desk RepoRoot <path>).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="${RAT_DESK_EMBED_ROOT:-$(cd "$HERE/../.." && pwd -P)}"
OUT="$HERE/build"
APP="$OUT/RAT Desk.app"
INSTALL_DIR="${RAT_APP_DIR:-/Applications/RAT Desk.app}"
BACKUP_DIR="$HOME/.local/state/rat"
DO_INSTALL=1
[[ "${1:-}" == "--no-install" ]] && DO_INSTALL=0

if [[ "$(uname)" != "Darwin" ]]; then
  echo "The desktop app only builds on macOS." >&2
  exit 1
fi
if ! command -v swiftc >/dev/null 2>&1; then
  echo "swiftc not found. Install the Xcode Command Line Tools: xcode-select --install" >&2
  exit 1
fi

echo "1/4 Compiling…"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
GEN="$OUT/BuildConfig.swift"
ESCAPED="$(printf "%s" "$ROOT" | sed 's/\\/\\\\/g; s/"/\\"/g')"
printf 'enum BuildConfig {\n    static let repoRoot = "%s"\n}\n' "$ESCAPED" >"$GEN"
ARCH="$(uname -m)"
swiftc -swift-version 5 -O -target "$ARCH-apple-macosx13.0" \
  -o "$APP/Contents/MacOS/RAT Desk" "$HERE/main.swift" "$GEN"

echo "2/4 Assembling the bundle…"
cp "$HERE/Info.plist" "$APP/Contents/Info.plist"
cp "$HERE/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
printf "APPL????" >"$APP/Contents/PkgInfo"

echo "3/4 Signing (ad hoc, stable bundle id local.rat.desk)…"
codesign --force --deep -s - "$APP"
codesign --verify --deep --strict "$APP"

if [[ "$DO_INSTALL" == 0 ]]; then
  echo "4/4 Built: $APP"
  exit 0
fi

echo "4/4 Installing to ${INSTALL_DIR}…"
if pgrep -f "$INSTALL_DIR/Contents/MacOS/RAT Desk" >/dev/null 2>&1; then
  osascript -e 'tell application "RAT Desk" to quit' >/dev/null 2>&1 || true
  sleep 1
fi
if [[ -d "$INSTALL_DIR" ]] && [[ "$(/usr/libexec/PlistBuddy -c "Print :CFBundleExecutable" "$INSTALL_DIR/Contents/Info.plist" 2>/dev/null)" == "rat-desk" ]]; then
  mkdir -p "$BACKUP_DIR"
  BACKUP="$BACKUP_DIR/RAT Desk (old launcher).app"
  rm -rf "$BACKUP"
  mv "$INSTALL_DIR" "$BACKUP"
  echo "    Old Chrome launcher moved to: $BACKUP"
fi
rm -rf "$INSTALL_DIR"
ditto "$APP" "$INSTALL_DIR"
# The old launcher was also linked as ~/.local/bin/rat-desk; point that at the native app.
CLI_LINK="$HOME/.local/bin/rat-desk"
if [[ -L "$CLI_LINK" ]] && [[ "$(readlink "$CLI_LINK")" == *rat-desk* ]] && [[ ! -e "$CLI_LINK" ]]; then
  rm "$CLI_LINK"
  printf "#!/bin/sh\nexec open -a \"RAT Desk\" \"\$@\"\n" >"$CLI_LINK"
  chmod +x "$CLI_LINK"
  echo "    ~/.local/bin/rat-desk now opens the native app"
fi
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
[[ -x "$LSREGISTER" ]] && "$LSREGISTER" -f "$INSTALL_DIR" >/dev/null 2>&1 || true
echo "    Installed: $INSTALL_DIR"
echo "    Open it from Applications, Spotlight (Cmd+Space -> RAT Desk), or: open -a \"RAT Desk\""
