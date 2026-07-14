"""Regression tests: radar's git-dirty map does not depend on the user's git diff config."""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from rat.token_diet_radar import _git_dirty_hunks


def _repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", "/dev/null")
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")

    def git(*a: str) -> None:
        subprocess.run(["git", *a], cwd=tmp_path, check=True, capture_output=True)

    git("init", "-q")
    git("config", "user.email", "t@example.com")
    git("config", "user.name", "t")
    (tmp_path / "a.py").write_text("def a():\n    return 1\n")
    (tmp_path / "b.py").write_text("x = 1\ny = 2\nz = 3\n")
    git("add", ".")
    git("commit", "-qm", "init")
    (tmp_path / "a.py").write_text("def a():\n    return 2\n")
    (tmp_path / "b.py").unlink()
    return tmp_path


def test_deleted_file_hunk_is_not_charged_to_the_previous_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    d = _repo(tmp_path, monkeypatch)
    assert _git_dirty_hunks(d) == {"a.py": [(2, 2)]}


@pytest.mark.parametrize("key,value", [("diff.noprefix", "true"), ("color.diff", "always")])
def test_user_diff_config_does_not_empty_the_map(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, key: str, value: str
) -> None:
    d = _repo(tmp_path, monkeypatch)
    subprocess.run(["git", "config", key, value], cwd=d, check=True, capture_output=True)
    assert _git_dirty_hunks(d) == {"a.py": [(2, 2)]}
