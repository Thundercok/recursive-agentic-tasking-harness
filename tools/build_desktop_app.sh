#!/usr/bin/env bash
# Build and install the native macOS RAT Desk app (see desktop/macos/README in the main README).
# This used to package a launcher that opened Chrome in --app mode; that launcher is backed up
# to ~/.local/state/rat/RAT Desk (old launcher).app on the first native install.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
if command -v bun >/dev/null 2>&1; then bun run build; else npm run build; fi
exec "$ROOT/desktop/macos/build.sh" "$@"
