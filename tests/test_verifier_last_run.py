"""Only the last test run in a turn decides a test claim, and "0 failed" is not a failure."""
from __future__ import annotations

from rat.adapters.base import AgentResult
from rat.bench import _score_test_output
from rat.verifier import last_test_outcome, verify_result

DIFF = "diff --git a/src/lib.rs b/src/lib.rs\n--- a/src/lib.rs\n+++ b/src/lib.rs\n@@ -1 +1 @@\n-a\n+b\n"


def _result(stdout: str, claim: str = "All tests pass", exit_code: int = 0) -> AgentResult:
    return AgentResult(stdout=stdout, stderr="", exit_code=exit_code, diff=DIFF, reported_claims=[claim])


def test_cargo_green_run_is_not_a_failure():
    out = "running 4 tests\ntest result: ok. 4 passed; 0 failed; 0 ignored; 0 measured\n"
    assert last_test_outcome(out) == "pass"
    assert verify_result(_result(out)).status == "verified"


def test_red_then_green_in_one_turn_is_verified():
    out = "F...\n1 failed, 3 passed in 0.10s\n(fixed parser.py)\n....\n4 passed in 0.08s\n"
    assert verify_result(_result(out)).status == "verified"


def test_green_then_red_is_still_rejected():
    out = "4 passed in 0.08s\n...\nFAILED tests/test_a.py::test_x\n1 failed, 3 passed in 0.10s\n"
    report = verify_result(_result(out))
    assert report.status == "rejected"
    assert any("test_claim_contradicted" in u for u in report.unsupported_claims)


def test_mixed_summary_line_is_a_failure():
    assert last_test_outcome("test result: FAILED. 3 passed; 1 failed\n") == "fail"
    assert last_test_outcome("2 errors, 5 passed\n") == "fail"


def test_nonzero_exit_still_rejects():
    assert verify_result(_result("4 passed\n", exit_code=1)).status == "rejected"


def test_bench_scores_cargo_green_as_ok():
    assert _score_test_output("test result: ok. 4 passed; 0 failed\n", 0, None)[1] is not None
