"""Turns left: what each usage limit is still good for. Read by `GET /api/rat/vitals` for the Web Desk.

A percentage does not say how much work it buys, so the past readings (`quota_samples.json`) are set against the turns
in the run log: how many percent one turn took, and so how many turns the rest is good for. No estimate is given until
enough turns were measured.
"""
from __future__ import annotations

import time
from bisect import bisect_right
from collections.abc import Sequence
from datetime import datetime

from rat.config import WakeupConfig
from rat.lanes import quota_pool
from rat.quota_screen import PoolQuota, build_quota_report
from rat.runlog import read_entries
from rat.store import WorkspaceStore

MIN_TURNS = 10  # fewer measured turns than this give no estimate
MAX_GAP_S = 3600  # readings further apart also hold what was spent outside RAT
_LOG_ROWS = 3000


def cost_per_turn(samples: Sequence[Sequence[float | None]], turn_ends: Sequence[float], col: int) -> float | None:
    """Average percent of one window (`col` 1 = 5h, 2 = week) that a turn takes, or None when too little was measured.
    `turn_ends` is sorted. A rise between two readings is a reset, so that pair is left out. So is the steepest tenth
    of the pairs: Claude used outside RAT drains the same limit, and one such jump doubled the average."""
    pairs: list[tuple[float, int]] = []  # (percent used, turns)
    for a, b in zip(samples, samples[1:]):
        if a[col] is None or b[col] is None or b[0] - a[0] > MAX_GAP_S or b[col] > a[col]:
            continue
        n = bisect_right(turn_ends, b[0]) - bisect_right(turn_ends, a[0])
        if n > 0:
            pairs.append((a[col] - b[col], n))
    pairs.sort(key=lambda p: p[0] / p[1])
    pairs = pairs[:len(pairs) - len(pairs) // 10]
    used, turns = sum(p[0] for p in pairs), sum(p[1] for p in pairs)
    return used / turns if turns >= MIN_TURNS and used > 0 else None


def _log(cfg: WakeupConfig) -> tuple[dict[str, list[float]], dict[str, list[tuple[float, float]]]]:
    """Per pool: when each turn ended, and (time, dollars) of each priced run. A turn can hold several model calls;
    it counts once, at its last one."""
    last: dict[tuple[str, str], float] = {}
    spent: dict[str, list[tuple[float, float]]] = {}
    for e in read_entries(cfg.runlog_file, last=_LOG_ROWS):
        pool = quota_pool(e.agent, getattr(e, "model", None))
        if pool is None:
            continue
        try:
            at = datetime.fromisoformat(str(e.timestamp)).timestamp()
        except ValueError:
            continue
        key = (pool, str(getattr(e, "turn_id", "") or e.task_id))
        last[key] = max(at, last.get(key, 0.0))
        if isinstance(e.cost_usd, (int, float)) and e.cost_usd > 0 and e.cost_source != "table":
            spent.setdefault(pool, []).append((at, float(e.cost_usd)))
    ends: dict[str, list[float]] = {}
    for (pool, _), at in last.items():
        ends.setdefault(pool, []).append(at)
    return {pool: sorted(v) for pool, v in ends.items()}, spent


def _empty_since(samples: Sequence[Sequence[float | None]]) -> float | None:
    """When the current stretch of readings at 0% began; None when the last reading still had something left."""
    since = None
    for r in reversed(samples):
        if not any(v is not None and v <= 0 for v in r[1:3]):
            break
        since = r[0]
    return since


def _row(q: PoolQuota, samples: Sequence[Sequence[float | None]], ends: Sequence[float],
         spent: Sequence[tuple[float, float]], credits: int | None, now: float) -> dict:
    h5, d7 = q.h5_rem, q.d7_rem
    cost5, cost7 = cost_per_turn(samples, ends, 1), cost_per_turn(samples, ends, 2)
    week_turns = int(d7 / cost7) if d7 is not None and cost7 else None
    now_turns = int(h5 / cost5) if h5 is not None and cost5 else None
    # Without an estimate of turns the lower percentage decides: 100% of five hours is little when the week has 7%
    by_week = d7 is not None and (h5 is None or (now_turns is None and d7 < h5))
    now_pct = d7 if by_week else h5
    week_first = by_week or (d7 is not None and d7 <= 0)  # an empty week stops the 5h window too
    if d7 is not None and d7 <= 0:
        now_turns, now_pct = 0, 0.0
    elif now_turns is not None and week_turns is not None and week_turns < now_turns:
        now_pct = week_turns * cost5  # the week ends before the 5h window does
        now_turns, week_first = week_turns, True
    reset_in = q.d7_reset_in if week_first else q.h5_reset_in
    since = _empty_since(samples) if q.status == "blocked" else None
    return {
        "pool": q.pool,
        "status": q.status,
        "nowTurns": now_turns,
        "nowPct": now_pct,
        "weekTurns": week_turns,
        "weekPct": d7,
        "fiveHourPct": h5,
        "refillAt": round(now + reset_in) if reset_in and now_pct is not None and now_pct < 100 else None,
        "ageSeconds": q.age_s,
        # Claude Code prices each run at API rates, which is what a run past the limit is billed at.
        "paidUsd": round(sum(usd for at, usd in spent if at > since), 2) if since is not None else 0,
        "creditsLeft": credits if q.status == "blocked" and q.pool.startswith("agy-") else None,
    }


def turns_left(store: WorkspaceStore, cfg: WakeupConfig, now: float | None = None) -> list[dict]:
    """One row per usage limit, in the quota screen's order."""
    now = time.time() if now is None else now
    ends, spent = _log(cfg)
    credits = store.read_credits()
    return [_row(q, store.quota_samples(q.pool), ends.get(q.pool, []), spent.get(q.pool, []), credits, now)
            for q in build_quota_report(store, cfg, now)]
