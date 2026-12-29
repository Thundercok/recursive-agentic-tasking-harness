"""Commands the shell's own messages point to exist, and help lists them."""
from __future__ import annotations

from pathlib import Path

import pytest
from rich.console import Console

from rat.commands import ALL_COMMANDS, SLASH_COMMANDS, CommandContext, dispatch_command
from rat.commands.registry import find_handler
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.ui import ShellEventView


@pytest.fixture
def ctx(tmp_path: Path) -> CommandContext:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "c1")


@pytest.mark.parametrize("line", ["/replay", "/replay 2 diff"])
def test_replay_is_a_command(line) -> None:
    assert find_handler(line) is not None


def test_replay_answers_instead_of_going_to_the_agent(ctx, capsys) -> None:
    assert dispatch_command("/replay", ctx).handled
    assert "nothing to replay" in capsys.readouterr().out


def test_help_lists_replay() -> None:
    names = {n for n, _ in ALL_COMMANDS}
    assert "/replay" in names


def test_cancel_stops_the_running_turn(ctx, capsys, monkeypatch) -> None:
    from rat.session import session_key

    stopped: list[str] = []
    monkeypatch.setattr(ctx.runtime, "is_running", lambda k: True)
    monkeypatch.setattr(ctx.runtime, "cancel_session", lambda k, join_timeout=1.5: stopped.append(k) or True)
    res = dispatch_command("/cancel", ctx)
    assert res.handled and stopped == [session_key(ctx.cwd, ctx.chat_id)]
    assert "stopped" in capsys.readouterr().out


def test_cancel_with_nothing_running_says_so(ctx, capsys) -> None:
    assert dispatch_command("/cancel", ctx).handled
    assert "nothing is running" in capsys.readouterr().out


def test_help_lists_cancel() -> None:
    assert "/cancel" in {n for n, _ in SLASH_COMMANDS}


def test_budget_sets_and_shows_the_chat_cap(ctx, capsys) -> None:
    from rat.budget_guard import load_chat_budget

    assert dispatch_command("/budget 50k", ctx).handled
    assert load_chat_budget(ctx.engine.store, ctx.cwd, ctx.chat_id).cap_tokens == 50_000
    dispatch_command("/budget", ctx)
    assert "50k" in capsys.readouterr().out


def test_budget_mode_downgrade_as_the_breaker_message_says(ctx) -> None:
    from rat.budget_guard import load_chat_budget

    dispatch_command("/budget mode downgrade", ctx)
    assert load_chat_budget(ctx.engine.store, ctx.cwd, ctx.chat_id).on_exceed == "downgrade"


def test_budget_off_clears_the_cap(ctx) -> None:
    from rat.budget_guard import load_chat_budget

    dispatch_command("/budget 50k", ctx)
    dispatch_command("/budget off", ctx)
    assert load_chat_budget(ctx.engine.store, ctx.cwd, ctx.chat_id).cap_tokens is None


def test_budget_with_a_bad_amount_prints_usage(ctx, capsys) -> None:
    dispatch_command("/budget lots", ctx)
    assert "usage: /budget" in capsys.readouterr().out


@pytest.mark.parametrize("line", ["/history", "/h"])
def test_history_with_no_runs_says_so(ctx, capsys, line) -> None:
    dispatch_command(line, ctx)
    assert "no runs logged yet" in capsys.readouterr().out


@pytest.mark.parametrize("line,hint", [("/stauts", "/status"), ("/hepl", "/help"), ("/cancle", "/cancel"),
                                        ("/swtich to the other chat", "/switch")])
def test_a_mistyped_command_is_not_sent_to_the_agent(ctx, capsys, line, hint) -> None:
    res = dispatch_command(line, ctx)
    assert res.handled and res.inline_prompt is None
    out = capsys.readouterr().out
    assert "unknown command" in out and hint in out


def test_a_lone_unknown_command_is_sent_only_when_typed_twice(ctx, capsys) -> None:
    assert dispatch_command("/xyzzy", ctx).handled
    out = capsys.readouterr().out
    assert "no command /xyzzy" in out and "nothing was sent" in out
    assert dispatch_command("/plugh", ctx).handled  # another one is asked about again
    assert dispatch_command("/xyzzy", ctx).handled
    assert dispatch_command("/xyzzy", ctx).handled is False  # a skill of the agent that RAT does not know
    assert dispatch_command("/xyzzy", ctx).handled  # and the next time it is asked about again


@pytest.mark.parametrize("line", ["/pdfmaker make a page", "/agents", "/init", "/login", "/bug crash on save", "/tmp is full"])
def test_agent_commands_and_paths_still_go_to_the_agent(ctx, line) -> None:
    assert dispatch_command(line, ctx).handled is False


def test_help_with_a_command_name_explains_that_command(ctx, capsys) -> None:
    res = dispatch_command("/help rewind", ctx)
    assert res.handled
    out = capsys.readouterr().out
    assert "/rewind" in out and "remove the last N turns" in out


def test_help_with_an_unknown_name_says_so(ctx, capsys) -> None:
    assert dispatch_command("/help frobnicate", ctx).handled
    assert "no command matches" in capsys.readouterr().out


def test_search_finds_an_earlier_turn_in_any_chat(ctx, capsys) -> None:
    from rat.store import SessionTurn

    ctx.engine.store.append_turn(ctx.cwd, SessionTurn.make("claude", "why does đăng nhập fail", "the cookie expired",
                                                          "verified"), chat_id="c-old")
    assert dispatch_command("/search cookie", ctx).handled
    out = capsys.readouterr().out
    assert "cookie expired" in out and "turn 1" in out


def test_search_with_no_hit_or_no_words_says_so(ctx, capsys) -> None:
    dispatch_command("/search nothinglikethis", ctx)
    assert "no match" in capsys.readouterr().out
    dispatch_command("/search", ctx)
    assert "usage: /search" in capsys.readouterr().out
