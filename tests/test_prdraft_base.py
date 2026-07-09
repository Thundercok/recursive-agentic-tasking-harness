"""/prdraft takes a base branch, and without one diffs against the repo's real default branch."""
from __future__ import annotations

import subprocess

import rat.commands.dispatch  # noqa: F401  registers handlers
from rat.commands.cmd_changes import _cmd_prdraft
from rat.commands.registry import find_handler


def _git(cwd, *a):
    subprocess.run(["git", *a], cwd=cwd, check=True, capture_output=True)


def test_prdraft_with_a_base_is_a_command():
    assert find_handler("/prdraft") is _cmd_prdraft
    assert find_handler("/prdraft develop") is _cmd_prdraft


def test_default_base_follows_the_repo(tmp_path):
    from rat.commands.cmd_changes import default_base

    _git(tmp_path, "init", "-q", "-b", "master")
    _git(tmp_path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x")
    assert default_base(tmp_path) == "master"
    _git(tmp_path, "branch", "main")
    assert default_base(tmp_path) == "main"
