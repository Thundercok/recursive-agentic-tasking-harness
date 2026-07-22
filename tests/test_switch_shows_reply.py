"""Coming back to a chat shows its whole last reply, so /log is not needed to read it (control-room design, goal 3)."""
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

_ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")


def _switch_back(tmp_path: Path, monkeypatch, n_lines: int) -> str:
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    view = ShellEventView(eng, sm, ExecutionManager(eng, sm))
    reply = "\n".join(f"- line {i:03d} of the reply" for i in range(1, n_lines + 1))  # one rendered line each
    eng.store.append_turn(proj, SessionTurn.make("claude", "write it all", reply, "verified"), chat_id="b")
    eng.store.append_turn(proj, SessionTurn.make("claude", "hi", "hello", "verified"), chat_id="a")
    monkeypatch.setattr(sys.stdout, "isatty", lambda: True, raising=False)
    out: list[str] = []
    view.enter_session(proj, "b", out.append)
    view.enter_session(proj, "a", out.append)
    out.clear()
    view.enter_session(proj, "b", out.append)
    return _ANSI.sub("", "\n".join(out))


def test_return_prints_whole_reply(tmp_path, monkeypatch):
    text = _switch_back(tmp_path, monkeypatch, 120)
    assert all(f"line {i:03d} of the reply" in text for i in range(1, 121))
    assert "/log for the whole reply" not in text


def test_return_cuts_only_past_400_lines(tmp_path, monkeypatch):
    text = _switch_back(tmp_path, monkeypatch, 500)
    cut = [ln for ln in text.splitlines() if "earlier line(s)" in ln]
    from rat.ui.text import render_reply_ansi

    rendered = render_reply_ansi("\n".join(f"- line {i:03d} of the reply" for i in range(1, 501)))
    over = len(rendered.splitlines()) - 400  # the cut counts rendered lines (the renderer adds a blank one)
    assert len(cut) == 1 and "/log" in cut[0] and f"⋮ {over} earlier line(s)" in cut[0] and over in (100, 101)
    assert "line 500 of the reply" in text and "line 001 of the reply" not in text
