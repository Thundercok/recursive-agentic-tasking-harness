"""A turn that touches a file with accents in its name shows up in the ledger and the patch view, and undoes."""
from __future__ import annotations

import subprocess

from rat.ledger import extract_diff_events
from rat.patch import parse_diff_hunks
from rat.worktree import capture_diff, undo_patch


def test_accented_file_name(tmp_path):
    g = lambda *a: subprocess.run(["git", *a], cwd=tmp_path, check=True, capture_output=True)  # noqa: E731
    g("init", "-q")
    g("config", "user.email", "a@b")
    g("config", "user.name", "t")
    (tmp_path / "x").write_text("")
    g("add", ".")
    g("commit", "-qm", "i")
    (tmp_path / "ghi_chú.md").write_text("hello\n", encoding="utf-8")
    d = capture_diff(tmp_path)
    assert parse_diff_hunks(d)[0].file_path == "ghi_chú.md"
    assert [e.key for e in extract_diff_events(d, 1) if e.type == "file_touched"] == ["ghi_chú.md"]
    assert undo_patch(tmp_path, d, apply=True)[0]
    assert not (tmp_path / "ghi_chú.md").exists()
