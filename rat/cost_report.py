"""Dollars per day and model from runlog.jsonl (`cost_usd`, logged for Claude runs; other lanes and older rows have none)."""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta, timezone

from rat.runlog import RunLogEntry


def summarize(entries: list[RunLogEntry], days: int = 7, now: datetime | None = None) -> dict:
    """{"by_day": {day: {model: usd}}, "total": usd, "runs": n, "unpriced": n} for the last `days` UTC days."""
    now = now or datetime.now(timezone.utc)
    cutoff = (now - timedelta(days=days - 1)).date().isoformat()
    by_day: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    runs = unpriced = 0
    for e in entries:
        day = (e.timestamp or "")[:10]
        if not day or day < cutoff:
            continue
        if e.cost_usd is None:
            unpriced += 1
            continue
        runs += 1
        by_day[day][e.model or f"{e.agent} (default)"] += e.cost_usd
    total = sum(v for m in by_day.values() for v in m.values())
    return {"by_day": {d: dict(m) for d, m in sorted(by_day.items())}, "total": total, "runs": runs, "unpriced": unpriced}


def format_report(s: dict, days: int) -> str:
    lines = [f"cost, last {days} days: ${s['total']:.2f} over {s['runs']} priced runs"]
    for day, models in s["by_day"].items():
        lines.append(f"  {day}  ${sum(models.values()):7.2f}")
        for m, usd in sorted(models.items(), key=lambda x: -x[1]):
            lines.append(f"      {m:34} ${usd:7.2f}")
    if not s["by_day"]:
        lines.append("  no priced runs yet (Claude runs log cost_usd from now on)")
    if s["unpriced"]:
        lines.append(f"  {s['unpriced']} runs have no dollar figure (other lanes, or logged before cost_usd)")
    return "\n".join(lines)
