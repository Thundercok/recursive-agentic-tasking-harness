"""A number the agent cites that its own edit put in the code is backed by the diff."""
from __future__ import annotations

from rat.adapters.base import AgentResult
from rat.verifier import verify_result

DIFF = (
    "diff --git a/config.py b/config.py\n--- a/config.py\n+++ b/config.py\n"
    "@@ -12,1 +12,1 @@\n-TIMEOUT = 10\n+TIMEOUT = 45\n"
)


def _res(claim: str, diff: str = DIFF) -> AgentResult:
    return AgentResult(stdout="", stderr="", exit_code=0, diff=diff, reported_claims=[claim])


def test_number_in_the_diff_counts():
    assert verify_result(_res("Raised TIMEOUT to 45 in config.py.")).status == "verified"


def test_old_value_in_the_diff_counts():
    assert verify_result(_res("Changed TIMEOUT from 10 in config.py.")).status == "verified"


def test_hunk_header_line_numbers_do_not_count():
    v = verify_result(_res("Fixed 12 call sites in config.py."))
    assert v.status == "low"
    assert any("number_not_in_raw_log(12)" in c for c in v.unsupported_claims)


def test_removed_sql_comment_line_counts():
    diff = "diff --git a/q.sql b/q.sql\n--- a/q.sql\n+++ b/q.sql\n@@ -1,1 +1,1 @@\n--- limit 250\n+-- limit 300\n"
    assert verify_result(_res("Changed the limit from 250 in q.sql.", diff)).status == "verified"
