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


def test_prompt_is_mode_and_effort_only():
    assert plain(prompt_label("auto", "high")) == "auto·high ❯ "
    assert plain(prompt_label("plan", "")) == "plan ❯ "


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
