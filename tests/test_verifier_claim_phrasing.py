"""Common ways an agent says the tests pass are all checked against the test output."""
from __future__ import annotations

import pytest

from rat.adapters.base import AgentResult
from rat.verifier import verify_result

FAILING = "===== 1 failed, 4 passed in 0.12s =====\n"


@pytest.mark.parametrize("claim", [
    "All tests are passing now.", "The test suite passes.", "Tests now pass.", "The tests are all passing.",
    "All specs pass.",
])
def test_pass_claim_against_failing_output_is_rejected(claim: str) -> None:
    res = AgentResult(stdout=FAILING, stderr="", exit_code=0, diff="", reported_claims=[claim])
    assert verify_result(res).status == "rejected"


@pytest.mark.parametrize("claim", ["The tests are not passing yet.", "Tests don't pass on Windows."])
def test_a_negative_statement_is_not_a_pass_claim(claim: str) -> None:
    res = AgentResult(stdout=FAILING, stderr="", exit_code=0, diff="", reported_claims=[claim])
    assert verify_result(res).status != "rejected"
