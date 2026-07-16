"""/diff colours: a removed '-- comment' or added '++i' line inside a hunk is a change, not a file header."""
from __future__ import annotations

from rat.style import C_ERROR, C_MUTED, C_OK
from rat.ui.text import _print_color_diff

DIFF = (
    "diff --git a/q.sql b/q.sql\n--- a/q.sql\n+++ b/q.sql\n@@ -1,2 +1,2 @@\n"
    "--- old comment\n+++i;\n context\n"
)


def test_changed_lines_that_start_like_headers_keep_their_colour(capsys) -> None:
    _print_color_diff(DIFF)
    lines = capsys.readouterr().out.splitlines()
    assert lines[1].startswith(C_MUTED + "--- a/q.sql") and lines[2].startswith(C_MUTED + "+++ b/q.sql")
    assert lines[4] == f"{C_ERROR}--- old comment\x1b[0m" or lines[4].startswith(C_ERROR + "--- old comment")
    assert lines[5].startswith(C_OK + "+++i;")
