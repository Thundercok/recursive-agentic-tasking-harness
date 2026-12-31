"""Web Desk /trim and /handoff act on the chat they are named, not on "the active chat" of the server's own folder.

The routes' functions (rat/desk/execution.py) run as the server runs them (their payload, cwd = the checkout), so
they test the shipped code."""
from __future__ import annotations

from pathlib import Path

from rat.config import load_config
from rat.store import SessionTurn, WorkspaceStore
from tests.desk_call import desk_json

ROOT = Path(__file__).resolve().parents[1]
TRIM = "execution.post_rat_core_trim"


def _run(state: Path, payload: dict) -> dict:
    return desk_json(TRIM, payload, state=state)


def test_trim_trims_the_chat_it_is_named(tmp_path: Path, monkeypatch):
    state, proj = tmp_path / "state", tmp_path / "proj"
    proj.mkdir()
    monkeypatch.setenv("RAT_STATE_DIR", str(state))
    store = WorkspaceStore(load_config())
    st = store.load_state()
    store.record_project_visit(proj, st)
    store.append_turn(proj, SessionTurn.make("claude", "go", "Done.", "verified"), chat_id="c1")
    store.append_turn(ROOT, SessionTurn.make("claude", "mine", "a chat of the RAT checkout", "verified"), chat_id="mine")
    st = store.load_state()
    store.set_active_chat(ROOT, "mine", st)
    store.save_state(st)
    before = store._chat_file(ROOT, "mine").read_bytes()

    out = _run(state, {"project": str(proj), "chatId": "c1"})
    assert out["ok"] is True and out["chat_id"] == "c1", out
    assert out["trimmed"] is False and out["saved"] == 0  # a 2-word chat: nothing to trim, left as it was
    assert store._chat_file(ROOT, "mine").read_bytes() == before

    out = _run(state, {"project": str(tmp_path / "nowhere"), "chatId": "c1"})
    assert out["ok"] is False and "nowhere" in out["reason"], out
