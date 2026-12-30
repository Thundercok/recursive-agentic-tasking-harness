"""False "low" verdicts found in the Dec 2026 run log: each case was a real reply the verifier misread."""
from rat.adapters.base import AgentResult
from rat.verifier import verify_result


def _verdict(log: str, claim: str, diff: str = ""):
    res = AgentResult(stdout="$ wc -l src/*.py\n" + log, stderr="", exit_code=0, diff=diff, reported_claims=[claim])
    return verify_result(res)


# ── numbers ──────────────────────────────────────────────────────────────────

def test_thousands_separator_is_one_number_found_with_or_without_commas():
    assert _verdict("total 19344\n", "The suite has 19,344 tests").status == "verified"
    assert _verdict("total 19,344\n", "The suite has 19,344 tests").status == "verified"


def test_thousands_separator_missing_from_log_is_reported_whole():
    r = _verdict("total 18000\n", "The suite has 19,344 tests")
    assert r.status == "low"
    assert r.unsupported_claims == ["number_not_in_raw_log(19,344): The suite has 19,344 tests"]


def test_a_list_of_small_numbers_is_not_a_thousands_number():
    r = _verdict("ids 3 and 12\n", "Fixed issues 3,12 today")
    assert r.status == "verified"


def test_hex_colors_are_not_numbers():
    assert _verdict("nothing\n", "Switched ink to `#111110` on paper `#efece4`.").status == "verified"


# ── questions and offers ─────────────────────────────────────────────────────

def test_a_question_is_not_a_claim():
    assert _verdict("nothing\n", "Want me to run `pytest` to confirm the test passes?").status == "verified"
    assert _verdict("nothing\n", "Should I update config.py and push 3 commits?").status == "verified"


# ── file edit claims that say no edit happened ───────────────────────────────

def test_blocked_or_failed_edit_is_not_an_edit_claim():
    claim = "Editing `~/.rat/instructions.md` was **blocked** by permissions, so I could not add the rule directly."
    assert _verdict("nothing\n", claim).status == "verified"


def test_a_file_named_as_not_in_the_diff_is_not_an_edit_claim():
    claim = "- **Your files:** None of the changed files are involved. `rat/lifeline.py` is not in the diff I saw."
    assert _verdict("nothing\n", claim).status == "verified"


def test_a_real_edit_claim_with_no_diff_is_still_caught():
    r = _verdict("nothing\n", "Updated rat/lifeline.py to close the pipe.")
    assert r.status == "low" and r.unsupported_claims[0].startswith("file_not_in_diff(rat/lifeline.py)")


# ── statements of what was NOT done, protocol lines and plans ────────────────

def test_nothing_committed_is_not_a_git_claim():
    for claim in ("- **Git:** nothing is committed.", "Nothing was pushed or committed.",
                  "The slice is done. Nothing is pushed."):
        assert _verdict("nothing\n", claim).status == "verified", claim


def test_a_real_push_claim_with_no_evidence_is_still_caught():
    assert _verdict("nothing\n", "Both pushed to `origin/main`.").status == "low"


def test_protocol_lines_are_not_claims():
    assert _verdict("nothing\n", "ESCALATE: evidence lacks test_firstrun_r9.py output; the fix spans 3 files.").status == "verified"
    assert _verdict("nothing\n", "SELF_VERIFY: 85 | exit 0").status == "verified"


def test_a_plan_in_future_tense_is_not_a_claim():
    claim = "- **After you lift it:** say \"go\". I'll set `TARGET = 90` in `catnext.py` and update the five test values."
    assert _verdict("nothing\n", claim).status == "verified"


def test_estimates_are_not_checked_as_exact_numbers():
    assert _verdict("nothing\n", "Deleting 4 tests saves about 1,100 lines, roughly 30 functions (~12 files).").status == "low"
    assert _verdict("4 files\n", "Deleting 4 tests saves about 1,100 lines, roughly 30 functions (~12 files).").status == "verified"
