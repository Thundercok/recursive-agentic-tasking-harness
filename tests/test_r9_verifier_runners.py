"""Maven/Surefire, minitest, dotnet test and XCTest summaries decide the last test run, so a failing run of those
rejects an 'all tests pass' claim and a passing one backs it."""
from __future__ import annotations

import pytest

from rat.adapters.base import AgentResult
from rat.verifier import last_test_outcome, verify_result

CASES = [
    ("[ERROR] Tests run: 5, Failures: 1, Errors: 0, Skipped: 0", "fail"),
    ("[ERROR] Tests run: 5, Failures: 0, Errors: 2, Skipped: 0", "fail"),
    ("[INFO] Tests run: 5, Failures: 0, Errors: 0, Skipped: 0", "pass"),
    ("3 runs, 3 assertions, 1 failures, 0 errors, 0 skips", "fail"),
    ("3 runs, 3 assertions, 0 failures, 1 errors, 0 skips", "fail"),
    ("3 runs, 3 assertions, 0 failures, 0 errors, 0 skips", "pass"),
    ("Failed!  - Failed:     1, Passed:     4, Skipped:     0, Total:     5", "fail"),
    ("Passed!  - Failed:     0, Passed:     5, Skipped:     0, Total:     5", "pass"),
    ("Executed 5 tests, with 1 failure (0 unexpected) in 0.01 (0.02) seconds", "fail"),
    ("Executed 5 tests, with 0 failures (0 unexpected) in 0.01 (0.02) seconds", "pass"),
]


@pytest.mark.parametrize("line, want", CASES)
def test_summary(line: str, want: str):
    assert last_test_outcome(line) == want


def test_failing_maven_run_rejects_pass_claim():
    res = AgentResult(agent_name="x", agent_version="1", exit_code=0, stdout="[ERROR] Tests run: 4, Failures: 1, Errors: 0, Skipped: 0\n",
                      stderr="", diff="", tokens=None, wall_seconds=1.0, reported_claims=["All tests pass."])
    assert verify_result(res).status == "rejected"
