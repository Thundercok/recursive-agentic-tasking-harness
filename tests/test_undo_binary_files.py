"""/undo puts binary files back too, instead of skipping them and still reporting success."""
from __future__ import annotations

import subprocess
from pathlib import Path

from rat.worktree import diff_between, snapshot_tree, undo_patch


def _repo(tmp_path: Path) -> Path:
    g = lambda *a: subprocess.run(["git", *a], cwd=tmp_path, check=True, capture_output=True)  # noqa: E731
    g("init", "-q")
    g("config", "user.email", "a@b")
    g("config", "user.name", "t")
    (tmp_path / "a.txt").write_text("one\n")
    (tmp_path / "logo.png").write_bytes(b"\x89PNG\x00\x01old")
    g("add", "-A")
    g("commit", "-qm", "i")
    return tmp_path


def test_undo_reverts_changed_and_new_binary_files(tmp_path: Path):
    repo = _repo(tmp_path)
    before = snapshot_tree(repo)
    (repo / "a.txt").write_text("two\n")
    (repo / "logo.png").write_bytes(b"\x89PNG\x00\x02agent")
    (repo / "new.bin").write_bytes(b"\x00\x01\x02")
    diff = diff_between(repo, before, snapshot_tree(repo))
    assert undo_patch(repo, diff, apply=True) == (True, "")
    assert (repo / "a.txt").read_text() == "one\n"
    assert (repo / "logo.png").read_bytes() == b"\x89PNG\x00\x01old"
    assert not (repo / "new.bin").exists()


def test_undo_refuses_when_the_binary_changed_since(tmp_path: Path):
    repo = _repo(tmp_path)
    before = snapshot_tree(repo)
    (repo / "logo.png").write_bytes(b"\x89PNG\x00\x02agent")
    diff = diff_between(repo, before, snapshot_tree(repo))
    (repo / "logo.png").write_bytes(b"\x89PNG\x00\x03user edit")
    ok, msg = undo_patch(repo, diff, apply=True)
    assert not ok and "logo.png" in msg
    assert (repo / "logo.png").read_bytes() == b"\x89PNG\x00\x03user edit"
