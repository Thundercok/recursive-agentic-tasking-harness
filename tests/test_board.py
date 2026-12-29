"""The board speaks the web app's BoardSession and SessionCoupling, from what RAT really stored."""
from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from rat.board import board, find_project
from rat.config import WakeupConfig
from rat.flow import FlowResult, Step
from rat.session import SessionConfig, SessionManager
from rat.store import SessionTurn, WakeupState, WorkspaceStore
from rat.turn_spec import TurnSpec, spec_path_for, write_pid_file

# src/engine/workspaceBoard.ts
REQUIRED = {"id", "title", "agent", "status", "loopPath", "touchedFiles", "importedFiles", "settled", "updatedAtMinutesAgo"}
OPTIONAL = {"activeNode", "queuedBehindId", "queueRank", "needsYouQuestion", "needsYouOptions", "needsYouRecommended", "offersGoOnOrder", "archived"}


class World:
    def __init__(self, tmp_path: Path) -> None:
        self.proj = (tmp_path / "p").resolve()
        self.proj.mkdir()
        (self.proj / "a.py").write_text("import b\n", encoding="utf-8")
        (self.proj / "b.py").write_text("x = 1\n", encoding="utf-8")
        self.store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
        self.sessions = SessionManager(self.store)

    def turn(self, chat: str, reply: str = "done", *files: str, verdict: str = "verified", agent: str = "claude_code",
             model: str = "sonnet") -> None:
        diff = "".join(f"diff --git a/{p} b/{p}\n--- a/{p}\n+++ b/{p}\n@@ -1 +1 @@\n+x\n" for p in files)
        self.store.append_turn(self.proj, SessionTurn.make(agent, f"ask {chat}", reply, verdict, diff=diff, model=model),
                               chat_id=chat)

    def flow(self, chat: str, end: str, *nodes: str, order: bool = False, proof: str = "") -> None:
        path = tuple(Step(n, True, "x") for n in nodes)
        self.store.append_flow(self.proj, chat, FlowResult(end, "", path, True, order, proof), tokens=1, check_seconds=None)

    def live(self, chat: str, *nodes: str) -> None:
        base = self.store.cfg.state_dir / "turns" / f"p-{chat}-1"
        spec = TurnSpec(project_dir=str(self.proj), chat_id=chat, prompt="x", config={"mode": "build"},
                        events_path=f"{base}.jsonl", pid_path=f"{base}.pid")
        base.parent.mkdir(parents=True, exist_ok=True)
        lines = [json.dumps({"__dc__": "rat.runtime:ProgressEvent", "node": n}) for n in nodes]
        Path(spec.events_path).write_text("\n".join([*lines, '{"half": "node": "']), encoding="utf-8")
        spec.save(spec_path_for(spec))
        write_pid_file(Path(spec.pid_path), os.getpid())

    def get(self) -> tuple[dict, list]:
        got = board(self.store, self.proj, self.sessions.state)
        for s in got["sessions"]:
            assert REQUIRED <= set(s) <= REQUIRED | OPTIONAL
        return {s["id"]: s for s in got["sessions"]}, got["couplings"]


@pytest.fixture
def world(tmp_path: Path) -> World:
    return World(tmp_path)


def test_a_running_chat_and_the_ones_behind_it(world: World):
    world.turn("A", "done", "a.py")
    world.live("A", "do", "rules", "check", "fix")
    world.turn("B", "done", "b.py")
    world.turn("C")
    for chat in ("C", "B"):
        world.sessions.enqueue(world.proj, chat, "next", config=SessionConfig(mode="build"))
    by, pairs = world.get()
    assert by["A"]["status"] == "running" and by["A"]["agent"] == "claude · sonnet"
    assert by["A"]["loopPath"] == ["do", "rules", "check", "fix"] and by["A"]["activeNode"] == "fix"
    assert by["A"]["touchedFiles"] == ["a.py"] and by["A"]["importedFiles"] == ["b.py"]
    assert [(by[c]["status"], by[c]["queuedBehindId"], by[c]["queueRank"]) for c in "CB"] == [("queued", "A", 1), ("queued", "A", 2)]
    assert pairs == [{"fromId": "B", "toId": "A", "kind": "import_dep", "sharedFiles": ["b.py"]}]


