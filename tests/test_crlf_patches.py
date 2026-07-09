"""Diffs keep CRLF endings and odd line separators byte for byte, so /undo and /patch can apply them."""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from rat.patch import apply_patch_subset, build_patch, parse_diff_hunks
from rat.worktree import capture_diff, undo_patch


def _repo(tmp_path: Path, name: str, before: bytes) -> Path:
    d = tmp_path / "repo"
    d.mkdir()
    for args in (["init", "-q"], ["config", "user.email", "t@example.com"], ["config", "user.name", "t"],
                 ["config", "core.autocrlf", "false"]):
        subprocess.run(["git", *args], cwd=d, check=True)
    (d / name).write_bytes(before)
    subprocess.run(["git", "add", "-A"], cwd=d, check=True)
    subprocess.run(["git", "commit", "-qm", "init"], cwd=d, check=True)
    return d


CASES = [
    ("win.txt", b"a\r\nb\r\nc\r\n", b"a\r\nB\r\nc\r\n"),
    ("ff.py", b"x = 1\n\x0c\ny = 2\n", b"x = 1\n\x0c\ny = 3\n"),
    ("ls.py", "s = 'a b'\nz = 1\n".encode(), "s = 'a b'\nz = 2\n".encode()),
]


@pytest.mark.parametrize(("name", "before", "after"), CASES)
def test_undo_restores_the_exact_bytes(tmp_path, name, before, after):
    d = _repo(tmp_path, name, before)
    (d / name).write_bytes(after)
    diff = capture_diff(d)
    assert undo_patch(d, diff, apply=True) == (True, "")
    assert (d / name).read_bytes() == before


@pytest.mark.parametrize(("name", "before", "after"), CASES)
def test_patch_hunks_reapply(tmp_path, name, before, after):
    d = _repo(tmp_path, name, before)
    (d / name).write_bytes(after)
    diff = capture_diff(d)
    subprocess.run(["git", "checkout", "--", name], cwd=d, check=True)
    hunks = parse_diff_hunks(diff)
    assert len(hunks) == 1
    ok, msg, _ = apply_patch_subset(d, build_patch(hunks), run_before_hooks=False)
    assert ok, msg
    assert (d / name).read_bytes() == after
