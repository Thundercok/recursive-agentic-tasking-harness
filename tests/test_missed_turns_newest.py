"""A lane resuming its own thread is told the newest turns other agents answered, not only the oldest."""
from __future__ import annotations

from rat.prompting import missed_turns_prompt
from rat.store import SessionTurn


def test_newest_missed_turn_survives_a_long_older_one():
    missed = [
        SessionTurn.make("agy-gemini", "here is the stack trace:\n" + "frame\n" * 300, "it's the parser", "verified"),
        SessionTurn.make("agy-gemini", "ok, rename load() to read_config()", "renamed in 3 files", "verified"),
    ]
    p = missed_turns_prompt("now add a test for it", missed)
    assert "read_config" in p
    assert p.endswith("Current user request:\nnow add a test for it")


def test_missed_turns_stay_in_order():
    missed = [SessionTurn.make("agy", f"step {i}", f"done {i}", "verified") for i in range(3)]
    p = missed_turns_prompt("next", missed)
    assert p.index("step 0") < p.index("step 1") < p.index("step 2")
