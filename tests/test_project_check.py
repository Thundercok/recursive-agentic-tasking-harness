"""Project check: p runs a command itself after build turns and folds the result into the verdict."""
from __future__ import annotations

import sys
from pathlib import Path

from agent_p_core.verifier import CheckResult, VerificationReport, apply_check, run_check


def test_run_check_reports_exit_code_and_tail(tmp_path: Path) -> None:
    ok = run_check("echo one; echo two", tmp_path)
    assert ok.passed and ok.exit_code == 0 and ok.last_line == "two"
    bad = run_check("echo boom >&2; exit 3", tmp_path)
    assert not bad.passed and bad.exit_code == 3 and bad.last_line == "boom"


def test_run_check_times_out(tmp_path: Path) -> None:
    res = run_check(f"{sys.executable} -c 'import time; time.sleep(5)'", tmp_path, timeout=0.3)
    assert res.timed_out and not res.passed and res.seconds < 3


def test_failed_check_rejects_even_a_verified_turn() -> None:
    failed = CheckResult("pytest -q", 1, 2.0, "1 failed")
    out = apply_check(VerificationReport(status="verified"), failed)
    assert out.status == "rejected" and out.check is failed
    assert "project check failed" in out.summary


def test_passed_check_keeps_a_verified_turn_verified() -> None:
    passed = CheckResult("pytest -q", 0, 2.0, "3 passed")
    out = apply_check(VerificationReport(status="verified"), passed)
    assert out.status == "verified" and out.check is passed


def test_check_cmd_and_last_result_persist_per_project(tmp_path: Path) -> None:
    from agent_p_core.config import WakeupConfig
    from agent_p_core.store import WorkspaceStore

    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = tmp_path / "proj"
    proj.mkdir()
    assert store.get_check_cmd(proj) is None
    store.set_check_cmd(proj, "  uv run pytest -q  ")
    assert store.get_check_cmd(proj) == "uv run pytest -q"
    store.save_last_check(proj, CheckResult("uv run pytest -q", 0, 1.5, "ok"))
    assert store.load_last_check(proj)["exit_code"] == 0
    store.set_check_cmd(proj, None)
    assert store.get_check_cmd(proj) is None


def test_passed_check_upgrades_low_but_keeps_claims_for_why() -> None:
    passed = CheckResult("pytest -q", 0, 2.0, "3 passed")
    low = VerificationReport(status="low", unsupported_claims=["file_not_in_diff(x.py): edited x.py"])
    out = apply_check(low, passed)
    assert out.status == "verified" and out.unsupported_claims == low.unsupported_claims


def test_passed_check_never_upgrades_rejected() -> None:
    passed = CheckResult("pytest -q", 0, 2.0, "3 passed")
    assert apply_check(VerificationReport(status="rejected"), passed).status == "rejected"
