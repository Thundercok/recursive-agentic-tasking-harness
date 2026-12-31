"""The Web Desk's drawer (GET /api/rat/cli-state) and its slash commands (POST /api/rat/cli-action) read settings
that do exist.

They read `cfg.order`, `cfg.check_command`, `state.check_command` and `rat.jobs.list_jobs`, none of which exist, so the
ladder ignored RAT_ORDER, the check command always read "(none configured)" and the jobs list was always empty (and
each poll wrote a WARNING to rat.log). The routes' functions run as the server runs them.
"""
from __future__ import annotations

import ast
import json
import os
import time
from pathlib import Path

from rat import jobs as rat_jobs
from rat import log as rat_log
from rat.config import load_config
from rat.desk import serve
from rat.store import SessionTurn, WorkspaceStore
from tests.desk_call import desk_json

ROOT = Path(__file__).resolve().parents[1]
CLI_STATE = "chat_cli.get_rat_cli_state"
CLI_ACTION = "chat_cli.post_rat_cli_action"


def _project(tmp_path: Path, monkeypatch) -> tuple[Path, Path, WorkspaceStore]:
    state = tmp_path / "state"
    proj = tmp_path / "proj"
    proj.mkdir()
    monkeypatch.setenv("RAT_STATE_DIR", str(state))
    store = WorkspaceStore(load_config())
    st = store.load_state()
    st.recent_projects = [str(proj)]
    store.save_state(st)
    store.ensure_chat(proj, "c1", "ask")
    store.append_turn(proj, SessionTurn(timestamp="2026-12-30T10:00:00+00:00", agent="claude", prompt="ask",
                                        response="answer", verdict="verified"), chat_id="c1")
    return state, proj, store


def test_the_check_command_is_the_open_chats_projects(tmp_path: Path, monkeypatch):
    state, proj, store = _project(tmp_path, monkeypatch)
    store.set_check_cmd(proj, "pytest -q")
    open_chat = {"project": str(proj), "chatId": "c1"}
    got = desk_json(CLI_STATE, open_chat, state=state, env={"RAT_ORDER": "ollama"})
    assert got["checkCommand"] == "pytest -q", got["checkCommand"]
    said = desk_json(CLI_ACTION, {"action": "check", **open_chat}, state=state, env={"RAT_ORDER": "ollama"})
    assert said["summary"] == "Configured check command: pytest -q", said
    # No chat open, or a project without one: none.
    assert desk_json(CLI_STATE, {}, state=state, env={"RAT_ORDER": "ollama"})["checkCommand"] == ""
    store.set_check_cmd(proj, None)
    said = desk_json(CLI_ACTION, {"action": "check", **open_chat}, state=state, env={"RAT_ORDER": "ollama"})
    assert said["summary"] == "Configured check command: (none configured)", said


def test_the_ladder_follows_rat_order(tmp_path: Path, monkeypatch):
    state, proj, _ = _project(tmp_path, monkeypatch)
    got = desk_json(CLI_STATE, {}, state=state, env={"RAT_ORDER": "ollama,claude"})
    assert got["ladder"] == ["ollama", "claude"], got["ladder"]
    said = desk_json(CLI_ACTION, {"action": "ladder"}, state=state, env={"RAT_ORDER": "ollama,claude"})
    assert "Ladder: ollama -> claude" in said["output"].splitlines(), said["output"]


def _job(jobs_dir: Path, job_id: str, *, status: str, started: float, finished: float | None = None,
         exit_code: int | None = None, suffix: str = ".json", command: str = "make test") -> None:
    jobs_dir.mkdir(parents=True, exist_ok=True)
    rec = {"id": job_id, "command": command, "cwd": "/tmp", "project": "", "chat_id": "c1", "owner": 0,
           "log": str(jobs_dir / f"{job_id}.log"), "started": started, "status": status, "pid": 0,
           "boot": rat_jobs._boot_time(), "exit_code": exit_code}
    if status == "running":
        rec["pid"] = os.getpid()  # alive
    if finished is not None:
        rec["finished"] = finished
    (jobs_dir / f"{job_id}{suffix}").write_text(json.dumps(rec), encoding="utf-8")


