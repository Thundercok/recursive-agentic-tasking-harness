"""How the shell is used: the success measures of docs/superpowers/specs/2026-12-23-rat-control-room-design.md.

Reads the prompt history (`# <local time>` then `+<text>` lines) and the run log (JSON lines, UTC timestamps).
Usage: .venv/bin/python tools/ui_usage.py [--since YYYY-MM-DD] [--state DIR]
"""
from __future__ import annotations

import argparse
import json
import os
from collections import Counter
from datetime import datetime, timedelta
from pathlib import Path

TRACKED = ("/log", "/agent", "/reload", "/reload force", "/why", "/ps", "/archive", "/quota")
KILLED = "agent was killed"
RELOAD_WINDOW = timedelta(seconds=30)  # a run killed this soon after a /reload is counted as killed by it


def read_history(path: Path) -> list[tuple[datetime, str]]:
    """(local time, text) per entry; a multi-line entry is joined with newlines."""
    out: list[tuple[datetime, str]] = []
    ts: datetime | None = None
    lines: list[str] = []

    def flush() -> None:
        if ts is not None and lines:
            out.append((ts, "\n".join(lines)))

    for raw in path.read_text(errors="replace").splitlines():
        if raw.startswith("# "):
            flush()
            lines = []
            try:
                ts = datetime.fromisoformat(raw[2:].strip())
            except ValueError:
                ts = None
        elif raw.startswith("+"):
            lines.append(raw[1:])
    flush()
    return out


def _kind(text: str) -> str:
    """The command an input is, or <prompt> for plain text."""
    t = text.strip()
    if t.startswith("/reload") and t.split()[1:2] == ["force"]:
        return "/reload force"
    if t.startswith(("/", "!")):
        return t.split()[0]
    return "<prompt>"


def summarize(history: Path, runlog: Path, since: str) -> dict:
    start = datetime.fromisoformat(since)
    entries = [(ts, text) for ts, text in read_history(history) if ts >= start]
    counts: Counter[str] = Counter()
    before_log: Counter[str] = Counter()
    reloads: list[datetime] = []
    prev: str | None = None
    for ts, text in entries:
        k = _kind(text)
        counts[k] += 1
        if k == "/reload force":
            counts["/reload"] += 1
        if k in ("/reload", "/reload force"):
            reloads.append(ts.astimezone())
        if k == "/log" and prev is not None:
            before_log[prev] += 1
        prev = k
    days = (entries[-1][0].date() - entries[0][0].date()).days + 1 if entries else 0

    killed = killed_by_reload = 0
    if runlog.exists():
        for line in runlog.read_text(errors="replace").splitlines():
            try:
                row = json.loads(line)
                t = datetime.fromisoformat(row["timestamp"])
            except (ValueError, KeyError, TypeError):
                continue
            if t.tzinfo is None or t < start.astimezone():
                continue
            if KILLED not in (row.get("reject_reason") or ""):
                continue
            killed += 1
            if any(r <= t <= r + RELOAD_WINDOW for r in reloads):
                killed_by_reload += 1

    return {
        "since": since,
        "days": days,
        "inputs": len(entries),
        "counts": {k: counts[k] for k in TRACKED},
        "per_day": {k: round(counts[k] / days, 2) if days else 0.0 for k in TRACKED},
        "before_log": before_log,
        "killed": killed,
        "killed_by_reload": killed_by_reload,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", default="2026-12-03")
    ap.add_argument("--state", default=os.environ.get("RAT_STATE_DIR") or str(Path.home() / ".local/state/rat"))
    a = ap.parse_args()
    st = Path(a.state)
    out = summarize(st / "wakeup_input_history", st / "runlog.jsonl", a.since)
    print(f"since {out['since']} · {out['days']} days · {out['inputs']} inputs")
    print(f"{'command':<14}{'count':>7}{'per day':>9}")
    for k in TRACKED:
        print(f"{k:<14}{out['counts'][k]:>7}{out['per_day'][k]:>9}")
    print("typed just before /log: " + ", ".join(f"{k} {n}" for k, n in out["before_log"].most_common(8)))
    print(f"runs killed: {out['killed']} · within {RELOAD_WINDOW.seconds}s after a /reload: {out['killed_by_reload']}")


if __name__ == "__main__":
    main()
