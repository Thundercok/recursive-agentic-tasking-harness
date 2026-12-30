"""Audit 2026-12-30: a reply that denies failures is not owning up to one, unittest's own failure line is counted, and
`2>&1` in a command is not a write to every file the command names."""
from __future__ import annotations

import pytest

from rat.verifier import verify_result
from tests.test_verifier_what_was_run import _bash, _claude


@pytest.mark.parametrize("reply", ["All tests pass, no failures.", "Tests pass; nothing fails anymore.",
                                   "All tests pass without failures."])
def test_a_claim_that_denies_failures_is_contradicted_by_a_failed_run(reply: str) -> None:
    assert verify_result(_claude(_bash("pytest", "1 failed, 40 passed\n"), reply=reply)).status == "rejected"


@pytest.mark.parametrize("reply", ["The new tests pass, and fail on the old code.", "40/41 tests pass.",
                                   "39 tests pass, 2 fail on a flaky network test."])
def test_a_claim_that_admits_a_failure_still_owns_up(reply: str) -> None:
    assert verify_result(_claude(_bash("pytest", "2 failed, 39 passed\n"), reply=reply)).status == "verified"


@pytest.mark.parametrize("summary", ["FAILED (failures=1)", "FAILED (errors=2)", "FAILED (failures=1, errors=1)"])
def test_unittest_failure_line_contradicts_a_pass_claim(summary: str) -> None:
    out = f"Ran 5 tests in 0.010s\n\n{summary}\n"
    assert verify_result(_claude(_bash("python -m unittest", out), reply="All tests pass.")).status == "rejected"


def test_stderr_redirect_is_not_a_write_to_the_files_a_command_names() -> None:
    rep = verify_result(_claude(_bash("python app.py 2>&1 | tail -5", "ok\n"), reply="Fixed `app.py`: the loop ends now."))
    assert any(u.startswith("file_not_in_diff(app.py)") for u in rep.unsupported_claims), rep.unsupported_claims


def test_a_real_redirect_still_counts_as_a_write() -> None:
    rep = verify_result(_claude(_bash("echo x > notes.md"), reply="Updated notes.md."))
    assert rep.status == "verified", rep.unsupported_claims
