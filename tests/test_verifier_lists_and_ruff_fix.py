from rat.adapters.base import AgentResult
from rat.verifier import last_test_outcome, verify_result


def test_numbered_list_markers_are_not_numeric_claims():
    stdout = '{"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}}\n'
    claims = ["1. Read the config loader", "2) Renamed the helper", "  3. Ran the linter"]
    r = AgentResult(stdout=stdout, stderr="", exit_code=0, diff="", reported_claims=claims)
    rep = verify_result(r, prompt="tidy the config loader")
    assert not [c for c in rep.unsupported_claims if c.startswith("number_not_in_raw_log")]


def test_numbered_list_keeps_checking_numbers_inside_the_item():
    r = AgentResult(stdout="ok\n", stderr="", exit_code=0, diff="", reported_claims=["1. Moved 120 files"])
    rep = verify_result(r, prompt="move files")
    assert any("number_not_in_raw_log(120)" in c for c in rep.unsupported_claims)


def test_ruff_autofix_summary_is_not_a_test_failure():
    log = "== 42 passed in 3.10s ==\nFound 3 errors (3 fixed, 0 remaining).\n"
    assert last_test_outcome(log) == "pass"
    assert last_test_outcome("== 42 passed ==\nFound 3 errors (1 fixed, 2 remaining).") == "fail"
