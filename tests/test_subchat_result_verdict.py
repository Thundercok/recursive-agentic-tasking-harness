"""A subchat's result card tells the parent what the verifier and the project check found, not only the exit code."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from rat import subchat
from rat.config import WakeupConfig
from rat.store import WorkspaceStore
from rat.verifier import CheckResult, VerificationReport


def _deliver(tmp_path: Path, outcome) -> tuple[str, str]:
    from rat.runtime import ExecutionManager

    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    sub = subchat.create_subchat(store, proj, "c-main", "fix the parser")
    mgr = ExecutionManager.__new__(ExecutionManager)
    mgr.engine = SimpleNamespace(store=store)
    mgr._deliver_subchat_result(proj, sub, "↳ fix the parser", outcome, None)
    (turn,) = store.load_turns(proj, chat_id="c-main")
    return turn.response, subchat.load_links(store, proj)[sub]["status"]


def _outcome(verdict: VerificationReport, check=None, stopped_reason: str = "", exit_code: int = 0):
    return SimpleNamespace(
        response_text="Fixed parser.py, all tests pass.",
        result=SimpleNamespace(exit_code=exit_code, stopped_reason=stopped_reason),
        verdict=verdict,
        check=check,
    )


def test_rejected_subchat_is_not_reported_done(tmp_path: Path) -> None:
    card, status = _deliver(tmp_path, _outcome(VerificationReport(status="rejected")))
    assert card.startswith("[SUBCHAT RESULT · failed")
    assert "rejected" in card
    assert status == "failed"


def test_failed_project_check_is_not_reported_done(tmp_path: Path) -> None:
    chk = CheckResult(cmd="pytest -q", exit_code=1, seconds=1.0, tail="1 failed")
    card, status = _deliver(tmp_path, _outcome(VerificationReport(status="verified", check=chk), check=chk))
    assert card.startswith("[SUBCHAT RESULT · failed")
    assert "project check failed" in card
    assert status == "failed"


def test_subchat_paused_at_its_cap_says_so(tmp_path: Path) -> None:
    card, status = _deliver(tmp_path, _outcome(VerificationReport(status="verified"), stopped_reason="turn_cap", exit_code=-15))
    assert card.startswith("[SUBCHAT RESULT · stopped at its cap")
    assert status == "failed"
