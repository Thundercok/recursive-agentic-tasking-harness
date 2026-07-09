"""Turn diffs stay in the a/ b/ form /undo and the ledger read, whatever the user's git diff config says."""
from __future__ import annotations

import subprocess

import pytest

from rat.ledger import extract_diff_events
from rat.worktree import capture_diff, snapshot_tree, diff_between, undo_patch


@pytest.mark.parametrize("cfg", [("diff.noprefix", "true"), ("diff.mnemonicPrefix", "true"),
                                 ("color.diff", "always"), ("diff.external", "false")])
def test_undo_works_with_user_diff_config(tmp_path, cfg):
    g = lambda *a: subprocess.run(["git", *a], cwd=tmp_path, check=True, capture_output=True)  # noqa: E731
    g("init", "-q")
    g("config", "user.email", "a@b")
    g("config", "user.name", "t")
    (tmp_path / "a.py").write_text("x=1\n")
    g("add", ".")
    g("commit", "-qm", "i")
    g("config", *cfg)
    before = snapshot_tree(tmp_path)
    (tmp_path / "a.py").write_text("x=2\n")
    diff = diff_between(tmp_path, before, snapshot_tree(tmp_path))
    assert diff.startswith("diff --git a/a.py b/a.py") and diff == capture_diff(tmp_path)
    assert extract_diff_events(diff, 1)
    assert undo_patch(tmp_path, diff, apply=True) == (True, "")
    assert (tmp_path / "a.py").read_text() == "x=1\n"
