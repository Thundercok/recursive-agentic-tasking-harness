"""RAT's own check-fix retry prompts quote the failing test log; words in that log are not user corrections."""
from __future__ import annotations

from types import SimpleNamespace

from rat.health import evaluate_chat_health
from rat.prompting import check_fix_prompt
from rat.store import SessionTurn


def _fix(tail: str) -> str:
    return check_fix_prompt(SimpleNamespace(timed_out=False, exit_code=1, cmd="pytest -q", tail=tail), bypass_diet=True)


def test_check_fix_retries_are_not_corrections() -> None:
    turns = [
        SessionTurn.make("claude", "Add pagination to the /users endpoint", "done", "verified", check_passed=False),
        SessionTurn.make("claude", _fix("E   RuntimeError: worker broke during startup\n1 failed"), "fixed", "verified",
                         check_passed=False),
        SessionTurn.make("claude", _fix("E   ValueError: this config doesn't work with v2\n1 failed"), "fixed",
                         "verified", check_passed=True),
    ]
    h = evaluate_chat_health(turns, 180_000)
    assert (h.corrections, h.recent_corrections) == (0, 0)
    assert h.level == "ok"
