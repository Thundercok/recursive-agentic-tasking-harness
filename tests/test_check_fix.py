"""A failed project check after a build turn goes back to the agent once, with the check's output."""
from __future__ import annotations

import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.prompting import check_fix_prompt
from rat.verifier import CheckResult

FAIL = CheckResult("pytest -q", 1, 2.0, "E   assert 1 == 2\n1 failed")
PASS = CheckResult("pytest -q", 0, 2.0, "1 passed")


def _out(check, worktree=None, diff="", tokens=1000, agent="claude", exit_code=0, status="verified"):
    return SimpleNamespace(
        # exit 0 + verified: the turn itself went fine, only the project check failed (no haiku->sonnet escalation)
        check=check,
        response_text="",
        worktree_path=worktree,
        verdict=SimpleNamespace(status=status),
        result=SimpleNamespace(diff=diff, tokens=tokens, agent_name=agent, exit_code=exit_code, stopped_reason=""),
    )


@pytest.fixture(autouse=True)
def _no_escalation_by_default(monkeypatch):
    monkeypatch.setenv("RAT_ESCALATE_CHECK", "0")  # the retry tests below are about the single retry only


def _engine(tmp_path, replies):
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    prompts: list[str] = []
    leans: list[bool] = []
    pins: list = []

    def fake(prompt, workdir, *a, **kw):
        prompts.append(prompt)
        pins.append(kw.get("pinned_agent"))
        leans.append(bool(kw.get("lean")))
        return replies.pop(0)

    eng._leans = leans  # type: ignore[attr-defined]
    eng._pins = pins  # type: ignore[attr-defined]

    eng._execute_chat_turn = fake  # type: ignore[method-assign]
    return eng, prompts


def test_failed_check_is_sent_back_once(tmp_path: Path) -> None:
    eng, prompts = _engine(tmp_path, [_out(FAIL), _out(FAIL)])
    out = eng.execute_chat_turn("fix bug", tmp_path, "c", None)
    assert prompts[0] == "fix bug"
    assert prompts[1].startswith(check_fix_prompt(FAIL))
    assert out.check is FAIL  # still failing: shown on the card


def test_fix_retry_is_lean_and_carries_diff(tmp_path: Path) -> None:
    eng, prompts = _engine(tmp_path, [_out(FAIL, diff="+x = 1"), _out(PASS)])
    eng.execute_chat_turn("fix bug", tmp_path, "c", None)
    assert eng._leans == [False, True]  # retry skips history and radar
    assert "+x = 1" in prompts[1] and "assert 1 == 2" in prompts[1]


@pytest.mark.parametrize("first, kw, env", [
    (_out(PASS), {}, None),
    (_out(None), {}, None),
    (_out(FAIL, worktree=Path("/wt")), {}, None),
    (_out(FAIL), {}, "0"),
    (_out(FAIL), {"cancel_event": threading.Event()}, None),
])
def test_no_retry(tmp_path, monkeypatch, first, kw, env) -> None:
    if env is not None:
        monkeypatch.setenv("RAT_FIX_CHECK", env)
    if "cancel_event" in kw:
        kw["cancel_event"].set()
    eng, prompts = _engine(tmp_path, [first])
    eng.execute_chat_turn("fix bug", tmp_path, "c", None, **kw)
    assert prompts == ["fix bug"]


def test_fix_prompt_has_command_exit_and_output() -> None:
    p = check_fix_prompt(FAIL)
    assert "pytest -q" in p and "exit 1" in p and "assert 1 == 2" in p


def test_second_failure_escalates_to_another_lane(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_ESCALATE_CHECK", "1")
    eng, prompts = _engine(tmp_path, [_out(FAIL), _out(FAIL, diff="+x = 2"), _out(PASS, agent="agy-gemini")])
    monkeypatch.setattr(eng, "_escalation_lane", lambda tried: "agy-gemini" if tried == "claude" else None)
    out = eng.execute_chat_turn("fix bug", tmp_path, "c", None)
    assert out.check is PASS and eng._pins[2] == "agy-gemini"
    assert "fix bug" in prompts[2] and "assert 1 == 2" in prompts[2] and "+x = 2" in prompts[2]  # new lane sees the task
    assert eng._leans[2] is False


def test_no_escalation_when_retry_passes_or_budget_spent_or_no_lane(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_ESCALATE_CHECK", "1")
    monkeypatch.setenv("RAT_LOOP_TOKEN_BUDGET", "1500")
    cases = [
        ([_out(FAIL), _out(PASS)], "agy-gemini"),  # retry fixed it
        ([_out(FAIL), _out(FAIL)], "agy-gemini"),  # 2 x 1000 tokens >= 1500 budget
    ]
    for replies, lane in cases:
        eng, prompts = _engine(tmp_path, replies)
        monkeypatch.setattr(eng, "_escalation_lane", lambda tried, lane=lane: lane)
        eng.execute_chat_turn("fix bug", tmp_path, "c", None)
        assert len(prompts) == 2
    monkeypatch.setenv("RAT_LOOP_TOKEN_BUDGET", "10000")
    eng, prompts = _engine(tmp_path, [_out(FAIL), _out(FAIL)])
    monkeypatch.setattr(eng, "_escalation_lane", lambda tried: None)  # nothing else available
    eng.execute_chat_turn("fix bug", tmp_path, "c", None)
    assert len(prompts) == 2
