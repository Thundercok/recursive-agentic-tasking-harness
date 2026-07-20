"""Round 9 shell fixes: what a user sees in the terminal and in a pipe."""
from __future__ import annotations

import io
from pathlib import Path

import pytest
from rich.console import Console

from rat import shell
from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.ui import ShellEventView


@pytest.fixture
def ctx(tmp_path: Path) -> CommandContext:
    proj = tmp_path / "proj"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), proj, "c1")


class _Pipe(io.StringIO):
    def isatty(self) -> bool:
        return False


def test_piped_shell_output_has_no_colour_codes(ctx, monkeypatch) -> None:
    out = _Pipe()
    monkeypatch.delenv("NO_COLOR", raising=False)
    monkeypatch.delenv("FORCE_COLOR", raising=False)
    monkeypatch.setattr("sys.stdout", out)
    monkeypatch.setattr("sys.stdin", io.StringIO("/rename hello\n/help\n"))
    shell._run_noninteractive(ctx)
    text = out.getvalue()
    assert "renamed" in text and "bye" in text
    assert "\x1b" not in text and "\r" not in text


def test_force_color_keeps_colours_in_a_pipe(ctx, monkeypatch) -> None:
    out = _Pipe()
    monkeypatch.setenv("FORCE_COLOR", "1")
    monkeypatch.setattr("sys.stdout", out)
    monkeypatch.setattr("sys.stdin", io.StringIO("/rename hello\n"))
    monkeypatch.setattr(shell, "C_MUTED", "\x1b[2m")
    shell._run_noninteractive(ctx)
    assert "\x1b[" in out.getvalue()


def test_first_screen_is_titled_rat_not_the_old_name(tmp_path, monkeypatch) -> None:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    titles: list[str] = []
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(shell.sys, "stdin", type("T", (), {"isatty": staticmethod(lambda: True)})())
    monkeypatch.setattr(shell.sys, "stdout", type("T", (), {"isatty": staticmethod(lambda: True)})())
    monkeypatch.setattr(shell, "inline_select", lambda title, items, **k: (titles.append(title), (None, None))[1])
    assert shell._choose_startup_workspace(eng, sm, None) is False
    assert titles and "wakeup" not in titles[0].lower() and "rat" in titles[0]


def test_state_lists_facts_such_as_a_failed_watch(ctx, capsys) -> None:
    from rat.ledger import StateEvent

    ev = StateEvent(0, "fact", "watch_failure", "`pytest` exit 1: 2 failed", "watch")
    ctx.engine.store.append_ledger_events(ctx.cwd, [ev], chat_id=ctx.chat_id)
    dispatch_command("/state", ctx)
    assert "`pytest` exit 1: 2 failed" in capsys.readouterr().out


def test_watch_alert_points_to_a_command_that_exists(ctx, monkeypatch) -> None:
    import re

    from rat.commands.registry import find_handler
    from rat.ui import dock
    from rat.watcher import WatchStatus

    st = WatchStatus(str(ctx.cwd), "pytest", True, "failed", 1, 1.0, "2 failed")
    monkeypatch.setattr("rat.watcher.load_watch_status", lambda store, cwd: st)
    alert = dock._watch_alert(ctx.engine, ctx.cwd)
    cmds = re.findall(r"\((/[a-z-]+(?: [a-z]+)?)\)", alert)
    assert cmds and all(find_handler(c) is not None for c in cmds), alert


def test_diet_with_an_unknown_word_prints_usage(ctx, capsys) -> None:
    dispatch_command("/diet bogus", ctx)
    out = capsys.readouterr().out
    assert "usage: /diet" in out and "Token Diet Ledger" not in out


def test_diet_off_says_it_stays_off_across_restarts(ctx, capsys) -> None:
    dispatch_command("/diet off", ctx)
    out = capsys.readouterr().out
    assert "for this session" not in out
    assert ctx.engine.store.load_state().diet_paused  # it is saved, so a restart keeps it paused


@pytest.mark.parametrize("line", ["/history 5", "/diff HEAD", "/status x"])
def test_a_command_given_an_argument_it_does_not_take_says_so(ctx, capsys, line) -> None:
    res = dispatch_command(line, ctx)
    out = capsys.readouterr().out
    assert res.handled  # still not sent to the agent
    name = line.split()[0]
    assert f"did you mean {name}?" not in out
    assert f"{name} takes no argument" in out


def test_a_picker_in_a_pipe_reads_no_line_and_says_it_needs_a_terminal(ctx, monkeypatch, capsys) -> None:
    import sys

    from rat.commands import helpers

    monkeypatch.setattr(helpers.shutil, "which", lambda name: None)  # the prompt_toolkit fallback
    stdin = io.StringIO("/rename next\n")
    monkeypatch.setattr(sys, "stdin", stdin)
    dispatch_command("/mode", ctx)
    out = capsys.readouterr()
    assert stdin.read() == "/rename next\n"  # the next piped line is still there
    assert "needs a terminal" in out.out and "/mode plan" in out.out
    assert "Warning" not in out.out + out.err
