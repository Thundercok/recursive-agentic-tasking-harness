"""A retry's report is about the whole turn: a file an earlier attempt changed is evidence too (DOGFOOD_LOG 005)."""
from __future__ import annotations

from rat.adapters.base import AgentResult
from rat.verifier import count_whole_turn, verify_result


def _diff(name: str) -> str:
    return f"diff --git a/{name} b/{name}\n--- a/{name}\n+++ b/{name}\n@@ -0,0 +1 @@\n+x = 1\n"


def _report(*claims: str, exit_code: int = 0):
    return verify_result(AgentResult(agent_name="claude", exit_code=exit_code, stdout="", stderr="", diff="",
                                     reported_claims=list(claims)))


def test_a_file_changed_before_the_continue_is_backed():
    report = _report("I created src/ocr.py for the reader.")
    assert report.status == "low"
    after = count_whole_turn(report, _diff("src/ocr.py"))
    assert after.status == "verified" and after.unsupported_claims == []


def test_what_the_turn_did_not_change_stays_unbacked():
    report = _report("I created src/ocr.py for the reader.", "I updated lib/other.py too.")
    after = count_whole_turn(report, _diff("src/ocr.py"))
    assert after.status == "low" and len(after.unsupported_claims) == 1 and "other.py" in after.unsupported_claims[0]


def test_other_findings_and_failures_are_not_forgiven():
    pushed = count_whole_turn(_report("I created src/ocr.py.", "I pushed the branch to origin."), _diff("src/ocr.py"))
    assert pushed.status == "low"
    assert count_whole_turn(_report("I created src/ocr.py.", exit_code=1), _diff("src/ocr.py")).status == "rejected"
