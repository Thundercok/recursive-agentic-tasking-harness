"""rat started in a subfolder of a repo: /review, /undo, /diff and /open still see the repo."""
from __future__ import annotations

import subprocess
from pathlib import Path
from types import SimpleNamespace

from rat.commands import CommandContext, dispatch_command
from rat.commands.open_file import changed_files
from rat.config import WakeupConfig
from rat.session import SessionManager
from rat.store import WorkspaceStore


def _repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    sub = repo / "src"
    sub.mkdir(parents=True)
    g = lambda *a: subprocess.run(["git", *a], cwd=repo, check=True, capture_output=True)  # noqa: E731
    g("init", "-q")
    g("config", "user.email", "a@b")
    g("config", "user.name", "a")
    (sub / "app.py").write_text("a = 1\n")
    (repo / "top.txt").write_text("t\n")
    g("add", ".")
    g("commit", "-qm", "x")
    (sub / "app.py").write_text("a = 2\n")
    (repo / "top.txt").write_text("u\n")
    return sub


def test_commands_work_from_a_repo_subfolder(tmp_path: Path, capsys):
    sub = _repo(tmp_path)
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    st = store.load_state()
    ctx = CommandContext(engine=SimpleNamespace(store=store), sessions=SessionManager(store, st), runtime=None,
                         view=None, console=None, cwd=sub, chat_id="c-1")
    res = dispatch_command("/review", ctx)
    assert res.inline_prompt and "+a = 2" in res.inline_prompt and "+u" in res.inline_prompt
    dispatch_command("/diff", ctx)
    dispatch_command("/undo", ctx)
    out = capsys.readouterr().out
    assert "requires a git repository" not in out
    assert "+a = 2" in out
    assert sorted(changed_files("", sub)) == ["../top.txt", "app.py"]
