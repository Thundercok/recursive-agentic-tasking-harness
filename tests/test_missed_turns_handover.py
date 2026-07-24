"""A lane that comes back to a chat is told every turn it missed, not only the newest few cut short."""
from __future__ import annotations

from rat.prompting import missed_turns_prompt
from rat.store import SessionTurn


def _turn(i: int, response: str = "", check: bool | None = None) -> SessionTurn:
    return SessionTurn.make("agy-gemini", f"ask {i}.", response or f"answer {i}.", "verified", check_passed=check)


def test_every_missed_turn_is_at_least_one_line():
    p = missed_turns_prompt("next", [_turn(i) for i in range(11)])
    places = [p.index(f"answer {i}.") for i in range(11)]
    assert places == sorted(places)
    assert all(f"ask {i}." in p for i in range(11))
    assert "left out" not in p


def test_the_end_of_a_long_newest_answer_is_kept():
    p = missed_turns_prompt("next", [_turn(1, "It is the parser. " + "detail " * 600 + "Next step: rename load().")])
    assert "It is the parser." in p and "Next step: rename load()." in p
    assert "chars left out" in p


def test_what_did_not_fit_is_counted():
    p = missed_turns_prompt("next", [_turn(i, f"answer {i}. " + "word " * 200) for i in range(60)])
    assert len(p) < 4500
    assert "answer 59." in p and "answer 0." not in p
    shown = sum(f"answer {i}." in p for i in range(60))
    assert f"({60 - shown} older turns left out)" in p


def test_last_check_result_is_named():
    turns = [_turn(1, check=False), _turn(2, check=True), _turn(3)]
    assert "Project check after these turns: passed" in missed_turns_prompt("next", turns)
    assert "Project check after these turns: FAILED" in missed_turns_prompt("next", turns[:1])


def test_no_check_line_when_no_check_ran():
    assert "Project check" not in missed_turns_prompt("next", [_turn(1)])


def test_nothing_missed_returns_the_prompt_unchanged():
    assert missed_turns_prompt("next", []) == "next"
