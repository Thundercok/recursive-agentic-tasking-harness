"""The turn footer says which model and effort ran, and why that lane was picked."""
from __future__ import annotations

import re
from pathlib import Path

from rat.adapters.base import AgentResult
from rat.outcomes import TurnOutcome
from rat.ui.blocks import format_turn_footer
from rat.verifier import VerificationReport

ANSI = re.compile(r"\x1b\[[0-9;]*m")


def _out(**kw) -> TurnOutcome:
    res = AgentResult(stdout="", stderr="", exit_code=0, diff="", agent_name="claude", wall_seconds=2.0)
    return TurnOutcome("t", res, VerificationReport(status="verified"), Path("r.json"), "ok", **kw)


def _plain(out) -> str:
    return ANSI.sub("", format_turn_footer(out, width=100))


def test_footer_names_model_effort_and_reason():
    text = _plain(_out(model="sonnet-5-5", effort="high", route_reason="light task, cheapest lane"))
    assert "claude" in text and "sonnet-5-5" in text and "high" in text and "light task, cheapest lane" in text
    assert text.count("\n") == 0  # still one quiet line


def test_footer_unchanged_without_route_data():
    text = _plain(_out())
    assert "claude" in text and "·" in text and "()" not in text


def test_long_reason_is_shortened():
    text = _plain(_out(model="m", route_reason="x" * 200))
    assert len(text) < 140


def test_footer_shows_what_it_changed_from():
    out = _out(model="sonnet-5-5", effort="high")
    text = ANSI.sub("", format_turn_footer(out, width=100, prev=("agy-gemini", "neon-medium", "medium")))
    assert "⇄ was agy-gemini · neon-medium · medium" in text and "\n" not in text


def test_footer_silent_when_route_is_the_same():
    out = _out(model="sonnet-5-5", effort="high")
    text = ANSI.sub("", format_turn_footer(out, width=100, prev=("claude", "sonnet-5-5", "high")))
    assert "was" not in text


def test_header_badge_marks_only_what_is_pinned():
    # effort and mode moved to the prompt ("build·high ❯"), so the header badge no longer repeats them
    from rat.session import SessionConfig
    from rat.ui.blocks import route_badge
    pinned = ANSI.sub("", route_badge(SessionConfig("claude", "sonnet-5-5", "build", "medium")))
    assert "claude" in pinned and "pinned" in pinned and "sonnet" in pinned and "medium" not in pinned
    assert route_badge(SessionConfig(None, None, "build", "high")) == ""
