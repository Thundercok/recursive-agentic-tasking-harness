"""^O switcher: each chat carries the lane and model that answered last."""
from __future__ import annotations

import json
from pathlib import Path

from rat.config import WakeupConfig
from rat.session import SessionManager, session_key
from rat.store import SessionTurn, WorkspaceStore


def test_summary_has_last_lane_and_model(tmp_path: Path) -> None:
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(store, store.load_state())
    store.append_turn(proj, SessionTurn.make("claude_code", "q", "a", "verified", model="sonnet"), chat_id="c1")
    store.append_turn(proj, SessionTurn.make("agy-gemini", "q", "a", "verified"), chat_id="c2")
    by = {s.chat_id: s for s in sm.list_all_sessions(proj)}
    assert (by["c1"].last_agent, by["c1"].last_model) == ("claude_code", "sonnet")
    assert (by["c2"].last_agent, by["c2"].last_model) == ("agy-gemini", "")


def test_turn_saved_before_model_field_still_loads(tmp_path: Path) -> None:
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    store.append_turn(proj, SessionTurn.make("claude_code", "q", "a", "verified", model="opus"), chat_id="c1")
    fp = store._chat_file(proj, "c1")
    d = json.loads(fp.read_text().splitlines()[0])
    d.pop("model")
    fp.write_text(json.dumps(d) + "\n")
    assert store.load_turns(proj, chat_id="c1")[0].model == ""
