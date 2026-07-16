"""Test claims are checked against go test, bun test and node --test output, not only pytest/unittest."""
from __future__ import annotations

import pytest

from rat.adapters.base import AgentResult
from rat.verifier import last_test_outcome, verify_result

GO_FAIL = "--- FAIL: TestAdd (0.00s)\n    add_test.go:9: got 3 want 4\nFAIL\nFAIL\texample.com/m\t0.002s\n"
GO_OK = "ok  \texample.com/m\t0.002s\n"
GO_OK_CACHED = "ok  \texample.com/m\t(cached)\n"
BUN_FAIL = "\n 2 pass\n 1 fail\n 5 expect() calls\nRan 3 tests across 1 files. [12.00ms]\n"
BUN_OK = "\n 3 pass\n 0 fail\nRan 3 tests across 1 files. [10.00ms]\n"
NODE_FAIL = "# tests 3\n# suites 0\n# pass 2\n# fail 1\n# cancelled 0\n"
NODE_OK = "# tests 3\n# suites 0\n# pass 3\n# fail 0\n# cancelled 0\n"


@pytest.mark.parametrize(
    "log, want",
    [(GO_FAIL, "fail"), (GO_OK, "pass"), (GO_OK_CACHED, "pass"), (BUN_FAIL, "fail"), (BUN_OK, "pass"),
     (NODE_FAIL, "fail"), (NODE_OK, "pass")],
)
def test_runner_outcome(log: str, want: str):
    assert last_test_outcome(log) == want


def test_go_failure_rejects_a_pass_claim():
    res = AgentResult(stdout=GO_FAIL, stderr="", exit_code=0, diff="", reported_claims=["All tests pass."])
    assert verify_result(res).status == "rejected"


def test_tap_ok_line_is_not_a_go_pass():
    assert last_test_outcome("ok 1 - adds\nnot ok 2 - subtracts\n") is None


MOCHA_FAIL = "  add\n    ✓ adds\n    1) subtracts\n\n  1 passing (6ms)\n  1 failing\n\n  1) add\n       subtracts:\n"
MOCHA_OK = "  add\n    ✓ adds\n\n  2 passing (5ms)\n"
RSPEC_FAIL = "..F\n\nFinished in 0.01 seconds (files took 0.1 seconds to load)\n3 examples, 1 failure\n"
RSPEC_OK = "...\n\nFinished in 0.01 seconds (files took 0.1 seconds to load)\n3 examples, 0 failures\n"
PHPUNIT_FAIL = "..F\n\nThere was 1 failure:\n\nFAILURES!\nTests: 3, Assertions: 3, Failures: 1.\n"


@pytest.mark.parametrize(
    "log, want",
    [(MOCHA_FAIL, "fail"), (MOCHA_OK, "pass"), (RSPEC_FAIL, "fail"), (RSPEC_OK, "pass"), (PHPUNIT_FAIL, "fail")],
)
def test_mocha_rspec_phpunit_outcome(log: str, want: str):
    assert last_test_outcome(log) == want


@pytest.mark.parametrize("log", [MOCHA_FAIL, RSPEC_FAIL, PHPUNIT_FAIL])
def test_mocha_rspec_phpunit_failure_rejects_a_pass_claim(log: str):
    res = AgentResult(stdout=log, stderr="", exit_code=0, diff="", reported_claims=["All tests pass."])
    assert verify_result(res).status == "rejected"
