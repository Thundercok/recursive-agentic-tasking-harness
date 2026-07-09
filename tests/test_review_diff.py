"""/review sees new files and works before the first commit."""
from __future__ import annotations

import subprocess
from types import SimpleNamespace

from rat.commands.cmd_changes import _cmd_review


def _git(cwd, *args):
    subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)


def _repo(tmp_path):
    _git(tmp_path, "init", "-q")
    _git(tmp_path, "config", "user.email", "t@example.com")
    _git(tmp_path, "config", "user.name", "t")
    return tmp_path


def test_review_in_a_repo_with_no_commits(tmp_path):
    repo = _repo(tmp_path)
    (repo / "app.py").write_text("print('hi')\n")
    res = _cmd_review("/review", SimpleNamespace(cwd=repo))
    assert res.inline_prompt and "app.py" in res.inline_prompt


def test_review_includes_untracked_files(tmp_path):
    repo = _repo(tmp_path)
    (repo / "a.py").write_text("x = 1\n")
    _git(repo, "add", "a.py")
    _git(repo, "commit", "-qm", "init")
    (repo / "a.py").write_text("x = 2\n")
    (repo / "new_module.py").write_text("def f():\n    return 3\n")
    res = _cmd_review("/review", SimpleNamespace(cwd=repo))
    assert "+x = 2" in res.inline_prompt
    assert "new_module.py" in res.inline_prompt and "+    return 3" in res.inline_prompt
