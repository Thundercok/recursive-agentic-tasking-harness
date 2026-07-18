"""File names with spaces: git writes a tab after them in ---/+++ lines and only the header names a deleted one."""
from __future__ import annotations

from rat.adapters.base import AgentResult
from rat.ledger import extract_diff_events
from rat.verifier import verify_result

DIFF = (
    "diff --git a/my notes.md b/my notes.md\n"
    "index 7898192..6178079 100644\n"
    "--- a/my notes.md\t\n"
    "+++ b/my notes.md\t\n"
    "@@ -1 +1 @@\n-a\n+b\n"
    "diff --git a/old notes.md b/old notes.md\n"
    "deleted file mode 100644\n"
    "index 587be6b..0000000\n"
    "--- a/old notes.md\t\n"
    "+++ /dev/null\n"
    "@@ -1 +0,0 @@\n-x\n"
)


def test_deleted_file_with_a_space_is_recorded_as_touched():
    keys = [e.key for e in extract_diff_events(DIFF, 1)]
    assert keys == ["my notes.md", "old notes.md"]


def test_claims_about_files_with_spaces_are_supported_by_the_diff():
    res = AgentResult(stdout="", stderr="", exit_code=0, diff=DIFF,
                      reported_claims=["Updated `my notes.md` with the new list.", "Deleted `old notes.md`."])
    rep = verify_result(res)
    assert rep.unsupported_claims == []
    assert rep.status == "verified"
