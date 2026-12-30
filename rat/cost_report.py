"""Dollars per day and model from runlog.jsonl (`cost_usd`, logged for Claude runs; other lanes and older rows have none)."""
from __future__ import annotations

import json
import time
from pathlib import Path
from collections import defaultdict
from datetime import datetime, timedelta, timezone, tzinfo

from rat.lanes import lane_name
from rat.runlog import RunLogEntry

# Lanes whose logged `tokens` is the last call's context window, not the run's burn.
_CONTEXT_LANES = frozenset({"claude_code"})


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
    """{"by_day": {day: {model: usd}}, "total": usd, "runs": n, "unpriced": n, "estimated": usd} for the last `days` days, by the
    calendar of `tz` (the machine's local time zone when None)."""
    now = (now or datetime.now(timezone.utc)).astimezone(tz)
    cutoff = (now - timedelta(days=days - 1)).date().isoformat()
    by_day: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    runs = unpriced = 0
    estimated = 0.0
    for e in entries:
        day = _local_day(e.timestamp, tz) if e.timestamp else ""
        if not day or day < cutoff:
            continue
        if e.cost_usd is None:
            unpriced += 1
            continue
        runs += 1
        estimated += e.cost_usd if e.cost_source == "estimated" else 0.0
        by_day[day][e.model or f"{lane_name(e.agent)} (default)"] += e.cost_usd
    total = sum(v for m in by_day.values() for v in m.values())
    return {"by_day": {d: dict(m) for d, m in sorted(by_day.items())}, "total": total, "runs": runs, "unpriced": unpriced,
            "estimated": estimated}


def format_report(s: dict, days: int) -> str:
    lines = [f"cost, last {days} days: ${s['total']:.2f} over {s['runs']} priced runs"]
    if s.get("estimated"):
        lines.append(f"  of which ${s['estimated']:.2f} estimated: runs RAT stopped, which report no price")
    for day, models in s["by_day"].items():
        lines.append(f"  {day}  ${sum(models.values()):7.2f}")
        for m, usd in sorted(models.items(), key=lambda x: -x[1]):
            lines.append(f"      {m:34} ${usd:7.2f}")
    if not s["by_day"]:
        lines.append("  no priced runs yet (Claude runs log cost_usd from now on)")
    if s["unpriced"]:
        lines.append(f"  {s['unpriced']} runs have no dollar figure (other lanes, or logged before cost_usd)")
    return "\n".join(lines)


def summarize_lane_tier(entries: list[RunLogEntry], days: int = 7, now: datetime | None = None,
                        tz: tzinfo | None = None) -> dict:
    """{(lane, tier): {runs, tokens, usd, unpriced}} for the last `days` days. usd sums priced runs only; tier is
    "?" for rows logged before tiers were recorded (or pinned lanes then)."""
    now = (now or datetime.now(timezone.utc)).astimezone(tz)
    cutoff = (now - timedelta(days=days - 1)).date().isoformat()
    out: dict[tuple[str, str], dict] = {}
    for e in entries:
        day = _local_day(e.timestamp, tz) if e.timestamp else ""
        if not day or day < cutoff:
            continue
        d = out.setdefault((e.agent, e.task_tier or "?"), {"runs": 0, "tokens": 0, "usd": 0.0, "unpriced": 0,
                                                           "billable": 0, "billable_runs": 0})
        d["runs"] += 1
        d["tokens"] += e.tokens or 0
        if e.billable_tokens is not None:
            d["billable"] += e.billable_tokens
            d["billable_runs"] += 1
        if e.cost_usd is None:
            d["unpriced"] += 1
        else:
            d["usd"] += e.cost_usd
    return dict(sorted(out.items(), key=lambda kv: -kv[1]["tokens"]))


def lane_windows(store, lanes: tuple[str, ...] = ("agy-claude", "agy-gemini"), now: float | None = None) -> dict[str, dict]:
    """{lane: {h5_used, d7_used, h5_reset, d7_reset}}: % used now (spend since the last reading included) and the
    epoch seconds each window reopens (h5 falls back to reading time + 5h, as the roll-over does). Missing = None."""
    now = time.time() if now is None else now
    limits = store.read_agy_limits()
    out: dict[str, dict] = {}
    for lane in lanes:
        entry = limits.get(lane)
        if not isinstance(entry, dict):
            continue
        d7, h5 = store.effective_agy_quota(lane)
        h5_reset = entry.get("five_hour_resets_at")
        if not isinstance(h5_reset, (int, float)) and entry.get("updated_at") and entry.get("five_hour_rem") is not None:
            h5_reset = int(entry["updated_at"]) + 5 * 3600
        d7_reset = entry.get("seven_day_resets_at")
        out[lane] = {
            "h5_used": None if h5 is None else 100.0 - h5, "d7_used": None if d7 is None else 100.0 - d7,
            "h5_reset": h5_reset if isinstance(h5_reset, (int, float)) else None,
            "d7_reset": d7_reset if isinstance(d7_reset, (int, float)) else None,
        }
    return out


