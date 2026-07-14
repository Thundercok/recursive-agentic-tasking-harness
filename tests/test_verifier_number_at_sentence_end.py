from rat.adapters.base import AgentResult
from rat.verifier import verify_result


def _verdict(log: str, claim: str):
    res = AgentResult(stdout="$ python migrate.py\n" + log, stderr="", exit_code=0, diff="", reported_claims=[claim])
    return verify_result(res)


def test_number_that_ends_a_sentence_in_the_log_is_found():
    assert _verdict("Rows migrated: 120.\n", "The migration moved 120 rows").status == "verified"


def test_number_that_ends_the_claim_is_checked():
    r = _verdict("Rows migrated: 119\n", "The migration moved 120.")
    assert r.status == "low" and "number_not_in_raw_log(120)" in r.unsupported_claims[0]


def test_a_longer_decimal_in_the_log_is_not_the_claimed_number():
    assert _verdict("Rows migrated: 120.5\n", "The migration moved 120 rows").status == "low"
