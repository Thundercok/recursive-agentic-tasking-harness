"""/apply: the worktree patch lands at the repo's top even from a subfolder, after the before_apply hooks."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest
from rich.console import Console

from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.ui import ShellEventView


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, check=True).stdout


@pytest.fixture
def repo(tmp_path: Path) -> tuple[Path, str]:
    root = tmp_path / "repo"
    (root / "sub").mkdir(parents=True)
    _git(root, "init", "-q")
    (root / "top.txt").write_text("a\n")
    (root / "sub" / "s.txt").write_text("b\n")
    _git(root, "add", ".")
    _git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init")
    (root / "top.txt").write_text("a2\n")
    (root / "sub" / "s.txt").write_text("b2\n")
    diff = _git(root, "diff")
    _git(root, "checkout", "-q", ".")
    return root, diff


def _ctx(tmp_path: Path, cwd: Path) -> CommandContext:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), cwd, "c1")


def test_apply_from_a_subfolder_changes_files_outside_it(tmp_path, repo, monkeypatch) -> None:
    root, diff = repo
    ctx = _ctx(tmp_path, root / "sub")
    ctx.sessions.set_last_worktree(ctx.cwd, ctx.chat_id, tmp_path / "wt", "", diff)
    monkeypatch.setattr("builtins.input", lambda _p="": "y")
    dispatch_command("/apply", ctx)
    assert (root / "top.txt").read_text() == "a2\n"
    assert (root / "sub" / "s.txt").read_text() == "b2\n"
    assert ctx.sessions.get_last_worktree(ctx.cwd, ctx.chat_id) is None


def test_apply_runs_before_apply_hooks_and_stops_when_one_fails(tmp_path, repo, monkeypatch, capsys) -> None:
    root, diff = repo
    (root / ".rat").mkdir()
    (root / ".rat" / "hooks.json").write_text(json.dumps({"before_apply": [{"cmd": "exit 3", "name": "lint"}]}))
    ctx = _ctx(tmp_path, root)
    ctx.sessions.set_last_worktree(ctx.cwd, ctx.chat_id, tmp_path / "wt", "", diff)
    monkeypatch.setattr("builtins.input", lambda _p="": "y")
    dispatch_command("/apply", ctx)
    assert (root / "top.txt").read_text() == "a\n"
    assert "lint" in capsys.readouterr().out
    assert ctx.sessions.get_last_worktree(ctx.cwd, ctx.chat_id) is not None


def test_diff_shows_staged_and_new_files_when_the_last_turn_changed_nothing(tmp_path, repo, capsys) -> None:
    root, _ = repo
    (root / "top.txt").write_text("staged\n")
    _git(root, "add", "top.txt")
    (root / "new.txt").write_text("brand new\n")
    ctx = _ctx(tmp_path, root)
    dispatch_command("/diff", ctx)
    out = capsys.readouterr().out
    assert "+staged" in out and "+brand new" in out
