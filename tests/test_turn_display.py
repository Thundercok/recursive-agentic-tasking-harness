"""Live turn display: tool calls print as they happen; folded mode keeps the one-line step summary."""
from __future__ import annotations

import queue
import re

from rat_core.runtime import ParagraphEvent, ToolEvent
from rat_core.ui import ShellEventView, _is_narration

_ANSI = re.compile(r"\x1b\[[0-9;]*m")


def _view(live: bool = False) -> ShellEventView:
    v = object.__new__(ShellEventView)
    v.in_flight_rendered, v.unread_finished, v.pending_steps, v.last_steps = {}, {}, {}, {}
    v.held_para, v.step_caption, v.live_run_open = {}, {}, set()
    v.live_steps = live
    v.runtime = type("R", (), {"event_queue": queue.Queue()})()
    return v


def _run(v: ShellEventView, events: list) -> str:
    out: list[str] = []
    for ev in events:
        v.runtime.event_queue.put(ev)
    v.drain_events("s", out.append)
    v._emit_steps_summary("s", True, out.append)  # what TurnFinished does for streamed turns
    v._flush_held("s", True, out.append)
    return _ANSI.sub("", "".join(out))


def _tool(i: int) -> ToolEvent:
    return ToolEvent("s", i, "run", "cmd", 0, False, float(i))


def test_narration_between_tools_becomes_step_caption() -> None:
    txt = _run(_view(), [
        _tool(1), _tool(2),
        ParagraphEvent("s", "Zsh is expanding the globs, so I'll quote them."),
        _tool(3), _tool(4),
        ParagraphEvent("s", "## Result\n\nAll good."),
    ])
    assert "Ran 2 step(s)" in txt and "Ran 2 step(s) · 4.0s — Zsh is expanding the globs" in txt
    assert "\nZsh is expanding" not in txt  # not printed as its own block
    assert "All good." in txt


def test_short_final_sentence_is_still_printed_as_answer() -> None:
    txt = _run(_view(), [_tool(1), ParagraphEvent("s", "Done: 28/28 tests pass.")])
    assert "Done: 28/28 tests pass." in txt
    assert "— Done" not in txt


def test_structured_or_long_text_is_never_treated_as_narration() -> None:
    assert not _is_narration("- a bullet")
    assert not _is_narration("line one\nline two")
    assert not _is_narration("x" * 200)
    assert _is_narration("Now the package __init__.py, then I'll check for undefined names.")


def _edit(i: int, path: str) -> ToolEvent:
    return ToolEvent("s", i, "edit", path, 0, False, float(i))


def test_live_mode_prints_each_tool_as_it_happens() -> None:
    v = _view(live=True)
    out: list[str] = []
    v.runtime.event_queue.put(_tool(1))
    v.drain_events("s", out.append)
    assert "$ run cmd" in _ANSI.sub("", "".join(out))  # visible before the turn produces any text

    txt = _run(v, [
        _edit(2, "rat_core/engine.py"),
        ParagraphEvent("s", "Zsh is expanding the globs, so I'll quote them."),
        _tool(3),
        ParagraphEvent("s", "## Result\n\nAll good."),
    ])
    assert "✎ edit rat_core/engine.py" in txt
    assert "⋯ Zsh is expanding the globs" in txt  # narration becomes a caption above the next tool
    assert "Ran " not in txt  # no summary line: the steps are already on screen
    assert "All good." in txt
    assert [st.step_id for st in v.last_steps["s"][1]] == [3]  # /steps still has the last segment


def test_live_tool_lines_in_one_run_have_no_blank_lines_between() -> None:
    v = _view(live=True)
    out: list[str] = []
    for ev in (_tool(1), _tool(2), _tool(3)):
        v.runtime.event_queue.put(ev)
    v.drain_events("s", out.append)
    assert out[0].startswith("\n") and not out[1].startswith("\n") and not out[2].startswith("\n")


def test_live_tool_line_is_cut_to_window_width() -> None:
    from rat_core.ui.blocks import format_live_tool_line

    line = _ANSI.sub("", format_live_tool_line(ToolEvent("s", 1, "run", "x" * 300, 0, False, 1.0), 60))
    assert len(line) <= 59 and line.endswith("…")
