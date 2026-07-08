"""Advanced vitals: prompt mix, check pass rate and fix retries, cache trend."""
from __future__ import annotations

from agent_p_core.health import evaluate_chat_health
from agent_p_core.prompting import CHECK_FIX_HEAD
from agent_p_core.store import SessionTurn


def _t(prompt="task", tokens=1000, cache=None, breakdown=None, check=None):
    return SessionTurn.make(
        agent="claude", prompt=prompt, response="ok", verdict="verified",
        tokens=tokens, context_tokens=tokens, cache_read_tokens=cache, breakdown=breakdown, check_passed=check,
    )


def test_prompt_mix_from_last_turn_breakdown() -> None:
    bd = {"user_request": 100, "context_history_state": 600, "radar": 300, "total": 1000}
    h = evaluate_chat_health([_t(breakdown=bd)], cap=180_000)
    assert h.prompt_mix == {"user_request": 10, "context_history_state": 60, "radar": 30}


def test_check_pass_rate_and_fix_retries() -> None:
    turns = [
        _t(check=True),
        _t(check=False),
        _t(prompt=f"{CHECK_FIX_HEAD} Fix the cause", check=True),
        _t(check=None),
    ]
    h = evaluate_chat_health(turns, cap=180_000)
    assert (h.check_n, h.check_pass_pct, h.fix_retries) == (3, 67, 1)
    assert "Checks: 2 of 3 passed recently · 1 auto-fix retry" in h.detail_lines()
    assert h.verdict() == "Chat is fine."


def test_cache_trend_up_and_down() -> None:
    up = [_t(cache=c) for c in (100, 200, 700, 800)]
    h = evaluate_chat_health(up, cap=180_000)
    assert h.cache_series == (10, 20, 70, 80) and h.cache_trend == "up"
    down = [_t(cache=c) for c in (800, 700, 200, 100)]
    assert evaluate_chat_health(down, cap=180_000).cache_trend == "down"


def test_no_data_shows_nothing_extra() -> None:
    h = evaluate_chat_health([_t()], cap=180_000)
    assert h.check_n == 0 and h.prompt_mix == {} and h.detail_lines() == ""
