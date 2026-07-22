"""Append-only JSONL of fresh-thread resets forced by a cost guard, so their effect can be measured."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path


def append_reset(path: Path, *, task_id: str, agent: str, chat_key: str, reason: str) -> None:
    """One row per reset. `reason` is fail_streak or lost_session; `task_id` matches the run-log row of the turn that triggered it."""
    row = {
        "timestamp": datetime.now(timezone.utc).isoformat(), "task_id": task_id,
        "agent": agent, "chat_key": chat_key, "reason": reason,
    }
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
    except OSError:
        pass  # best effort: never fail a turn over a log


def read_resets(path: Path) -> list[dict]:
    """Every row of resets.jsonl; unreadable lines and a missing file are skipped."""
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return []
    rows = []
    for ln in lines:
        try:
            r = json.loads(ln)
        except json.JSONDecodeError:
            continue
        if isinstance(r, dict):
            rows.append(r)
    return rows
