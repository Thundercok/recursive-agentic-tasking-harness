"""Switching to another chat clears the visible screen on a terminal and repaints that chat's last exchange."""
from __future__ import annotations

import re
import sys
from pathlib import Path

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.store import SessionTurn
from rat.ui import ShellEventView
from rat.ui.events import _CLEAR_VISIBLE, _tail_for_screen


def _view(tmp_path: Path):
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    view = ShellEventView(eng, sm, ExecutionManager(eng, sm))
    eng.store.append_turn(proj, SessionTurn.make("claude", "why is it slow", "The cache is cold.", "verified"), chat_id="b")
    return proj, view


def test_a_real_switch_on_a_terminal_clears_and_repaints(tmp_path: Path, monkeypatch) -> None:
    proj, view = _view(tmp_path)
    monkeypatch.setattr(sys.stdout, "isatty", lambda: True, raising=False)
    out: list[str] = []
    view.enter_session(proj, "a", out.append)
    assert _CLEAR_VISIBLE not in out  # first entry never wipes the user's terminal
    out.clear()
    view.enter_session(proj, "b", out.append)
    text = re.sub(r"\x1b\[[0-9;]*m", "", "\n".join(out))
    assert out.index(_CLEAR_VISIBLE) > 0 and "left p" in text  # the marker is printed before the clear
    assert "why is it slow" in text and "The cache is cold." in text


def test_no_clear_when_not_a_terminal_or_same_chat(tmp_path: Path, monkeypatch) -> None:
    proj, view = _view(tmp_path)
    out: list[str] = []
    view.enter_session(proj, "a", out.append)
    view.enter_session(proj, "b", out.append)  # pytest's stdout is not a tty
    monkeypatch.setattr(sys.stdout, "isatty", lambda: True, raising=False)
    view.enter_session(proj, "b", out.append)  # same chat again
    assert _CLEAR_VISIBLE not in out


def test_tail_keeps_the_end_and_counts_the_cut() -> None:
    body = "\n".join(f"line {i}" for i in range(30))
    out = _tail_for_screen(body, 10)
    assert "line 29" in out and "line 0\n" not in out and "20 earlier" in out
    assert _tail_for_screen("a\nb", 10) == "a\nb"
