"""Per-turn prompt breakdown: computed, stored on the turn, and optional for old records."""

from __future__ import annotations

from rat.turn_context import prompt_breakdown as _prompt_breakdown
from rat.store import SessionTurn


def test_breakdown_reports_each_part() -> None:
    user = "fix the parser"
    context = "Conversation context from earlier turns.\n\nUser: x\n" + user
    radar = "Repo radar: parser.py#parse"
    final = "[REPLY STYLE: be brief]\n\n" + context + "\n\n" + radar

    b = _prompt_breakdown(user, context, radar, final)

    assert b["user_request"] > 0
    assert b["context_history_state"] > 0
    assert b["radar"] > 0
    assert b["framing_style_mode"] > 0
    assert b["total"] >= b["user_request"] + b["radar"]


def test_breakdown_without_radar_has_zero_radar() -> None:
    b = _prompt_breakdown("hi", "hi", "", "[REPLY STYLE: x]\n\nhi")
    assert b["radar"] == 0


def test_turn_stores_breakdown_and_defaults_to_none() -> None:
    with_b = SessionTurn.make(
        agent="agy-gemini", prompt="p", response="r", verdict="verified", breakdown={"total": 40}
    )
    assert with_b.breakdown == {"total": 40}

    without = SessionTurn.make(agent="a", prompt="p", response="r", verdict="v")
    assert without.breakdown is None
