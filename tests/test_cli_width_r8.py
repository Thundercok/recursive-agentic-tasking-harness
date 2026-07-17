"""Rows RAT draws never run past the terminal's edge: wide glyphs and narrow windows included."""
from __future__ import annotations

from pathlib import Path

import pytest
from rich.console import Console

from rat.commands import CommandContext
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionConfig, SessionManager
from rat.ui import ShellEventView
from rat.ui.theme import _fit, _vis_len


@pytest.fixture
def ctx(tmp_path: Path) -> CommandContext:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "c1")


@pytest.mark.parametrize("text", ["日本語のテキスト" * 10, "🚀 deploy " * 10, "\x1b[1m" + "漢字" * 30 + "\x1b[0m"])
def test_fit_cuts_wide_glyphs_by_columns(text) -> None:
    assert _vis_len(_fit(text, 20)) <= 20


@pytest.mark.parametrize("cols", [30, 45])
def test_dock_and_header_fit_a_narrow_terminal(ctx, monkeypatch, cols) -> None:
    import os

    from rat.ui.blocks import format_header
    from rat.ui.dock import _format_toolbar, _invalidate_toolbar_cache

    monkeypatch.setattr("shutil.get_terminal_size", lambda fallback=(100, 24): os.terminal_size((cols, 24)))
    _invalidate_toolbar_cache()
    tb = _format_toolbar(ctx.engine, "claude", ctx.chat_id, project_dir=ctx.cwd, runtime=ctx.runtime, sessions=ctx.sessions)
    assert max(_vis_len(ln) for ln in tb.splitlines()) < cols
    ctx.engine.store.rename_chat(ctx.cwd, ctx.chat_id, "a long chat title about the login flow")
    hdr = format_header(ctx.engine, ctx.cwd, ctx.chat_id, SessionConfig("claude", "sonnet-5-5", "build", "high"))
    assert max(_vis_len(ln) for ln in hdr.splitlines()) < cols


def test_header_cuts_a_wide_glyph_title_by_columns(ctx, monkeypatch) -> None:
    import os

    from rat.ui.blocks import format_header

    monkeypatch.setattr("shutil.get_terminal_size", lambda fallback=(100, 24): os.terminal_size((100, 24)))
    ctx.engine.store.rename_chat(ctx.cwd, ctx.chat_id, "ログイン画面のバグを直す" * 4)
    hdr = format_header(ctx.engine, ctx.cwd, ctx.chat_id, SessionConfig("claude", None, "build", "high"))
    assert max(_vis_len(ln) for ln in hdr.splitlines()) < 100


def test_chat_list_columns_line_up_with_a_cjk_title(ctx, capsys) -> None:
    import re

    from rat.commands import dispatch_command

    st = ctx.engine.store.load_state()
    a = ctx.engine.store.create_chat(ctx.cwd, st, title="fix login")
    b = ctx.engine.store.create_chat(ctx.cwd, st, title="ログイン画面を直す")
    dispatch_command("/c list", ctx)
    rows = [re.sub(r"\x1b\[[0-9;]*m", "", ln) for ln in capsys.readouterr().out.splitlines()]
    cols = {}
    for cid in (a, b):
        row = next(r for r in rows if cid in r)
        head = row[: row.index(" · " + cid)]
        cols[cid] = _vis_len(head.rsplit("  ", 1)[0])
    assert cols[a] == cols[b]


def test_turn_card_file_names_line_up_with_wide_names() -> None:
    from rat.ui.theme import _pad

    assert _vis_len(_pad("文件.py", 12)) == 12
    assert _vis_len(_pad("a.py", 12)) == 12
    assert _vis_len(_pad("很长的文件名字很长的文件名字.py", 12)) == 12
