"""The board's data: each chat's state, who it waits for, and the chats that touch the same code."""
from __future__ import annotations

import os
from pathlib import Path

from rat.board import board
from rat.config import WakeupConfig
from rat.session import SessionConfig, SessionManager
from rat.store import SessionTurn, WorkspaceStore
from rat.turn_spec import TurnSpec, spec_path_for, write_pid_file


def _diff(*paths: str) -> str:
    return "".join(f"diff --git a/{p} b/{p}\n--- a/{p}\n+++ b/{p}\n@@ -1 +1 @@\n+x\n" for p in paths)


def test_board(tmp_path: Path):
    proj = tmp_path / "p"
    proj.mkdir()
    (proj / "a.py").write_text("import b\n", encoding="utf-8")
    (proj / "b.py").write_text("x = 1\n", encoding="utf-8")
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    sessions = SessionManager(store)

    def turn(chat: str, agent: str, **kw) -> None:
        store.append_turn(proj, SessionTurn.make(agent, f"ask {chat}", "done", kw.pop("verdict", "verified"), **kw), chat_id=chat)

    turn("A", "claude_code", model="haiku")
    turn("A", "claude_code", diff=_diff("a.py"), check_passed=True, model="sonnet")
    turn("A", "agy-gemini", model="pro")
    turn("A", "agy-gemini", model="pro")
    turn("B", "claude", diff=_diff("b.py"), check_passed=False)
    turn("C", "claude", verdict="rejected")
    base = tmp_path / "state" / "turns" / "p-A-1"
    spec = TurnSpec(project_dir=str(proj.resolve()), chat_id="A", prompt="x", config={"mode": "build"},
                    events_path=f"{base}.jsonl", pid_path=f"{base}.pid")
    base.parent.mkdir(parents=True)
    spec.save(spec_path_for(spec))
    write_pid_file(Path(spec.pid_path), os.getpid())
    sessions.enqueue(proj, "B", "next", config=SessionConfig(mode="build"))

    got = board(store, proj, sessions.state)
    by = {s["id"]: s for s in got["sessions"]}
    assert (by["A"]["status"], by["A"]["mode"], by["A"]["check"], by["A"]["files"]) == ("working", "build", "passed", ["a.py"])
    assert by["A"]["legs"] == [{"agent": "claude", "model": "sonnet"}, {"agent": "agy-gemini", "model": "pro"}]
    assert (by["B"]["status"], by["B"]["queued"], by["B"]["waiting_for"], by["B"]["check"]) == ("queued", 1, "A", "failed")
    assert by["C"]["status"] == "failed" and by["C"]["files"] == [] and by["C"]["waiting_for"] is None
    assert got["couplings"] == [{"a": "A", "b": "B", "kind": "import", "a_file": "a.py", "b_file": "b.py"}]


def test_an_empty_project(tmp_path: Path):
    got = board(WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state")), tmp_path)
    assert got["available"] is True and got["sessions"] == [] and got["couplings"] == []
