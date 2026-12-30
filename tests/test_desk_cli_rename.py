"""The Web Desk's `/rename <title>` (POST /api/rat/cli-action, action "rename").

The route's script renamed "the active chat" of `Path(".")`, which is the server's own folder (the RAT checkout), not
the chat the user had selected: renaming a node in any repo renamed an unrelated chat of the RAT checkout. The route
now renames the chat it is given (`project` + `chatId`) and refuses without one.

These tests run the route's own script, cut out of the TypeScript source, as the server does (python -c, payload on
stdin, cwd = the checkout), so they test the shipped code.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

from rat.config import load_config
from rat.store import WorkspaceStore

from tests.test_tree_desk_answer_race import route_script

ROOT = Path(__file__).resolve().parents[1]
CLI_ACTION = ("server/ratDiagnosticsChatCliRoutes.ts", "app.post('/api/rat/cli-action'")


def _run(state: Path, payload: dict) -> dict:
    env = dict(os.environ, RAT_STATE_DIR=str(state), PYTHONPATH=str(ROOT), PYTHONIOENCODING="utf-8")
    out = subprocess.run([sys.executable, "-c", route_script(*CLI_ACTION)], input=json.dumps(payload),
                         capture_output=True, text=True, env=env, cwd=str(ROOT), timeout=60)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout.strip().splitlines()[-1])


def _setup(tmp_path: Path, monkeypatch) -> tuple[Path, Path]:
    state = tmp_path / "state"
    proj = tmp_path / "proj"
    proj.mkdir()
    monkeypatch.setenv("RAT_STATE_DIR", str(state))
    store = WorkspaceStore(load_config())
    st = store.load_state()
    st.recent_projects = [str(proj)]
    store.ensure_chat(proj, "c1", "first prompt")
    store.ensure_chat(ROOT, "mine", "a chat of the RAT checkout")
    store.set_active_chat(ROOT, "mine", st)
    store.rename_chat(ROOT, "mine", "keep this name")
    store.save_state(st)
    return state, proj


def _titles(state: Path, project: Path, monkeypatch) -> dict[str, str]:
    monkeypatch.setenv("RAT_STATE_DIR", str(state))
    return WorkspaceStore(load_config())._load_titles(project)


def test_rename_renames_the_chat_it_is_given_not_one_of_the_server_folder(tmp_path: Path, monkeypatch):
    state, proj = _setup(tmp_path, monkeypatch)
    out = _run(state, {"action": "rename", "title": "New name", "project": str(proj), "chatId": "c1"})
    assert out["ok"] is True, out
    assert _titles(state, ROOT, monkeypatch).get("mine") == "keep this name"
    assert _titles(state, proj, monkeypatch).get("c1") == "New name"


def test_rename_without_a_chat_renames_nothing(tmp_path: Path, monkeypatch):
    state, proj = _setup(tmp_path, monkeypatch)
    out = _run(state, {"action": "rename", "title": "New name"})
    assert out["ok"] is False, out
    assert _titles(state, ROOT, monkeypatch).get("mine") == "keep this name"
    assert _titles(state, proj, monkeypatch).get("c1") == "first prompt"


def test_rename_of_a_project_rat_does_not_know_renames_nothing(tmp_path: Path, monkeypatch):
    state, proj = _setup(tmp_path, monkeypatch)
    out = _run(state, {"action": "rename", "title": "New name", "project": str(tmp_path / "nowhere"), "chatId": "c1"})
    assert out["ok"] is False, out
    assert _titles(state, ROOT, monkeypatch).get("mine") == "keep this name"
