"""A Desk route given no project says so; it never picks the last project used (or the server's own folder).

`find_project` without a name returns the last project used, with `Path(".")` (the server's folder, the RAT
checkout) behind it. The Desk always sends a project, so a caller that drops one got another project's board,
map or chat without a word.
"""
from __future__ import annotations

from pathlib import Path

import pytest

from rat.config import WakeupConfig
from rat.store import SessionTurn, WorkspaceStore
from tests.desk_call import desk_json


@pytest.fixture
def state(tmp_path: Path) -> Path:
    proj = (tmp_path / "proj").resolve()
    proj.mkdir()
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    store.append_turn(proj, SessionTurn.make("claude_code", "ask", "done", "verified", model="sonnet"), chat_id="c1")
    st = store.load_state()
    st.last_project = str(proj)
    st.recent_projects = [str(proj)]
    store.save_state(st)
    return tmp_path / "state"


@pytest.mark.parametrize("route,payload", [
    ("graph.get_rat_board", {"project": ""}),
    ("graph.get_rat_board", {"project": "  ", "archived": True}),
    ("graph.get_rat_board", {}),
    ("graph.get_rat_project_map", {}),
    ("graph.get_rat_project_map", {"project": ""}),
    ("graph.get_rat_capability_graph", {"project": ""}),
    ("chat_cli.get_rat_chat", {"project": "", "chatId": "c1"}),
])
def test_no_project_is_a_clear_no_project_answer(state: Path, route: str, payload: dict):
    out = desk_json(route, payload, state=state)
    assert out.get("available") is False, out
    assert "no project" in str(out.get("reason", "")).lower(), out
    assert "proj" not in str(out.get("project", "")), out


def test_a_named_project_still_answers(state: Path):
    out = desk_json("graph.get_rat_board", {"project": "proj"}, state=state)
    assert out.get("project") == "proj" and out.get("sessions"), out


def test_a_turn_with_no_project_is_refused(state: Path):
    from rat.desk_turn import place
    store = WorkspaceStore(WakeupConfig(state_dir=state))
    with pytest.raises(ValueError, match="(?i)no project"):
        place(store, store.load_state(), "", "c1")
    with pytest.raises(ValueError, match="(?i)no project"):
        place(store, store.load_state(), "   ", "c1")
