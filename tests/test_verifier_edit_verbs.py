"""Past-tense edit claims beyond 'edited/updated' are checked against the diff too."""
from __future__ import annotations

import pytest

from rat.adapters.base import AgentResult
from rat.verifier import verify_result

DIFF = "diff --git a/src/app.py b/src/app.py\n--- a/src/app.py\n+++ b/src/app.py\n@@ -1 +1 @@\n-a\n+b\n"


@pytest.mark.parametrize("claim", [
    "Added a regression test in tests/test_auth.py.", "Refactored src/db.py into smaller functions.",
    "Renamed helpers.py to utils.py.", "Rewrote parser.py from scratch.", "Moved the config loading into settings.py.",
])
def test_claim_about_an_untouched_file_is_flagged(claim: str) -> None:
    res = AgentResult(stdout="", stderr="", exit_code=0, diff=DIFF, reported_claims=[claim])
    rep = verify_result(res)
    assert rep.status == "low"
    assert any(c.startswith("file_not_in_diff") for c in rep.unsupported_claims)


def test_claim_about_the_edited_file_is_fine() -> None:
    res = AgentResult(stdout="", stderr="", exit_code=0, diff=DIFF, reported_claims=["Refactored src/app.py."])
    assert verify_result(res).status == "verified"
