#!/usr/bin/env bash
# Launch RAT Web Desk bound to this Mac's Tailscale interface for phone access from anywhere.
# Keeps the Mac awake with caffeinate while running, persists RAT_API_TOKEN in .env.local (mode 600),
# and prints a one-tap URL (plus a terminal QR code if qrencode is installed).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

find_tailscale_bin() {
  if command -v tailscale >/dev/null 2>&1; then
    command -v tailscale
    return 0
  fi
  if [ -x "/Applications/Tailscale.app/Contents/MacOS/Tailscale" ]; then
    echo "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
    return 0
  fi
  return 1
}

detect_tailscale_ip() {
  local ts_bin=""
  if ts_bin="$(find_tailscale_bin)"; then
    local ip
    ip="$("$ts_bin" ip -4 2>/dev/null | head -n 1 | tr -d '[:space:]' || true)"
    if [ -n "$ip" ]; then
      echo "$ip"
      return 0
    fi
  fi
  # Fallback: scan macOS utun interfaces for Tailscale's 100.64.0.0/10 CGNAT range
  ifconfig 2>/dev/null | awk '
    /^utun[0-9]+:/ { in_utun=1; next }
    /^[a-z0-9]+:/ { in_utun=0 }
    in_utun && $1 == "inet" {
      split($2, o, ".")
      if (o[1] == 100 && o[2] >= 64 && o[2] <= 127) { print $2; exit }
    }
  '
}

detect_tailscale_dns() {
  local ts_bin=""
  if ts_bin="$(find_tailscale_bin)"; then
    "$ts_bin" status --json 2>/dev/null | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
    name = ((d.get("Self") or {}).get("DNSName") or "").rstrip(".").strip()
    if name:
        print(name)
except Exception:
    pass
' || true
  fi
}

TS_IP="${HOST:-$(detect_tailscale_ip)}"
if [ -z "$TS_IP" ]; then
  echo "Tailscale is not connected yet (no 100.x.y.z address found)." >&2
  echo "1. Open Tailscale on this Mac and sign in." >&2
  echo "2. Sign in to the Tailscale app on your phone with the same account." >&2
  echo "3. Re-run: tools/start_mobile.sh" >&2
  exit 1
fi

ENV_LOCAL="$ROOT/.env.local"
read_saved_token() {
  [ -f "$ENV_LOCAL" ] || return 0
  python3 - "$ENV_LOCAL" <<'PY'
import re, sys
with open(sys.argv[1], encoding="utf-8") as f:
    tok = ""
    for line in f:
        m = re.match(r"^\s*(?:export\s+)?RAT_API_TOKEN\s*=\s*(.+?)\s*$", line)
        if m:
            tok = m.group(1).strip().strip("'\"")
    if tok:
        print(tok)
PY
}

TOKEN="${RAT_API_TOKEN:-$(read_saved_token)}"
if [ -z "$TOKEN" ]; then
  TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
  touch "$ENV_LOCAL"
  chmod 600 "$ENV_LOCAL"
  printf '\nRAT_API_TOKEN=%s\n' "$TOKEN" >>"$ENV_LOCAL"
fi

PORT_NUM="${PORT:-3000}"
TS_DNS="$(detect_tailscale_dns)"
ALLOWED="${RAT_ALLOWED_HOSTS:-}"
if [ -n "$TS_DNS" ]; then
  ALLOWED="${ALLOWED:+$ALLOWED,}$TS_DNS"
fi

if [ ! -f "$ROOT/dist-web/index.html" ] || [ "${1:-}" = "--rebuild" ]; then
  echo "Building Web Desk production bundle..."
  bun run build
fi

PHONE_URL="http://${TS_IP}:${PORT_NUM}/#token=${TOKEN}"

echo ""
echo "============================================================"
echo " RAT Mobile Web Desk (Tailscale private network)"
echo "============================================================"
echo " Open once on your phone (token saves automatically):"
echo "   $PHONE_URL"
if [ -n "$TS_DNS" ]; then
  echo " Or via MagicDNS:"
  echo "   http://${TS_DNS}:${PORT_NUM}/#token=${TOKEN}"
fi
echo ""
if command -v qrencode >/dev/null 2>&1; then
  qrencode -t ANSIUTF8 "$PHONE_URL"
  echo ""
fi
echo " Keeping Mac awake with caffeinate while server runs (Ctrl+C to stop)."
echo "============================================================"
echo ""

export HOST="$TS_IP"
export PORT="$PORT_NUM"
export RAT_API_TOKEN="$TOKEN"
export NODE_ENV=production
if [ -n "$ALLOWED" ]; then
  export RAT_ALLOWED_HOSTS="$ALLOWED"
fi

if command -v caffeinate >/dev/null 2>&1; then
  exec caffeinate -dimsu bun server.ts
else
  exec bun server.ts
fi
