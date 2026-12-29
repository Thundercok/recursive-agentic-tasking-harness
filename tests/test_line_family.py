"""The web graph knows which chat opened which, and what a chat waits for."""
from __future__ import annotations

import subprocess

from rat import children
from rat.config import WakeupConfig
from rat.line import line
from rat.store import SessionTurn, WorkspaceStore


def test_smaller_chats_hang_under_the_chat_that_opened_them(tmp_path) -> None:
    repo = tmp_path / "app"
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    state = store.load_state()
    state.recent_projects = [str(repo)]
    store.save_state(state)
    store.append_turn(repo, SessionTurn.make("claude_code", "build the shop", "Opened two chats.", "verified"), chat_id="c-top")
    first, second = children.open_children(store, repo, "c-top", ["cart: build it", "search: build it"], 0)

    def jobs() -> dict[str, dict]:
        return {j["id"]: j for p in line(store, state)["projects"] for j in p["jobs"]}

    got = jobs()
    assert (got[first]["openedBy"], got[first]["state"], got[first]["note"]) == ("c-top", "queued", "waits its turn")
    assert (got["c-top"]["state"], got["c-top"]["note"]) == ("queued", "0 of 2 smaller chats done")
    assert "openedBy" not in got["c-top"]

    with children.editing(store, repo) as links:
        links[first]["status"], links[second]["status"] = "done", "skipped"
    got = jobs()
    assert got["c-top"]["state"] == "finished" and got[second]["note"] == "skipped"


def test_the_boards_come_along_when_asked(tmp_path) -> None:
    from rat.line import line_with_boards

    repo = tmp_path / "app"
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    state = store.load_state()
    state.recent_projects = [str(repo)]
    store.append_turn(repo, SessionTurn.make("claude_code", "hello", "Done.", "verified"), chat_id="c-1")
    out = line_with_boards(store, state, repo, archived=True, boards=5)
    assert [b["project"] for b in out["boards"]] == ["app"] and out["boards"][0]["sessions"][0]["id"] == "c-1"
    assert line_with_boards(store, state, repo, archived=False, boards=0)["boards"] == []
