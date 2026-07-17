"""Slash-command arguments: a bad or missing argument prints usage instead of doing something else."""
from __future__ import annotations

from pathlib import Path

import pytest
from rich.console import Console

from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.store import SessionTurn
from rat.ui import ShellEventView


@pytest.fixture
def ctx(tmp_path: Path) -> CommandContext:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "c1")


def _turns(ctx: CommandContext, n: int) -> None:
    for i in range(n):
        ctx.engine.store.append_turn(ctx.cwd, SessionTurn.make("claude", f"p{i}", f"r{i}", "verified"), chat_id=ctx.chat_id)


def _count(ctx: CommandContext) -> int:
    return len(ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id))


@pytest.mark.parametrize("arg", ["abc", "0", "-2", "1.5"])
def test_rewind_with_a_bad_count_rewinds_nothing(ctx, capsys, arg) -> None:
    _turns(ctx, 3)
    dispatch_command(f"/rewind {arg}", ctx)
    assert _count(ctx) == 3
    assert "usage: /rewind" in capsys.readouterr().out


def test_rewind_counts_still_work(ctx) -> None:
    _turns(ctx, 4)
    dispatch_command("/rewind", ctx)
    assert _count(ctx) == 3
    dispatch_command("/rewind 2", ctx)
    assert _count(ctx) == 1


def test_log_shows_ten_turns_by_default_as_help_says(ctx, capsys) -> None:
    from rat.commands.table import SLASH_COMMANDS

    assert "default 10" in dict(SLASH_COMMANDS)["/log"]
    _turns(ctx, 12)
    dispatch_command("/log", ctx)
    out = capsys.readouterr().out
    assert "turn 3/12" in out and "turn 2/12" not in out


def test_log_with_a_bad_count_prints_usage(ctx, capsys) -> None:
    _turns(ctx, 2)
    dispatch_command("/log abc", ctx)
    out = capsys.readouterr().out
    assert "usage: /log" in out and "turn 1/2" not in out


@pytest.mark.parametrize("cmd,attr", [("/turbo", "turbo"), ("/assist", "assist_mode"), ("/lean", "lean_mode")])
@pytest.mark.parametrize("arg", ["status", "onn", "maybe"])
def test_switch_commands_do_not_flip_on_an_unknown_word(ctx, capsys, cmd, attr, arg) -> None:
    before = bool(getattr(ctx.sessions.state, attr))
    dispatch_command(f"{cmd} {arg}", ctx)
    assert bool(getattr(ctx.sessions.state, attr)) == before
    out = capsys.readouterr().out
    assert ("off" in out) if not before else ("on" in out)
    if arg != "status":
        assert f"usage: {cmd}" in out


@pytest.mark.parametrize("cmd,attr", [("/turbo", "turbo"), ("/assist", "assist_mode"), ("/lean", "lean_mode")])
def test_switch_commands_still_toggle_and_set(ctx, cmd, attr) -> None:
    dispatch_command(f"{cmd} on", ctx)
    assert getattr(ctx.sessions.state, attr) is True
    dispatch_command(cmd, ctx)
    assert getattr(ctx.sessions.state, attr) is False


def test_cost_takes_days_written_with_a_d(ctx, capsys) -> None:
    dispatch_command("/cost 30d", ctx)
    assert "last 30 days" in capsys.readouterr().out


def test_cost_with_a_bad_argument_prints_usage(ctx, capsys) -> None:
    dispatch_command("/cost lastweek", ctx)
    out = capsys.readouterr().out
    assert "usage: /cost" in out and "last 7 days" not in out


def test_state_done_on_an_unknown_task_marks_nothing(ctx, capsys) -> None:
    dispatch_command("/state +task write the docs", ctx)
    dispatch_command("/state done t9", ctx)
    st = ctx.engine.store.get_session_state(ctx.cwd, chat_id=ctx.chat_id)
    assert "t9" not in st.completed_tasks and "t1" in st.open_tasks
    assert "no open task t9" in capsys.readouterr().out


def test_state_done_takes_the_task_number_alone(ctx) -> None:
    dispatch_command("/state +task write the docs", ctx)
    dispatch_command("/state done 1", ctx)
    st = ctx.engine.store.get_session_state(ctx.cwd, chat_id=ctx.chat_id)
    assert "t1" in st.completed_tasks and not st.open_tasks


@pytest.mark.parametrize("line", ["/state +rule", "/state +task", "/state done", "/state bogus words"])
def test_state_with_nothing_to_save_prints_usage(ctx, capsys, line) -> None:
    dispatch_command(line, ctx)
    assert "usage: /state" in capsys.readouterr().out
    assert ctx.engine.store.get_session_state(ctx.cwd, chat_id=ctx.chat_id).is_empty()


@pytest.mark.parametrize("line", ["/p rm", "/p remove", "/project rm"])
def test_project_rm_without_a_name_prints_usage(ctx, capsys, line) -> None:
    dispatch_command(line, ctx)
    out = capsys.readouterr().out
    assert "usage: /p rm <name" in out and "/p add" not in out


