"""Handing off a chat that itself began with a handoff keeps the real goal, not "[State Handoff ...]"."""
from __future__ import annotations

from pathlib import Path

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.handoff import run_handoff
from rat.store import SessionTurn


def test_second_handoff_keeps_the_original_goal(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("PATH", "/usr/bin:/bin")  # no ollama: the plain summary is used
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "s"))
    st = eng.store.load_state()
    cid = eng.store.create_chat(proj, st, title="x")
    eng.store.append_turn(proj, SessionTurn.make("claude", "add CSV export to the report page", "Done.", "verified"),
                          chat_id=cid)
    first = run_handoff(eng, proj, cid, st, use_ollama=False)
    assert "Goal: add CSV export" in first.summary
    eng.store.append_turn(proj, SessionTurn.make("claude", "now add a test", "Added test_export.", "verified"),
                          chat_id=first.new_chat_id)
    second = run_handoff(eng, proj, first.new_chat_id, st, use_ollama=False)
    assert "Goal: add CSV export to the report page" in second.summary
    assert "[State Handoff" not in second.summary


def test_the_state_line_uses_a_change_that_nothing_checked(tmp_path: Path):
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "s"))
    st = eng.store.load_state()
    cid = eng.store.create_chat(proj, st, title="x")
    for text, verdict, claims in (("Old answer.", "verified", []), ("Added the export.", "low", []),
                                  ("All tests pass.", "low", ["tests pass"])):
        eng.store.append_turn(proj, SessionTurn.make("claude", "go on", text, verdict, unsupported_claims=claims), chat_id=cid)
    assert "State: Added the export." in run_handoff(eng, proj, cid, st, use_ollama=False).summary
