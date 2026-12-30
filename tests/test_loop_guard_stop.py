"""A loop-guard stop is rat stopping the run, like a cap stop: not a failed run. It does not send the turn to a
stronger model and does not count toward the fail streak that starts a fresh thread."""
from __future__ import annotations

from pathlib import Path

import pytest

from rat import turn_context as tcx
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.outcomes import TurnOutcome
from rat.store import WorkspaceStore
from rat.turn_budget import FailStreaks, turn_failed
from rat.verifier import VerificationReport

LOOP = "loop_guard"


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    for name in ("RAT_FIX_CHECK", "RAT_ESCALATE_CHECK", "RAT_AUTO_CONTINUE", "RAT_LOOP_TOKEN_BUDGET",
                 "RAT_CLAUDE_DEFAULT_MODEL", "RAT_FAIL_STREAK"):
        monkeypatch.delenv(name, raising=False)


def _out(*, exit_code=-15, status="rejected", stopped=LOOP, conv="conv-new") -> TurnOutcome:
    # the adapter kills the CLI's process group, so the exit code is the signal's
    res = AgentResult(stdout="", stderr="", exit_code=exit_code, diff="", agent_name="claude", tokens=1000,
                      stopped_reason=stopped, stopped_detail="Bash repeated 3 times", conversation_id=conv)
    return TurnOutcome("t", res, VerificationReport(status=status), Path("raw"), "partial answer")


def test_turn_failed_is_false_for_a_loop_guard_stop():
    assert turn_failed(-15, "rejected", LOOP) is False
    assert turn_failed(143, "verified", LOOP) is False
    assert turn_failed(1, "verified", "") is True  # a real failure still is one


def test_a_loop_guard_stop_of_unpinned_haiku_is_not_sent_to_sonnet(tmp_path):
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    calls: list[dict] = []

    def attempt(prompt, workdir, *args, **kwargs):
        calls.append(kwargs)
        return _out()

    eng._execute_chat_turn = attempt
    eng._escalation_lane = lambda tried: "claude"
    out = eng.execute_chat_turn("add a flag", tmp_path, "c", None)
    assert [kw.get("model") for kw in calls] == [None]
    assert out.flow.end == "stopped"


def test_a_loop_guard_stop_does_not_count_in_the_fail_streak(tmp_path):
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = tmp_path / "proj"
    proj.mkdir()
    streaks = FailStreaks()
    streaks.note("key:claude", True)  # one real failure before
    for _ in range(3):
        st = store.load_state()
        eff = tcx.settle_conversation(store, proj, st, "x", "key", "claude", _out(), conv_id="conv-old",
                                      cancelled=False, lean=False, fail_streaks=streaks, ledger_state_block="",
                                      proj_instructions="", r_hits=[])
        assert eff == "conv-new"  # the thread is kept, as after a cap stop
    assert streaks.count("key:claude") == 1  # left as it was
