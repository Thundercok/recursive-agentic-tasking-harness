"""Web Desk /trim and /handoff act on the chat they are named, not on "the active chat" of the server's own folder.

The routes' scripts are cut out of the TypeScript source and run as the server runs them (python -c, payload on stdin,
cwd = the checkout), so they test the shipped code."""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

from rat.config import load_config
from rat.store import SessionTurn, WorkspaceStore
from tests.test_tree_desk_answer_race import route_script

ROOT = Path(__file__).resolve().parents[1]
TRIM = ("server/ratCoreExecutionRoutes.ts", "app.post('/api/rat-core/trim'")


def _run(state: Path, payload: dict) -> dict:
    env = dict(os.environ, RAT_STATE_DIR=str(state), PYTHONPATH=str(ROOT), PYTHONIOENCODING="utf-8")
    out = subprocess.run([sys.executable, "-c", route_script(*TRIM)], input=json.dumps(payload), capture_output=True, text=True,
                         env=env, cwd=str(ROOT), timeout=60)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout.strip().splitlines()[-1])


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
    assert store._chat_file(ROOT, "mine").read_bytes() == before

    out = _run(state, {"project": str(tmp_path / "nowhere"), "chatId": "c1"})
    assert out["ok"] is False and "nowhere" in out["reason"], out
