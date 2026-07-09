"""Diffs cut for a prompt say they were cut and which files were left out."""
from __future__ import annotations

from rat.commands.cmd_changes import clip_diff


def _diff(n: int) -> str:
    return "".join(
        f"diff --git a/f{i}.py b/f{i}.py\n--- a/f{i}.py\n+++ b/f{i}.py\n@@ -1 +1 @@\n-old\n+{'x' * 200}\n"
        for i in range(n)
    )


def test_short_diff_is_unchanged():
    d = _diff(2)
    assert clip_diff(d, 12000) == d


def test_cut_diff_names_the_files_left_out():
    d = _diff(100)
    out = clip_diff(d, 2000)
    assert out.startswith(d[:2000])
    assert "diff cut at 2000 of" in out
    tail = out.split("files not shown:")[1]
    assert "f0.py" not in tail and "f27.py" in tail and "72 more" in tail