def claude_window(store, now: float | None = None) -> dict[str, dict]:
    """The Claude Code lane's windows as {"claude_code": {h5_used, d7_used, h5_reset, d7_reset}}, from the cached
    snapshot. A window past its reset reads 0% used with no reset time (the next reading will set it)."""
    now = time.time() if now is None else now
    h5_rem, d7_rem = store.read_claude_limits()
    if h5_rem is None and d7_rem is None:
        return {}
    try:
        raw = json.loads(store.cfg.claude_limits_file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raw = {}
    resets = {k: raw.get(k) if isinstance(raw.get(k), (int, float)) and raw.get(k) > now else None
              for k in ("five_hour_resets_at", "seven_day_resets_at")}
    return {"claude_code": {
        "h5_used": None if h5_rem is None else 100.0 - h5_rem, "d7_used": None if d7_rem is None else 100.0 - d7_rem,
        "h5_reset": resets["five_hour_resets_at"], "d7_reset": resets["seven_day_resets_at"],
    }}


def summarize_claude_share(entries: list[RunLogEntry], days: int = 7, now: datetime | None = None,
                           tz: tzinfo | None = None) -> dict[str, dict]:
    """{model: {runs, share}} for Claude Code runs in the last `days` days. `share` is the fraction (0-1) of the
    lane's burn the model caused, weighted by the CLI's reported cost: the only per-run figure that prices Opus,
    Sonnet and Haiku against each other (`tokens` is a context window, not burn). Unpriced runs add to `runs` only."""
    now = (now or datetime.now(timezone.utc)).astimezone(tz)
    cutoff = (now - timedelta(days=days - 1)).date().isoformat()
    runs: dict[str, int] = defaultdict(int)
    weight: dict[str, float] = defaultdict(float)
    for e in entries:
        day = _local_day(e.timestamp, tz) if e.timestamp else ""
        if e.agent != "claude_code" or not day or day < cutoff:
            continue
        m = e.model or "default"
        runs[m] += 1
        weight[m] += e.cost_usd or 0.0
    total = sum(weight.values())
    out = {m: {"runs": runs[m], "share": (weight[m] / total if total else 0.0)} for m in runs}
    return dict(sorted(out.items(), key=lambda kv: -kv[1]["share"]))


def _window(used: float | None, reset: float | None, now: float, label: str, fmt: str) -> str:
    if used is None:
        return f"{label} n/a"
    if reset is None:
        return f"{label} {used:.0f}% used"
    if reset <= now:
        return f"{label} {used:.0f}% used, reset passed (reads 0% on next sync)"
    return f"{label} {used:.0f}% used, resets {datetime.fromtimestamp(reset).strftime(fmt)}"


def format_lane_tier(s: dict, days: int, tokens_per_pct: dict[str, int] | None = None,
                     windows: dict[str, dict] | None = None, now: float | None = None,
                     claude_share: dict[str, dict] | None = None) -> str:
    """Billable tokens as an estimated share of the weekly quota. `tokens_per_pct` is each AGY lane's calibrated
    tokens-per-1%-of-7d (from agy_limits.json), which counts cache reads at 0.1x, so the share uses `billable`, not
    the raw total. Rows logged before `billable_tokens` existed can't be weighted: they are left out, and a share
    built from only some rows of a lane is marked `+` (at least). Lanes without a calibration show n/a."""
    if not s:
        return f"no runs in the last {days} days"
    tpp = tokens_per_pct or {}
    lines = [f"by lane and tier, last {days} days (tokens are provider-reported, cache reads included)",
             f"  {'lane':12} {'tier':8} {'runs':>5} {'tokens':>11} {'~% of wk':>9}"]
    for (lane, tier), d in s.items():
        if not tpp.get(lane) or not d["billable_runs"]:
            pct = "n/a"
        else:
            pct = f"{d['billable'] / tpp[lane]:.1f}%" + ("+" if d["billable_runs"] < d["runs"] else "")
        tok = "-" if lane in _CONTEXT_LANES else f"{d['tokens']:,}"  # a Claude run's `tokens` is its context size
        lines.append(f"  {lane_name(lane):12} {tier:8} {d['runs']:>5} {tok:>11} {pct:>9}")
    lines.append("  ~% of wk = billable tokens (cache reads at 0.1x) / tokens-per-1%; RAT turns only, not IDE or CLI sessions;"
                 " + = some older rows lack billable tokens; - = context size, not burn (see below)")
    if claude_share:
        parts = " | ".join(f"{m} {v['share']:.0%} ({v['runs']} runs)" for m, v in claude_share.items())
        lines.append(f"  claude burn by model: {parts}  (weighted by CLI-reported cost)")
    now = time.time() if now is None else now
    for lane, w in (windows or {}).items():
        lines.append(f"  {lane_name(lane):12} {_window(w['h5_used'], w['h5_reset'], now, '5h', '%H:%M')} | "
                     f"{_window(w['d7_used'], w['d7_reset'], now, '7d', '%a %H:%M')}")
    return "\n".join(lines)


def top_burners(maps: dict[str, dict[str, int]], n: int = 10) -> dict:
    """{family: {total, convs, top: [(conversation id, tokens)]}} from per-transcript token totals (last 7 days)."""
    out = {}
    for fam, m in maps.items():
        ranked = sorted(m.items(), key=lambda kv: -kv[1])
        # transcript path: <brain>/<conversation-id>/.system_generated/logs/transcript.jsonl
        top = [(Path(p).parents[2].name, t) for p, t in ranked[:n]]
        out[fam] = {"total": sum(m.values()), "convs": len(m), "top": top}
    return out


def format_burn(s: dict) -> str:
    lines = ["IDE and CLI token burn, last 7 days (cache reads weighted 0.1x, as the quota counts them)"]
    for fam, d in s.items():
        if not d["convs"]:
            lines.append(f"  {fam}: no conversations")
            continue
        top_sum = sum(t for _, t in d["top"])
        lines.append(f"  {fam}: {d['total']:,} tokens over {d['convs']} conversations; top {len(d['top'])} = "
                     f"{100 * top_sum / d['total']:.0f}%")
        for cid, t in d["top"]:
            lines.append(f"    {cid}  {t:>11,}  {100 * t / d['total']:4.1f}%")
    lines.append("  a few giant sessions = long chats carrying context; many small ones = too many sessions")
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
