"""/rewind says when it could not revert a turn's file changes instead of claiming it did."""
from __future__ import annotations

import builtins
import subprocess
from pathlib import Path

from rich.console import Console

from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.store import SessionTurn
from rat.ui import ShellEventView


def _setup(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    proj = tmp_path / "repo"
    proj.mkdir()
    g = lambda *a: subprocess.run(["git", *a], cwd=proj, capture_output=True, text=True, check=True)  # noqa: E731
    g("init", "-q")
    g("config", "user.email", "a@b")
    g("config", "user.name", "t")
    (proj / "a.txt").write_text("one\n")
    g("add", ".")
    g("commit", "-qm", "init")
    (proj / "a.txt").write_text("two\n")
    diff = g("diff").stdout
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng.store.append_turn(proj, SessionTurn.make("claude", "p", "r", "ok", diff=diff), chat_id="c1")
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    monkeypatch.setattr(builtins, "input", lambda p="": "y")
    return proj, CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), proj, "c1")


def test_revert_that_fails_is_reported(tmp_path, monkeypatch, capsys):
    proj, ctx = _setup(tmp_path, monkeypatch)
    (proj / "a.txt").write_text("user edit\n")
    dispatch_command("/rewind 1", ctx)
    out = capsys.readouterr().out
    assert "✓ reverted" not in out
    assert "could not revert 1 of 1" in out
    assert (proj / "a.txt").read_text() == "user edit\n"


def test_revert_that_works_still_says_so(tmp_path, monkeypatch, capsys):
    proj, ctx = _setup(tmp_path, monkeypatch)
    dispatch_command("/rewind 1", ctx)
    assert "✓ reverted file changes" in capsys.readouterr().out
    assert (proj / "a.txt").read_text() == "one\n"
