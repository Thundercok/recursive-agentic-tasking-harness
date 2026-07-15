"""Fill `cost_usd` on old runlog rows from the raw Claude logs (the result event's `total_cost_usd`). Safe to rerun."""
from __future__ import annotations

import json
import math
import os
import shutil
import tempfile
from pathlib import Path

from rat.jsonio import jsonl_lines
from rat.log import warn

try:
    import fcntl
except ImportError:  # Windows: no flock
    fcntl = None  # type: ignore[assignment]



def result_cost(ev: dict) -> float | None:
    """Dollars for the run that ended with this `result` event.

    `total_cost_usd` is cumulative for the whole process, so on a persistent session it counts every earlier turn too.
    `model_usage_since_last_result` is the per-run figure; None when the event has neither a usable field."""
    mu = ev.get("model_usage_since_last_result")
    if isinstance(mu, dict) and mu:
        vals = [u.get("costUSD") for u in mu.values() if isinstance(u, dict)]
        if all(isinstance(v, (int, float)) for v in vals):
            return float(sum(vals))
    return None


MAX_RUN_COST_USD = 25.0  # one run above this is almost surely an accounting bug (9x and cumulative totals happened)


def sane_cost(cost: float | None, ceiling: float | None = None) -> float | None:
    """`cost` unchanged, or None (with a warning) when it is negative, not finite, or above the per-run ceiling.
    The ceiling is `RAT_MAX_RUN_COST_USD` (0 disables) or MAX_RUN_COST_USD."""
    if cost is None:
        return None
    if ceiling is None:
        try:
            ceiling = float(os.environ.get("RAT_MAX_RUN_COST_USD", MAX_RUN_COST_USD))
        except ValueError:
            ceiling = MAX_RUN_COST_USD
    if not math.isfinite(cost) or cost < 0 or (ceiling > 0 and cost > ceiling):
        warn("cost_backfill: dropped implausible run cost %r (ceiling %s)", cost, ceiling)
        return None
    return cost


def raw_cost(path: str) -> float | None:
    """Dollars of the last run in one raw log's stdout; None if absent or unreadable."""
    try:
        out = json.loads(Path(path).read_text(encoding="utf-8")).get("stdout", "")
    except (OSError, ValueError, AttributeError):
        warn("cost_backfill: unreadable raw log %s", path)
        return None
    cost = None
    for ln in jsonl_lines(out if isinstance(out, str) else ""):
        if '"type":"result"' not in ln.replace(" ", ""):
            continue
        try:
            ev = json.loads(ln)
        except ValueError:
            continue
        if isinstance(ev, dict) and ev.get("type") == "result":
            c = sane_cost(result_cost(ev))
            cost = c if c is not None else cost
    return cost


def backfill(runlog: Path) -> dict:
    """Rewrite `runlog` with cost_usd filled where it is missing; keeps `runlog.bak` first. Returns counts.

    The raw logs are read without a lock (slow); the rewrite then holds the lock `runlog.append_entry` takes and
    re-reads the file, so a run logged meanwhile is kept."""
    updates: dict[str, str] = {}
    filled = skipped = 0
    for ln in jsonl_lines(runlog.read_text(encoding="utf-8")):
        if not ln.strip() or ln in updates:
            continue
        try:
            row = json.loads(ln)
        except ValueError:
            continue
        if row.get("cost_usd") is None and row.get("agent") == "claude_code":
            cost = next((c for p in row.get("raw_log_paths") or [] if (c := raw_cost(p)) is not None), None)
            if cost is None:
                skipped += 1
            else:
                row["cost_usd"] = cost
                filled += 1
                updates[ln] = json.dumps(row, ensure_ascii=False)
    if filled:
        with runlog.open("a", encoding="utf-8") as held:
            if fcntl is not None:
                fcntl.flock(held, fcntl.LOCK_EX)  # released on close, after the replace
            lines = jsonl_lines(runlog.read_text(encoding="utf-8"))
            out = [updates.get(ln, ln) for ln in lines if ln.strip()]
            shutil.copy2(runlog, runlog.with_suffix(".jsonl.bak"))
            fd, tmp = tempfile.mkstemp(dir=runlog.parent, suffix=".tmp")
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write("\n".join(out) + "\n")
            os.replace(tmp, runlog)
    return {"filled": filled, "no_cost_in_raw": skipped}
