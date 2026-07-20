"""/trim, /handoff and subchat result cards spend no model tokens, so they do not count against a chat's budget."""
from __future__ import annotations

from pathlib import Path

from rat.budget_guard import chat_spent_tokens
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.store import SessionTurn


def test_bookkeeping_turns_cost_nothing(tmp_path: Path):
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "s"))
    st = eng.store.load_state()
    cid = eng.store.create_chat(proj, st, title="x")
    eng.store.append_turn(proj, SessionTurn.make("claude", "q", "a", "verified", tokens=5000), chat_id=cid)
    assert chat_spent_tokens(eng.store, proj, cid) == 5000
    eng.trim_chat(proj, cid, st)
    eng.store.append_turn(proj, SessionTurn.make("subchat", "/sub x", "[SUBCHAT RESULT] " + "r" * 4000, "ok"),
                          chat_id=cid)
    assert chat_spent_tokens(eng.store, proj, cid) == 5000
