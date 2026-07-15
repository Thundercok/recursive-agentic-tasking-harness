"""Live "switching to X" line and /route history."""
from __future__ import annotations

import re
from types import SimpleNamespace

from rat import route_control as rc

ANSI = re.compile(r"\x1b\[[0-9;]*m")


def _plain(s: str) -> str:
    return ANSI.sub("", s)


def test_switch_line_names_both_lanes_and_reason():
    s = _plain(rc.format_switch_line("ollama", "claude", "sonnet-5-5", "low confidence"))
    assert "ollama" in s and "claude" in s and "sonnet-5-5" in s and "low confidence" in s


def test_switch_line_without_model_or_reason():
    s = _plain(rc.format_switch_line("claude", "codex"))
    assert "codex" in s and "()" not in s and "None" not in s


def _row(agent, model, reason, role="primary", ts="2026-12-16T10:00:00+00:00", turn="t1"):
    return SimpleNamespace(agent=agent, model=model, route_reason=reason, role=role, timestamp=ts, turn_id=turn,
                           seconds=1.5)


def test_history_lists_last_n_newest_last():
    rows = [_row("claude", "sonnet-5-5", f"r{i}", turn=f"t{i}") for i in range(5)]
    out = _plain(rc.format_route_history(rows, 3))
    assert "r4" in out and "r2" in out and "r1" not in out
    assert out.index("r2") < out.index("r4")


def test_history_marks_non_primary_roles_and_default_model():
    out = _plain(rc.format_route_history([_row("claude", "", "why", role="escalation")], 5))
    assert "escalation" in out and "lane default" in out


def test_history_empty():
    assert "no turns" in _plain(rc.format_route_history([], 5))