def test_the_jobs_list_shows_running_and_recently_finished_jobs(tmp_path: Path, monkeypatch):
    state, _, _ = _project(tmp_path, monkeypatch)
    jd = state / "jobs"
    now = time.time()
    _job(jd, "run00001", status="running", started=now - 30, command="sleep 600")
    _job(jd, "done0001", status="done", started=now - 600, finished=now - 500, exit_code=1, command="pytest -q")
    _job(jd, "deliv001", status="done", started=now - 900, finished=now - 800, exit_code=0, suffix=".delivered",
         command="make build")
    _job(jd, "old00001", status="done", started=now - 9 * 86400, finished=now - 9 * 86400 + 5, exit_code=0,
         suffix=".delivered", command="ancient")
    got = desk_json(CLI_STATE, {}, state=state, env={"RAT_ORDER": "ollama"})["jobs"]
    assert [(j["id"], j["status"], j["title"]) for j in got] == [
        ("run00001", "running", "sleep 600"),
        ("done0001", "exit 1", "pytest -q"),
        ("deliv001", "exit 0", "make build"),
    ], got
    said = desk_json(CLI_ACTION, {"action": "jobs"}, state=state, env={"RAT_ORDER": "ollama"})
    lines = said["output"].splitlines()
    assert lines[0] == "[running] run00001 — sleep 600", lines
    assert "[exit 1] done0001 — pytest -q" in lines and "ancient" not in said["output"], lines


def test_no_jobs_says_so_and_writes_no_warning(tmp_path: Path, monkeypatch):
    state, _, _ = _project(tmp_path, monkeypatch)
    for _ in range(3):
        assert desk_json(CLI_STATE, {}, state=state, env={"RAT_ORDER": "ollama"})["jobs"] == []
    said = desk_json(CLI_ACTION, {"action": "jobs"}, state=state, env={"RAT_ORDER": "ollama"})
    assert said["output"] == "No background jobs running or finished in the last day."
    logf = state / "rat.log"
    assert "jobs not read" not in (logf.read_text(encoding="utf-8") if logf.is_file() else "")


def test_a_warn_once_warning_stays_once_across_worker_requests(monkeypatch):
    """The worker's fresh() cleared rat.log's warn-once keys before every request, so `once=` never held."""
    monkeypatch.setattr(rat_log, "_WARNED_ONCE", set())
    rat_log._WARNED_ONCE.add("desk-test-key")
    cwd, environ, argv = os.getcwd(), dict(os.environ), list(__import__("sys").argv)
    serve.fresh(cwd, environ, argv)
    assert "desk-test-key" in rat_log._WARNED_ONCE


def _attrs_of(cls) -> set[str]:
    import dataclasses
    names = set(dir(cls))
    if dataclasses.is_dataclass(cls):
        names |= {f.name for f in dataclasses.fields(cls)}
    return names


def test_the_desk_reads_no_setting_that_does_not_exist():
    """Every getattr(cfg|state, "<name>") in rat/desk names a real field: a missing one reads its default forever."""
    from rat.config import WakeupConfig
    from rat.store import WakeupState
    known = {"cfg": _attrs_of(WakeupConfig), "state": _attrs_of(WakeupState)}
    bad = []
    for f in sorted((ROOT / "rat" / "desk").glob("*.py")):
        for node in ast.walk(ast.parse(f.read_text(encoding="utf-8"))):
            if (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "getattr"
                    and len(node.args) >= 2 and isinstance(node.args[0], ast.Name) and node.args[0].id in known
                    and isinstance(node.args[1], ast.Constant) and isinstance(node.args[1].value, str)
                    and node.args[1].value not in known[node.args[0].id]):
                bad.append(f"{f.name}:{node.lineno} {node.args[0].id}.{node.args[1].value}")
    assert not bad, bad
