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


def test_dates_times_years_and_percents_are_not_checked_as_numbers():
    claim = "Top strip shows 100% at 14:05 on 2026-03-11, and 61.5 % in 2026"
    assert _verdict("nothing relevant\n", claim).status == "verified"


def test_a_plain_count_next_to_a_percent_is_still_checked():
    r = _verdict("nothing relevant\n", "It shows 100% and moved 120 rows")
    assert r.status == "low" and "number_not_in_raw_log(120)" in r.unsupported_claims[0]
