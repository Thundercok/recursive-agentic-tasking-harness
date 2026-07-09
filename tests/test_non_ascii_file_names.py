"""Files whose names have accents or spaces show up in /f, @-completion and the /open fallback."""
from __future__ import annotations

import subprocess

from rat.commands.find_file import project_files
from rat.commands.helpers import _list_repo_files
from rat.commands.open_file import changed_files


def _repo(tmp_path):
    g = lambda *a: subprocess.run(["git", *a], cwd=tmp_path, check=True, capture_output=True)  # noqa: E731
    g("init", "-q")
    g("config", "user.email", "a@b")
    g("config", "user.name", "t")
    for name in ("báo_cáo.md", "notes.md", "my file.txt", 'say "hi".txt'):
        (tmp_path / name).write_text("x\n", encoding="utf-8")
    g("add", ".")
    g("commit", "-qm", "init")
    return g


def test_listed_by_find_and_completion(tmp_path):
    _repo(tmp_path)
    want = ["báo_cáo.md", "my file.txt", "notes.md", 'say "hi".txt']
    assert sorted(project_files(tmp_path)) == want
    assert sorted(_list_repo_files(tmp_path)) == want


def test_changed_files_fallback(tmp_path):
    g = _repo(tmp_path)
    (tmp_path / "báo_cáo.md").write_text("y\n", encoding="utf-8")
    g("mv", "notes.md", "ghi chú.md")
    assert sorted(changed_files("", tmp_path)) == ["báo_cáo.md", "ghi chú.md"]
