"""Inside a hunk, "--- x" is a removed "-- x" line and "+++ x" an added "++ x" line, not file headers."""
from __future__ import annotations

from rat.health import _diff_lines
from rat.patch import parse_diff_hunks

DIFF = """diff --git a/x.sql b/x.sql
--- a/x.sql
+++ b/x.sql
@@ -1,3 +1,3 @@
--- old header comment
+++ new header comment
 select 1;
"""


def test_patch_hunk_counts_sql_comment_and_increment_lines():
    hunks = parse_diff_hunks(DIFF)
    assert len(hunks) == 1
    assert "(+1 -1)" in hunks[0].summary


def test_thrash_check_sees_dash_dash_lines():
    plus, minus = _diff_lines(DIFF)["x.sql"]
    assert "++ new header comment" in plus
    assert "-- old header comment" in minus
