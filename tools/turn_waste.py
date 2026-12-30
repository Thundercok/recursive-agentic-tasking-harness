"""How often RAT cut a run off, and what the runs cost, from the run log. One row of the log is one agent call.

Usage: uv run python tools/turn_waste.py [runlog.jsonl ...]   (default: this machine's run log)"""
from __future__ import annotations

import json
import sys
from pathlib import Path


def read_rows(path: Path) -> list[dict]:
    rows = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict):
            rows.append(row)
    return rows


def count(rows: list[dict]) -> dict[str, float]:
    """`cap_again`: cap stops whose previous run in the same chat was one too. `unpriced_claude`: Claude runs that used
    tokens and have no cost."""
    got = {"turns": len(rows), "cap_stops": 0, "cap_again": 0, "unpriced_claude": 0, "priced_usd": 0.0, "estimated_usd": 0.0}
    last: dict[str, bool] = {}
    for row in rows:
        capped = "turn_cap" in (row.get("reject_reason") or "")
        chat = row.get("chat_key") or ""
        got["cap_stops"] += capped
        got["cap_again"] += capped and bool(chat) and last.get(chat, False)
        last[chat] = capped
        cost = row.get("cost_usd")
        if cost is not None:
            got["estimated_usd" if row.get("cost_source") == "estimated" else "priced_usd"] += cost
        elif row.get("tokens") and str(row.get("agent", "")).startswith("claude"):
            got["unpriced_claude"] += 1
    return got


def main(argv: list[str]) -> None:
    paths = [Path(a) for a in argv]
    if not paths:
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        from rat.config import load_config

        paths = [load_config().runlog_file]
    rows = [row for path in paths for row in read_rows(path)]
    for key, value in count(rows).items():
        print(f"{key:<16}{value:.2f}" if key.endswith("_usd") else f"{key:<16}{value}")


if __name__ == "__main__":
    main(sys.argv[1:])
