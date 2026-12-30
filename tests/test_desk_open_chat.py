"""The Web Desk's drawer reads the chat the user has open, not the server's own folder.

GET /api/rat-core/status, GET /api/rat/cli-state and POST /api/rat/cli-action (doctor, skills) read `Path(".")`: the
folder the server runs in (the RAT checkout), so the drawer showed the health and skills of an unrelated chat. They
now take `project` + `chatId` as /rename does and resolve them with `find_project`; without them they show no chat.

The routes run as the server runs them: rat.desk functions in this process, the scripts still in the TypeScript cut
out of it (payload on stdin, cwd = the checkout).
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

from rat.config import load_config
from rat.skills import Skill, save_skill, skills_path_for
from rat.store import SessionTurn, WorkspaceStore

from tests.desk_call import desk_json
from tests.test_tree_desk_answer_race import route_script

ROOT = Path(__file__).resolve().parents[1]
STATUS = "status.get_rat_core_status"
CLI_STATE = ("server/ratDiagnosticsChatCliRoutes.ts", "app.get('/api/rat/cli-state'")
CLI_ACTION = ("server/ratDiagnosticsChatCliRoutes.ts", "app.post('/api/rat/cli-action'")


def _run(route: tuple[str, str] | str, state: Path, payload: dict) -> dict:
    if isinstance(route, str):  # a rat.desk route
        return desk_json(route, payload, state=state, env={"RAT_ORDER": "ollama"})
    env = dict(os.environ, RAT_STATE_DIR=str(state), PYTHONPATH=str(ROOT), PYTHONIOENCODING="utf-8",
               RAT_ORDER="ollama")
    out = subprocess.run([sys.executable, "-c", route_script(*route)], input=json.dumps(payload),
                         capture_output=True, text=True, env=env, cwd=str(ROOT), timeout=90)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout.strip().splitlines()[-1])


def _turn(i: int) -> SessionTurn:
    return SessionTurn(timestamp=f"2026-12-30T10:00:0{i}+00:00", agent="claude_code", prompt=f"ask {i}",
                       response=f"answer {i}", verdict="verified", tokens=1000 * (i + 1))


def _setup(tmp_path: Path, monkeypatch) -> tuple[Path, Path]:
    """A user project with chat c1 of 3 turns; the RAT checkout's own active chat has 1 turn and a skill."""
    state = tmp_path / "state"
    proj = tmp_path / "proj"
    proj.mkdir()
    monkeypatch.setenv("RAT_STATE_DIR", str(state))
    cfg = load_config()
    store = WorkspaceStore(cfg)
    st = store.load_state()
    st.recent_projects = [str(proj)]
    store.save_state(st)
    store.ensure_chat(proj, "c1", "ask 0")
    for i in range(3):
        store.append_turn(proj, _turn(i), chat_id="c1")
    store.ensure_chat(proj, "c2", "other")
    store.append_turn(proj, _turn(0), chat_id="c2")
    save_skill(skills_path_for(proj, cfg), Skill(skill_id="s1", title="run the proj tests", keywords=["pytest"], steps=[]))
    save_skill(skills_path_for(ROOT, cfg), Skill(skill_id="s2", title="server folder skill", keywords=[], steps=[]))
    return state, proj


def test_status_reads_the_open_chat(tmp_path: Path, monkeypatch):
    state, proj = _setup(tmp_path, monkeypatch)
    got = _run(STATUS, state, {"project": str(proj), "chatId": "c1"})
    assert got["chat_health"]["turn_count"] == 3, got["chat_health"]
    assert _run(STATUS, state, {"project": str(proj), "chatId": "c2"})["chat_health"]["turn_count"] == 1


def test_status_without_a_chat_shows_no_chat_health(tmp_path: Path, monkeypatch):
    state, _ = _setup(tmp_path, monkeypatch)
    assert _run(STATUS, state, {})["chat_health"] is None


def test_cli_state_lists_the_open_projects_skills(tmp_path: Path, monkeypatch):
    state, proj = _setup(tmp_path, monkeypatch)
    names = [s["name"] for s in _run(CLI_STATE, state, {"project": str(proj), "chatId": "c1"})["skills"]]
    assert names == ["run the proj tests"]
    assert _run(CLI_STATE, state, {})["skills"] == []


def test_doctor_and_skills_actions_read_the_open_chat(tmp_path: Path, monkeypatch):
    state, proj = _setup(tmp_path, monkeypatch)
    doc = _run(CLI_ACTION, state, {"action": "doctor", "project": str(proj), "chatId": "c1"})
    assert doc["ok"] is True and "c1" in doc["output"], doc
    sk = _run(CLI_ACTION, state, {"action": "skills", "project": str(proj), "chatId": "c1"})
    assert "run the proj tests" in sk["output"] and "server folder" not in sk["output"], sk
    none = _run(CLI_ACTION, state, {"action": "doctor"})
    assert "No chat open" in none["output"], none
