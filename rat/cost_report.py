"""Dollars per day and model from runlog.jsonl (`cost_usd`, logged for Claude runs; other lanes and older rows have none)."""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta, timezone, tzinfo

from rat.runlog import RunLogEntry


def _local_day(stamp: str, tz: tzinfo | None) -> str:
    """The calendar day of a run-log timestamp (stored in UTC) in the user's time zone: by its UTC date, a run at
    6 am in UTC+7 counted under the day before."""
    try:
        ts = datetime.fromisoformat(stamp)
    except ValueError:
        return stamp[:10]
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    return ts.astimezone(tz).date().isoformat()


def summarize(entries: list[RunLogEntry], days: int = 7, now: datetime | None = None,
              tz: tzinfo | None = None) -> dict:
    """{"by_day": {day: {model: usd}}, "total": usd, "runs": n, "unpriced": n} for the last `days` days, by the
    calendar of `tz` (the machine's local time zone when None)."""
    now = (now or datetime.now(timezone.utc)).astimezone(tz)
    cutoff = (now - timedelta(days=days - 1)).date().isoformat()
    by_day: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    runs = unpriced = 0
    for e in entries:
        day = _local_day(e.timestamp, tz) if e.timestamp else ""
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


def summarize_resets(entries: list[RunLogEntry], resets: list[dict]) -> dict:
    """Join resets.jsonl to the run log by task_id: {reason: {n, trigger, next, base}} mean dollars per run.

    trigger = the run that hit the cap or streak, next = the next run of the same lane (the fresh thread),
    base = every priced run of that lane. `next` is from the same chat when the rows carry a chat_key (runs logged before that field fall back to any chat).
    """
    by_id = {e.task_id: i for i, e in enumerate(entries)}
    out: dict[str, dict] = {}
    for r in resets:
        i = by_id.get(r.get("task_id", ""))
        if i is None:
            continue
        lane = entries[i].agent
        chat = entries[i].chat_key or r.get("chat_key", "")
        nxt = next((e for e in entries[i + 1:] if e.agent == lane and (not chat or e.chat_key == chat)), None)
        d = out.setdefault(r.get("reason", "?"), {"n": 0, "trigger": [], "next": [], "base": []})
        d["n"] += 1
        if entries[i].cost_usd is not None:
            d["trigger"].append(entries[i].cost_usd)
        if nxt is not None and nxt.cost_usd is not None:
            d["next"].append(nxt.cost_usd)
        d["base"] += [e.cost_usd for e in entries if e.agent == lane and e.cost_usd is not None]
    mean = lambda xs: sum(xs) / len(xs) if xs else None  # noqa: E731
    return {k: {"n": v["n"], **{f: mean(v[f]) for f in ("trigger", "next", "base")}} for k, v in out.items()}


def format_resets(s: dict) -> str:
    if not s:
        return "no resets logged yet (a turn that stops on its cap, or the 3rd failure in a row, starts a fresh thread)"
    money = lambda x: "   n/a" if x is None else f"${x:5.2f}"  # noqa: E731
    lines = ["resets: mean $ per run (the run that triggered it, the next run of that lane, all runs of that lane)"]
    for reason, v in sorted(s.items()):
        lines.append(f"  {reason:12} x{v['n']:<4} trigger {money(v['trigger'])}  next {money(v['next'])}  all {money(v['base'])}")
    lines.append("  next < trigger means the fresh thread was cheaper; rows logged before chat_key can match another chat")
    return "\n".join(lines)
