"""A rejected turn's one-line summary says why: the exit code (or signal), or the contradicted test claim."""
from __future__ import annotations

from rat.adapters.base import AgentResult
from rat.verifier import verify_result


def _res(code: int, claims: list[str] | None = None, stdout: str = "") -> AgentResult:
    return AgentResult(stdout=stdout, stderr="", exit_code=code, diff="", reported_claims=claims or [])


def test_exit_code_is_named():
    s = verify_result(_res(2)).summary
    assert "exit" in s and "2" in s
    assert "contradicted" not in s


def test_killed_by_signal_is_named():
    assert "SIGKILL" in verify_result(_res(-9)).summary


def test_contradicted_claim_is_named():
    s = verify_result(_res(0, ["All tests pass."], stdout="1 failed, 2 passed\n")).summary
    assert "test" in s and "exit" not in s
