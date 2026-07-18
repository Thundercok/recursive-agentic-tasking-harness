"""A reply's example code, advice to the user and statements of what was NOT changed are not claims: they no longer
mark a read-only answer 'N claim(s) not supported by evidence'. Real edit claims are still checked."""
from __future__ import annotations

from rat.adapters.base import AgentResult
from rat.verifier import verify_result


def _verify(reply: str, diff: str = ""):
    lines = [ln.strip() for ln in reply.splitlines() if ln.strip()]
    return verify_result(AgentResult(stdout="", stderr="", exit_code=0, diff=diff, reported_claims=lines),
                         prompt="why does it time out?")


def test_code_block_numbers_are_not_claims():
    r = _verify("Raise the limit:\n```python\nTIMEOUT = 30\nretries = 5\n```\n~~~\nMAX = 7\n~~~")
    assert r.status == "verified", r.unsupported_claims


def test_advice_and_negation_are_not_edit_claims():
    for line in ("To fix it, update `settings.py` and raise TIMEOUT.",
                 "You could edit config.py to add a retry.",
                 "- Change app.py to read the env var.",
                 "I did not modify config.py.",
                 "I didn't touch or change utils.py.",
                 "No changes were made to main.py; I only read it."):
        r = _verify(line)
        assert r.status == "verified", (line, r.unsupported_claims)


def test_real_edit_claim_still_checked():
    r = _verify("I updated settings.py to raise the timeout.")
    assert any("file_not_in_diff(settings.py)" in c for c in r.unsupported_claims)
    r = _verify("Updated settings.py and config.py.")
    assert r.status == "low"
