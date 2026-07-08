"""A failed project check after a build turn goes back to the agent once, with the check's output."""
from __future__ import annotations

import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat_core.config import WakeupConfig
from rat_core.engine import WakeupEngine
from rat_core.prompting import check_fix_prompt
from rat_core.verifier import CheckResult

FAIL = CheckResult("pytest -q", 1, 2.0, "E   assert 1 == 2\n1 failed")
PASS = CheckResult("pytest -q", 0, 2.0, "1 passed")


def _out(check, worktree=None, diff=""):
    return SimpleNamespace(check=check, worktree_path=worktree, result=SimpleNamespace(diff=diff))


def _engine(tmp_path, replies):
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    prompts: list[str] = []
    leans: list[bool] = []

    def fake(prompt, workdir, *a, **kw):
        prompts.append(prompt)
        leans.append(bool(kw.get("lean")))
        return replies.pop(0)

    eng._leans = leans  # type: ignore[attr-defined]

    eng._execute_chat_turn = fake  # type: ignore[method-assign]
    return eng, prompts


def test_failed_check_is_sent_back_once(tmp_path: Path) -> None:
    eng, prompts = _engine(tmp_path, [_out(FAIL), _out(FAIL)])
    out = eng.execute_chat_turn("fix bug", tmp_path, "c", None)
    assert prompts[0] == "fix bug"
    assert prompts[1].startswith(check_fix_prompt(FAIL))
    assert out.check is FAIL  # still failing: shown on the card, no third try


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