def test_how_a_chat_ended(world: World):
    world.turn("proven")
    world.flow("proven", "proven", "do", "rules", "check", "prove", "add_test", "check", "prove")
    world.turn("ordered")
    world.flow("ordered", "done", "do", "continue", "check", "ask", "go_on", order=True, proof="proven")
    world.turn("red")
    world.flow("red", "failed", "do", "stronger", "check", "fix", "check")
    world.turn("rejected", verdict="rejected")
    world.turn("plain")
    by, pairs = world.get()
    assert {c: s["status"] for c, s in by.items()} == {
        "proven": "proven", "ordered": "proven", "red": "failed", "rejected": "failed", "plain": "done"}
    assert by["proven"]["loopPath"] == ["do", "rules", "check", "prove", "check", "prove"]
    assert by["ordered"]["loopPath"] == ["do", "check", "ask", "go_on"]
    assert by["plain"]["loopPath"] == [] and by["plain"]["settled"] == "done" and pairs == []


def test_a_cut_off_chat_is_stopped_not_failed(world: World):
    """The terminal says "hit its turn cap"; the board called the same chat failed."""
    world.store.append_turn(world.proj, SessionTurn.make("agy-gemini", "ask", "", "rejected", capped=True), chat_id="cut")
    # Saved before `capped` existed: the last step of the flow says it, and a reply means the answer was written.
    world.turn("old", "All done.", verdict="rejected")
    world.turn("old_empty", "", verdict="rejected")
    for chat in ("old", "old_empty"):
        capped = FlowResult("stopped", "the run hit its cap", (Step("continue", "capped", False),), False)
        world.store.append_flow(world.proj, chat, capped, tokens=1, check_seconds=None)
    by, _ = world.get()
    assert {c: s["status"] for c, s in by.items()} == {"cut": "stopped", "old": "done", "old_empty": "stopped"}


def test_a_question_is_on_the_card(world: World):
    world.turn("go", "Parser fixed.\n<ask>\nWhat next?\n1. Add the tests *\n2. Clean up the lexer\n</ask>")
    world.turn("yes", "Ready.\n<ask>\nPush to main?\n1. Yes, push *\n2. No\n</ask>")
    by, _ = world.get()
    assert (by["go"]["status"], by["go"]["needsYouQuestion"], by["go"]["offersGoOnOrder"]) == ("needs_you", "What next?", True)
    assert (by["yes"]["status"], by["yes"]["offersGoOnOrder"]) == ("needs_you", False)


def test_an_empty_project(world: World):
    assert world.get() == ({}, [])


def test_which_project(tmp_path: Path):
    a, b, web = (tmp_path / n for n in ("alpha", "Beta", "web"))
    for p in (a, b, web):
        p.mkdir()
    state = WakeupState(last_project=str(b), recent_projects=[str(b), str(a), str(tmp_path / "gone")])
    assert find_project(state) == b  # the last one used
    assert find_project(state, "alpha", web) == a and find_project(state, "beta", web) == b  # by name
    assert find_project(state, str(a), web) == a  # by path
    assert find_project(state, "web", web) == web.resolve()  # the web app's own folder
    assert find_project(state, "gone", web) is None and find_project(state, "/etc", web) is None  # not RAT's
    assert find_project(WakeupState(), "", web) == web.resolve()


def test_board_recovers_archived_and_renamed_repo_sessions(tmp_path: Path):
    old_repo = (tmp_path / "aio-messenger-cli").resolve()
    new_repo = (tmp_path / "discrete-messenger").resolve()
    old_repo.mkdir()
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    sessions = SessionManager(store)

    # Save and archive a chat under the old repo name before it gets renamed on disk
    diff = "diff --git a/src/crypto.rs b/src/crypto.rs\n--- a/src/crypto.rs\n+++ b/src/crypto.rs\n@@ -1 +1 @@\n+x\n"
    store.append_turn(
        old_repo,
        SessionTurn.make("claude_code", "<pasted id=1>\nVerify ratchet key rotation", "Ratchet keys verified.", "verified", diff=diff, model="opus"),
        chat_id="c-old1",
    )
    store.append_flow(old_repo, "c-old1", FlowResult("proven", "", (Step("do", True, "ok"), Step("prove", True, "ok")), True, False, "proven"), tokens=50, check_seconds=1.0)
    store.archive_chat(old_repo, "c-old1", sessions.state)

    # Rename directory on disk -> old_repo no longer exists, new_repo does
    old_repo.rename(new_repo)
    sessions.state.recent_projects = [str(old_repo)]

    found = find_project(sessions.state, "discrete-messenger", allow_archived_slugs=True, store=store)
    assert found == new_repo
    got = board(store, found, sessions.state, include_archived=True)
    by_id = {s["id"]: s for s in got["sessions"] if s["id"] == "c-old1"}
    assert "c-old1" in by_id
    s = by_id["c-old1"]
    assert REQUIRED <= set(s) <= REQUIRED | OPTIONAL
    assert s["archived"] is True
    assert s["status"] == "proven"
    assert s["agent"] == "claude · opus"
    assert s["touchedFiles"] == ["src/crypto.rs"]
    assert not s["title"].lower().startswith("<pasted")
