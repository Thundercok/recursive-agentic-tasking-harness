"""Turn-card +/- counts include removed lines starting with "--" and added lines starting with "++"."""
from __future__ import annotations

from rat.ui.text import diff_file_stats, diff_stats

DIFF = """diff --git a/post.md b/post.md
index 1..2 100644
--- a/post.md
+++ b/post.md
@@ -1,4 +1,4 @@
----
-title: x
----
++++
+title: y
++++
 body
diff --git a/q.sql b/q.sql
--- a/q.sql
+++ b/q.sql
@@ -1,2 +1,2 @@
--- old comment
+++i;
 select 1;
"""


def test_dash_and_plus_led_lines_are_counted():
    assert diff_stats(DIFF) == (2, 4, 4)
    assert diff_file_stats(DIFF) == [("post.md", 3, 3), ("q.sql", 1, 1)]
