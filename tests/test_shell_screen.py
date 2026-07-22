"""The everyday shell screen: the prompt is short, the dock is one line right under it, nothing wraps at 80 columns."""
from __future__ import annotations

import re
from types import SimpleNamespace

import pytest

from rat.ui import dock
from rat.ui.prompter import hug_input, prompt_label

ANSI = re.compile(r"\x1b\[[0-9;]*m")


def plain(s: str) -> str:
    return ANSI.sub("", s)


# what the user's screen had on 2026-12-23, as dock parts
ALERT = "⚠ Chat is repeating itself  → /rewind 1 · 0 corrections / 3 failures recently · last 3 turns"
CHATS = dock.chats_segment(unread_items=[("c-a9d627", "done"), ("c-e1c999", "done")])
QUOTA = "claude  7d ~81%  5h ~100%"
CTX = "ctx 28k/180k  · cache 97%"


@pytest.mark.parametrize("cols", [80, 120])
def test_the_users_screen_is_one_dock_line_that_fits(cols):
    line = dock.dock_line([("alert", ALERT), ("chats", CHATS), ("route", dock.route_segment("claude", "sonnet")),
                           ("ctx", CTX), ("quota", QUOTA)], cols)
    assert "\n" not in line
    assert len(plain(line)) <= cols - 1
    assert "Chat is repeating" in plain(line) and "7d ~81%" in plain(line)  # the alert and the quota always stay


def test_parts_drop_in_order_route_then_ctx_then_chats():
    parts = [("chats", CHATS), ("route", "sonnet"), ("ctx", CTX), ("quota", QUOTA)]
    wide = plain(dock.dock_line(parts, 200))
    assert all(x in wide for x in ("2 done", "sonnet", "ctx 28k", "7d ~81%"))
    mid = plain(dock.dock_line(parts, 70))
    assert "sonnet" not in mid and "ctx 28k" in mid and "2 done" in mid
    narrow = plain(dock.dock_line(parts, 40))
    assert "ctx" not in narrow and "7d ~81%" in narrow


def test_other_chats_are_counted_in_words_needs_you_first():
    seg = plain(dock.chats_segment(working=1, unread_items=[("a", "done"), ("b", "failed"), ("c", "done")],
                                   queued=2, jobs=1))
    assert seg == "● 1 working · ✗ 1 failed · ✓ 2 done ^O · 2 queued · 1 job"
    assert dock.chats_segment() == ""


def test_prompt_names_the_chat():
    # Was mode·effort only; the user lost track of which chat they were typing into (control-room design, goal 1).
    assert plain(prompt_label("tool-lm", "login fix", "auto", "medium", key="k")) == "tool-lm · login fix ❯ "


def test_prompt_shows_mode_and_effort_only_when_not_default():
    assert plain(prompt_label("tool-lm", "login fix", "plan", "medium", key="k")) == "plan · tool-lm · login fix ❯ "
    assert plain(prompt_label("tool-lm", "login fix", "auto", "high", key="k")) == "auto·high · tool-lm · login fix ❯ "
    assert plain(prompt_label("tool-lm", "login fix", "build", "", key="k")) == "build · tool-lm · login fix ❯ "


def test_prompt_name_is_clipped_by_columns():
    long_vn = "sửa lỗi đăng nhập khi người dùng đổi mật khẩu rồi quay lại trang chủ ngay"
    out = plain(prompt_label("recursive-agentic-tasking-harness", long_vn, "auto", "medium", key="k"))
    assert dock._vis_len(out) <= 32 and out.endswith(" ❯ ")
    assert "sửa lỗi" in out  # the chat title keeps room; the project name gives way first
    wide = plain(prompt_label("p", "中文标题" * 10, "auto", "medium", key="k"))
    assert dock._vis_len(wide) <= 32


def test_each_chat_keeps_its_colour():
    from rat.ui.theme import chat_colour

    assert chat_colour("proj_1:c-a") == chat_colour("proj_1:c-a")
    assert len({chat_colour(f"p:c-{i}") for i in range(40)}) > 1
    assert chat_colour("proj_1:c-a") in prompt_label("p", "t", "auto", "medium", key="proj_1:c-a")


def test_terminal_title_starts_with_the_chat():
    assert dock.window_title("login fix", "tool-lm", working=0, unread=0, health=90) == "login fix · tool-lm · RAT · ♥ 90%"
    assert dock.window_title("", "tool-lm", working=2, unread=0, health=90) == "new chat · tool-lm · RAT · ● 2 working"
    assert dock.window_title("x", "p", working=0, unread=3, health=90) == "x · p · RAT · ◆ 3 unread"


def test_input_takes_only_its_own_lines_until_a_menu_opens():
    from prompt_toolkit import PromptSession
    from prompt_toolkit.completion import WordCompleter
    from prompt_toolkit.input import create_pipe_input
    from prompt_toolkit.layout.controls import BufferControl
    from prompt_toolkit.output import DummyOutput

    with create_pipe_input() as inp:
        s = PromptSession(completer=WordCompleter(["/run"]), complete_while_typing=True, input=inp,
                          output=DummyOutput())
        hug_input(s)
        win = next(w for w in s.layout.find_all_windows()
                   if isinstance(w.content, BufferControl) and w.content.buffer is s.default_buffer)
        assert win.dont_extend_height()
        assert win.height().min == 0  # was 8 blank rows reserved, then the dock pushed to the screen bottom
        s.default_buffer.complete_state = SimpleNamespace()
        assert win.height().min == s.reserve_space_for_menu


def test_placeholder_never_wraps_after_a_long_prompt():
    from rat.ui.prompter import fit_placeholder

    label = prompt_label("demo", "fix the login test", "build", "", key="k")
    tip = fit_placeholder("Ask anything · / commands · @ file · ⇧Tab mode", label, 80)
    assert dock._vis_len(label) + dock._vis_len(tip) <= 79
    assert plain(tip).startswith("Ask anything")
    assert fit_placeholder("short", label, 80) == "short"


def test_start_line_is_one_line_at_80(tmp_path, monkeypatch):
    import shutil
    from os import terminal_size

    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.runtime import ExecutionManager
    from rat.session import SessionManager
    from rat.store import SessionTurn
    from rat.ui import ShellEventView

    monkeypatch.setattr(shutil, "get_terminal_size", lambda *a, **k: terminal_size((80, 24)))
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    view = ShellEventView(eng, sm, ExecutionManager(eng, sm))
    eng.store.append_turn(proj, SessionTurn.make("claude_code", "go", "word " * 40, "verified"), chat_id="a")
    out: list[str] = []
    view.enter_session(proj, "a", out.append)
    last = [plain(ln) for chunk in out for ln in chunk.splitlines() if "↳ last" in ln]
    assert len(last) == 1
    assert dock._vis_len(last[0]) <= 79 and last[0].endswith("(/log history)")