def test_project_rm_of_an_unknown_name_says_so(ctx, capsys) -> None:
    dispatch_command("/p rm nosuchproject", ctx)
    assert "nosuchproject" in capsys.readouterr().out


def test_queue_rm_on_an_empty_queue_says_it_is_empty(ctx, capsys) -> None:
    dispatch_command("/queue rm 1", ctx)
    out = capsys.readouterr().out
    assert "queue is empty" in out and "1..0" not in out


def test_queue_rm_out_of_range_names_the_valid_range(ctx, capsys) -> None:
    ctx.sessions.enqueue(ctx.cwd, ctx.chat_id, "later")
    dispatch_command("/queue rm 0", ctx)
    assert "(1..1)" in capsys.readouterr().out
    assert len(ctx.sessions.list_queue(ctx.cwd, ctx.chat_id)) == 1


@pytest.mark.parametrize("name", ["it's.png", "my photo.png"])
def test_img_takes_a_file_name_with_a_quote_or_space_as_typed(ctx, capsys, name) -> None:
    from PIL import Image

    Image.new("RGB", (8, 8), (200, 30, 30)).save(ctx.cwd / name)
    dispatch_command(f"/img {name}", ctx)
    out = capsys.readouterr().out
    assert "failed" not in out and "not found" not in out


def test_img_still_reads_a_quoted_name_and_the_mono_flag(ctx, capsys) -> None:
    from PIL import Image

    Image.new("RGB", (8, 8), (200, 30, 30)).save(ctx.cwd / "my photo.png")
    dispatch_command('/img --mono "my photo.png"', ctx)
    assert "not found" not in capsys.readouterr().out


def test_rename_reports_the_title_it_saved(ctx, capsys) -> None:
    dispatch_command("/rename " + "x" * 80, ctx)
    out = capsys.readouterr().out
    saved = ctx.engine.store.get_chat_title(ctx.cwd, ctx.chat_id)
    assert len(saved) < 80 and f"renamed ▸ {saved}" in out and "x" * 80 not in out


@pytest.mark.parametrize("name", ["1BAD", "my-key"])
def test_env_set_refuses_a_bad_name_before_asking_for_the_value(ctx, capsys, monkeypatch, name) -> None:
    from rat.commands import cmd_env

    asked: list[str] = []
    monkeypatch.setattr(cmd_env, "getpass", lambda p: asked.append(p) or "secretvalue123")
    dispatch_command(f"/env set {name}", ctx)
    assert asked == []
    assert "not a valid variable name" in capsys.readouterr().out


def test_quota_credits_refuses_a_negative_amount(ctx, capsys) -> None:
    before = ctx.engine.store.read_credits()
    dispatch_command("/quota credits -5", ctx)
    assert ctx.engine.store.read_credits() == before
    assert "invalid credit number" in capsys.readouterr().out


def test_projects_range_past_the_end_says_how_long_the_file_is(ctx, capsys) -> None:
    (ctx.cwd / "ten.txt").write_text("\n".join(f"l{i}" for i in range(1, 11)) + "\n")
    dispatch_command(f"/projects {ctx.cwd.name} ten.txt:50-60", ctx)
    out = capsys.readouterr().out
    assert "L11–10" not in out and "has 10 lines" in out


def test_projects_range_written_backwards_shows_those_lines(ctx, capsys) -> None:
    (ctx.cwd / "ten.txt").write_text("\n".join(f"l{i}" for i in range(1, 11)) + "\n")
    dispatch_command(f"/projects {ctx.cwd.name} ten.txt:6-4", ctx)
    out = capsys.readouterr().out
    assert "l4" in out and "l6" in out and "l7" not in out


@pytest.mark.parametrize("typed", ["'{d}'", '"{d}"', "{esc}"])
def test_cd_takes_a_quoted_or_escaped_folder_as_dragged_into_the_terminal(ctx, typed, monkeypatch) -> None:
    folder = ctx.cwd / "my project"
    folder.mkdir()
    monkeypatch.chdir(ctx.cwd)
    arg = typed.format(d=str(folder), esc=str(folder).replace(" ", "\\ "))
    dispatch_command(f"/cd {arg}", ctx)
    assert ctx.cwd == folder.resolve()


def test_bang_cd_and_p_add_take_a_quoted_folder(ctx, monkeypatch) -> None:
    folder = ctx.cwd / "my project"
    folder.mkdir()
    monkeypatch.chdir(ctx.cwd)
    start = ctx.cwd
    dispatch_command('!cd "my project"', ctx)
    assert ctx.cwd == folder.resolve()
    ctx.cwd = start
    dispatch_command(f"/p add '{folder}'", ctx)
    assert ctx.cwd == folder.resolve()


def test_open_takes_a_quoted_file_name(ctx, monkeypatch) -> None:
    from rat.commands import open_file

    (ctx.cwd / "my file.py").write_text("x = 1\n")
    ran: list[list[str]] = []
    monkeypatch.setenv("EDITOR", "vi")
    monkeypatch.setattr(open_file.subprocess, "run", lambda cmd, **k: ran.append(cmd))
    dispatch_command("/open 'my file.py'", ctx)
    assert ran and ran[0][-1] == "my file.py"
