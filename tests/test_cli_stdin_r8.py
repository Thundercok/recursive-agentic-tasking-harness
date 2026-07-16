"""Lines piped into rat are prompts: a command's yes/no question must not eat the next one as its answer."""
from __future__ import annotations

import io
import subprocess
from pathlib import Path

from rich.console import Console

from rat import shell
from rat.commands import CommandContext
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.store import SessionTurn
from rat.ui import ShellEventView


def test_a_question_in_stdin_mode_does_not_swallow_the_next_prompt(tmp_path: Path, monkeypatch, capsys) -> None:
    proj = tmp_path / "proj"
    proj.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=proj, check=True)
    (proj / "a.txt").write_text("new\n")
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    ctx = CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), proj, "c1")
    diff = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n"
    eng.store.append_turn(proj, SessionTurn.make("claude", "p", "r", "verified", diff=diff), chat_id="c1")
    sent: list[str] = []
    monkeypatch.setattr(shell, "_submit_prompt", lambda c, p, **k: sent.append(p))
    monkeypatch.setattr("sys.stdin", io.StringIO("/rewind\nexplain the build script\n"))
    shell._run_noninteractive(ctx)
    assert sent == ["explain the build script"]
    assert (proj / "a.txt").read_text() == "new\n"  # the question was answered "no"
    assert "stdin" in capsys.readouterr().out
