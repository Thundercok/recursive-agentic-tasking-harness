"""A git that never returns (lock wait, prompt, slow disk) must not freeze a turn."""
from __future__ import annotations

import os
import stat
import subprocess
import sys
import time

import pytest

from rat import worktree

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="uses a shell-script git")


@pytest.fixture
def hung_git(tmp_path, monkeypatch):
    bindir = tmp_path / "bin"
    bindir.mkdir()
    fake = bindir / "git"
    fake.write_text("#!/bin/sh\nsleep 8\n", encoding="utf-8")
    fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("PATH", f"{bindir}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setattr(worktree, "GIT_TIMEOUT_S", 1, raising=False)
    work = tmp_path / "w"
    work.mkdir()
    return work


def _timed(fn):
    t0 = time.monotonic()
    out = fn()
    return out, time.monotonic() - t0


def test_capture_diff_gives_up(hung_git):
    out, dt = _timed(lambda: worktree.capture_diff(hung_git))
    assert dt < 4, dt
    assert out == ""


def test_undo_check_reports_timeout(hung_git):
    (ok, msg), dt = _timed(lambda: worktree.undo_patch(hung_git, "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n"))
    assert dt < 4, dt
    assert ok is False and "timed out" in msg


def test_create_worktree_raises_instead_of_hanging(hung_git):
    t0 = time.monotonic()
    with pytest.raises(RuntimeError, match="timed out"):
        worktree.create_worktree(hung_git, "t1", parent_dir=hung_git / "wts")
    assert time.monotonic() - t0 < 4


def test_cleanup_returns(hung_git):
    wt = worktree.TaskWorktree(repo_root=hung_git, path=hung_git / "gone", branch="rat-task/x")
    _, dt = _timed(lambda: worktree.cleanup_worktree(wt))
    assert dt < 6, dt  # three git calls, one second each
