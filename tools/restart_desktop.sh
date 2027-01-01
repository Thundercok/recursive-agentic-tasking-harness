#!/usr/bin/env bash
# Restart only the listener owned by this checkout; never stop unrelated applications.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
PORT="${RAT_DESK_PORT:-3000}"
APP="/Applications/RAT Desk.app"
if [[ ! -d "$APP" ]]; then
  echo "RAT Desk.app is not installed in Applications." >&2
  exit 1
fi
PIDS="$(lsof -nP -t -iTCP:"$PORT" -sTCP:LISTEN | sort -u || true)"
if [[ -n "$PIDS" ]]; then
  for pid in $PIDS; do
    cwd="$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' || true)"
    cmd="$(ps -p "$pid" -o command= || true)"
    if [[ "$cwd" != "$ROOT" || "$cmd" != *server.ts* ]]; then
      echo "Port $PORT belongs to a process not verified as this checkout. Nothing stopped." >&2
      exit 1
    fi
  done
  echo "Restarting will interrupt active RAT chats. Finish them before continuing."
  read -r -p 'Type restart to stop the RAT server and reopen Desk: ' answer
  [[ "$answer" == restart ]] || { echo "Cancelled."; exit 0; }
  for pid in $PIDS; do kill -TERM "$pid"; done
  for _ in {1..40}; do
    if ! lsof -nP -t -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then break; fi
    sleep .25
  done
  if lsof -nP -t -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Server still listening. Nothing force-killed." >&2
    exit 1
  fi
fi
open "$APP"
