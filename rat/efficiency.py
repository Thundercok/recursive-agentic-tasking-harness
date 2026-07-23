"""Efficiency report over the run log: calls, retries, escalations, completion, and actual vs estimated tokens.

Reads `runlog.jsonl` only. Rows written before the resource-policy fields existed count as calls with no turn id,
and their tokens are reported as they were recorded.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field

from rat.lanes import lane_name
from rat.runlog import RunLogEntry


@dataclass
class LaneStats:
    calls: int = 0
    turns: set[str] = field(default_factory=set)
    actual_tokens: int = 0  # provider-reported
    est_tokens: int = 0  # len/4 estimate, prompt + response
    completed: int = 0
    completion_known: int = 0  # calls that recorded whether they completed (rows before that field do not)
    escalations: int = 0
    check_fix: int = 0
    seconds: float = 0.0


@dataclass(frozen=True)
class EfficiencyReport:
    total_calls: int
    total_turns: int
    legacy_calls: int  # rows with no turn id (written before turn tracking)
    by_lane: dict[str, LaneStats]
    actual_tokens: int
    est_tokens: int
    escalations: int
    check_fix_retries: int
    recent: tuple[RunLogEntry, ...]


def summarize(entries: list[RunLogEntry], recent: int = 10) -> EfficiencyReport:
    by_lane: dict[str, LaneStats] = defaultdict(LaneStats)
    turns: set[str] = set()
    legacy = 0
    for e in entries:
        s = by_lane[e.agent]
        s.calls += 1
        s.seconds += float(e.seconds or 0.0)
        # Rows written before token_source existed only ever got `tokens` from provider usage, so an int there is actual.
        if (e.token_source == "actual" or (e.token_source == "" and isinstance(e.tokens, int))) and isinstance(e.tokens, int):
            s.actual_tokens += e.tokens
        if isinstance(e.est_tokens, int):
            s.est_tokens += e.est_tokens
        if e.completed is not None:
            s.completion_known += 1
        if e.completed:
            s.completed += 1
        if e.role == "escalation":
            s.escalations += 1
        if e.role == "check_fix":
            s.check_fix += 1
        if e.turn_id:
            s.turns.add(e.turn_id)
            turns.add(e.turn_id)
        else:
            legacy += 1
    return EfficiencyReport(
        total_calls=len(entries),
        total_turns=len(turns),
        legacy_calls=legacy,
        by_lane=dict(by_lane),
        actual_tokens=sum(s.actual_tokens for s in by_lane.values()),
        est_tokens=sum(s.est_tokens for s in by_lane.values()),
        escalations=sum(s.escalations for s in by_lane.values()),
        check_fix_retries=sum(s.check_fix for s in by_lane.values()),
        recent=tuple(entries[-recent:] if recent > 0 else ()),
    )


def format_report(rep: EfficiencyReport) -> str:
    if rep.total_calls == 0:
        return "no runs logged yet"
    lines = [
        f"calls {rep.total_calls} · turns {rep.total_turns} · escalations {rep.escalations} · "
        f"check-fix retries {rep.check_fix_retries}",
        f"tokens: actual {rep.actual_tokens:,} (provider-reported) · estimated {rep.est_tokens:,} (len/4, not a count)",
    ]
    if rep.legacy_calls:
        lines.append(f"{rep.legacy_calls} calls have no turn id (races or rows from before turn tracking)")
    lines.append("")
    lines.append(f"{'lane':<12} {'calls':>5} {'done%':>6} {'actual tok':>11} {'est tok':>9} {'avg s':>7}")
    for name, s in sorted(rep.by_lane.items(), key=lambda kv: -kv[1].calls):
        done = f"{100.0 * s.completed / s.completion_known:>5.0f}%" if s.completion_known else f"{'-':>6}"
        avg = s.seconds / s.calls if s.calls else 0.0
        lines.append(f"{lane_name(name):<12} {s.calls:>5} {done} {s.actual_tokens:>11,} {s.est_tokens:>9,} {avg:>7.1f}")
    if rep.recent:
        lines.append("")
        lines.append("recent calls (why this lane):")
        for e in rep.recent:
            tier = e.task_tier or "-"
            role = "" if e.role in ("", "primary") else f" [{e.role}]"
            why = e.route_reason or "no reason recorded"
            done = "ok" if e.completed else ("-" if e.completed is None else "failed")
            lines.append(f"  {lane_name(e.agent)}{role} · tier {tier} · {done} · {why}")
    return "\n".join(lines)
