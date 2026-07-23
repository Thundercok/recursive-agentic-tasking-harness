"""Calm turns: no blank hole after the / menu, a quiet start, /why keeps the details, one layout for command output."""
from __future__ import annotations

import re
import shutil
from os import terminal_size
from types import SimpleNamespace

import pytest
from rich.console import Console

from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runlog import RunLogEntry, append_entry
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.store import SessionTurn
from rat.ui import ShellEventView
from rat.ui.theme import _vis_len

ANSI = re.compile(r"\x1b\[[0-9;]*m")


@pytest.fixture
def ctx(tmp_path, monkeypatch) -> CommandContext:
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setattr(shutil, "get_terminal_size", lambda *a, **k: terminal_size((80, 24)))
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "default")


def _run(ctx, capsys, line: str) -> str:
    capsys.readouterr()
    dispatch_command(line, ctx)
    return ANSI.sub("", capsys.readouterr().out)


def test_menu_room_is_given_back_when_the_line_is_sent():
    from prompt_toolkit import PromptSession
    from prompt_toolkit.completion import WordCompleter
    from prompt_toolkit.input import create_pipe_input
    from prompt_toolkit.layout.controls import BufferControl
    from prompt_toolkit.output import DummyOutput

    from rat.ui.prompter import hug_input

    with create_pipe_input() as inp:
        s = PromptSession(completer=WordCompleter(["/run"]), input=inp, output=DummyOutput())
        hug_input(s)
        win = next(w for w in s.layout.find_all_windows()
                   if isinstance(w.content, BufferControl) and w.content.buffer is s.default_buffer)
        s.default_buffer.complete_state = SimpleNamespace()
        assert win.height().min == s.reserve_space_for_menu
        s.app.future = SimpleNamespace(done=lambda: True)  # Enter with the menu open: the last draw left 8 blank rows
        assert win.height().min == 0


def test_shortcut_notes_live_in_help_not_at_start(ctx, capsys):
    import rat.shell

    out = _run(ctx, capsys, "/help")
    assert "edit as in your shell" in out and "^T" in out
    assert not hasattr(rat.shell, "_notice_once")


def _turn(ctx, **kw) -> None:
    ctx.engine.store.append_turn(ctx.cwd, SessionTurn.make(
        "claude_code", "p", "r", kw.pop("verdict", "verified"), tokens=18_000, cache_read_tokens=9_000,
        model="sonnet", raw_path="/x/raw.json", **kw), chat_id="default")


def _row(ctx) -> None:
    append_entry(ctx.engine.cfg.runlog_file, RunLogEntry(
        "t", "claude_code", "1", {}, 18_000, 42.0, "verified", ["/x/raw.json"],
        route_reason="light task, cheapest lane"))


@pytest.mark.parametrize("claims", [[], ["file_not_in_diff(a.py): I edited a.py"]])
def test_why_shows_what_left_the_footer(ctx, capsys, claims):
    _turn(ctx, verdict="low" if claims else "verified", unsupported_claims=claims)
    _row(ctx)
    out = _run(ctx, capsys, "/why")
    assert "18k" in out and "50% cached" in out and "light task, cheapest lane" in out and "sonnet" in out


def test_why_lists_blocked_actions_and_copes_without_a_run_log_row(ctx, capsys):
    _turn(ctx, denied=[{"action": "run_command", "target": "rm -rf build", "rules": []}])
    out = _run(ctx, capsys, "/why")
    assert "rm -rf build" in out and "/allow" in out
    assert "routed" not in out


def test_screen_aligns_names_and_never_wraps():
    from rat.ui.layout import screen

    out = ANSI.sub("", screen("Things", [("a", "one"), ("longer", "x" * 200), ("中文", "wide")],
                              note="two", hint="/do it", cols=80)).splitlines()
    assert out[0] == "  Things · two" and out[-1] == "  /do it"
    assert _vis_len(out[1][:out[1].index("one")]) == _vis_len(out[3][:out[3].index("wide")])
    assert all(_vis_len(ln) <= 79 for ln in out)


@pytest.mark.parametrize("line,title", [("/help", "Help"), ("/settings", "Settings"), ("/ps", "Processes"),
                                        ("/quota", "Quota")])
def test_commands_share_one_layout(ctx, capsys, monkeypatch, line, title):
    monkeypatch.setattr("rat.procs.ps_table", lambda: [])
    lines = [ln for ln in _run(ctx, capsys, line).splitlines() if ln.strip()]
    assert lines[0].startswith(f"  {title}")
    assert all(ln.startswith("  ") and _vis_len(ln) <= 79 for ln in lines)
    assert "───" not in "".join(lines)


def test_settings_cuts_the_value_not_the_command(ctx, capsys, monkeypatch):
    monkeypatch.setattr("rat.model_ladder.format_settings", lambda *a: "climbs " * 40)
    row = next(ln for ln in _run(ctx, capsys, "/settings").splitlines() if "ladder" in ln)
    assert row.endswith("← /ladder") and _vis_len(row) <= 79
