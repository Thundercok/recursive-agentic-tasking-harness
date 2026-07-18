"""An earlier turn whose prompt held a big attachment or pasted log is not resent whole in every later prompt."""
from __future__ import annotations

from rat.prompting import build_contextual_prompt, missed_turns_prompt
from rat.store import SessionTurn


def _big_turn() -> SessionTurn:
    return SessionTurn.make("claude", "here is the log:\n" + "E: failure line\n" * 4000 + "what broke?", "Fixed it.", "verified")


def test_history_block_clips_a_huge_prompt():
    p = build_contextual_prompt("now add a test", [_big_turn()], max_chars=2400)
    assert len(p) < 6000
    assert "here is the log" in p and "what broke?" in p and "left out" in p


def test_missed_turns_clip_a_huge_prompt():
    p = missed_turns_prompt("now add a test", [_big_turn()])
    assert len(p) < 4000 and "what broke?" in p
