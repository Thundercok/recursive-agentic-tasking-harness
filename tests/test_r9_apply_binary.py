"""/apply of a /bg worktree whose diff adds or changes a binary file (an image, say)."""
from __future__ import annotations

import subprocess
from pathlib import Path

from rat.patch import apply_patch_subset
from rat.worktree import capture_diff, create_worktree


def _repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    repo.mkdir()
    g = ["git", "-c", "user.name=t", "-c", "user.email=t@t"]
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    (repo / "a.txt").write_text("a\n")
    (repo / "old.bin").write_bytes(b"\x00\x01old")
    subprocess.run(["git", "add", "."], cwd=repo, check=True)
    subprocess.run([*g, "commit", "-qm", "i"], cwd=repo, check=True)
    return repo


def test_apply_brings_binary_files_over_from_the_worktree(tmp_path: Path):
    repo = _repo(tmp_path)
    wt = create_worktree(repo, "t1", parent_dir=tmp_path / "wts")
    png = bytes(range(256)) * 4
    (wt.path / "logo.png").write_bytes(png)
    (wt.path / "old.bin").write_bytes(b"\x00\x02new")
    (wt.path / "a.txt").write_text("b\n")
    diff = capture_diff(wt.path)
    ok, err, _ = apply_patch_subset(repo, diff, run_before_hooks=False)
    assert ok, err
    assert (repo / "logo.png").read_bytes() == png
    assert (repo / "old.bin").read_bytes() == b"\x00\x02new"
    assert (repo / "a.txt").read_text() == "b\n"


def test_apply_refuses_when_the_binary_file_changed_meanwhile(tmp_path: Path):
    repo = _repo(tmp_path)
    wt = create_worktree(repo, "t1", parent_dir=tmp_path / "wts")
    (wt.path / "old.bin").write_bytes(b"\x00\x02new")
    (wt.path / "a.txt").write_text("b\n")
    diff = capture_diff(wt.path)
    (repo / "old.bin").write_bytes(b"\x00\x03mine")
    ok, err, _ = apply_patch_subset(repo, diff, run_before_hooks=False)
    assert not ok and "old.bin" in err
    assert (repo / "old.bin").read_bytes() == b"\x00\x03mine"
    assert (repo / "a.txt").read_text() == "a\n"   # nothing half-applied
