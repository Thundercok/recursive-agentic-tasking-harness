"""Stop (or a page reload) during a Web Desk turn: the server sends SIGTERM to the turn's process group
(server/childGroups.ts killGroup). The turn ends "cancelled" and is stored with the files it changed before the stop,
so the Desk's /undo can revert them, as after ^C in the terminal."""
from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from rat.config import WakeupConfig
from rat.store import WorkspaceStore
from rat.undo_turn import undo_last

ROOT = Path(__file__).resolve().parents[1]

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="process groups and SIGTERM are POSIX")


def _git(*args: str, cwd: Path) -> str:
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout


def test_a_stopped_desk_turn_is_stored_and_can_be_undone(tmp_path):
    proj = tmp_path / "proj"
    proj.mkdir()
    _git("init", "-q", cwd=proj)
    (proj / "a.txt").write_text("one\n")
    _git("add", ".", cwd=proj)
    _git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init", cwd=proj)
    started = tmp_path / "started"
    fake = tmp_path / "bin"
    fake.mkdir()
    (fake / "claude").write_text(f"""#!/bin/bash
if [ "$1" = "--version" ]; then echo "2.0.0 (Claude Code)"; exit 0; fi
echo '{{"type":"system","subtype":"init","session_id":"fake-sess","model":"claude-sonnet"}}'
echo "edited by agent" >> a.txt
echo '{{"type":"assistant","message":{{"content":[{{"type":"tool_use","name":"Edit","input":{{"file_path":"a.txt"}}}}]}}}}'
touch {started}
sleep 30
""")
    (fake / "claude").chmod(0o755)
    state = tmp_path / "state"
    store = WorkspaceStore(WakeupConfig(state_dir=state))
    store.record_project_visit(proj, store.load_state())
    env = {**os.environ, "PATH": f"{fake}{os.pathsep}{os.environ['PATH']}", "RAT_STATE_DIR": str(state),
           "PYTHONPATH": str(ROOT)}
    p = subprocess.Popen([sys.executable, "-c", "from rat.desk_turn import main; main()"], stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env, cwd=proj,
                         start_new_session=True)
    try:
        assert p.stdin is not None
        p.stdin.write(json.dumps({"project": str(proj), "chatId": "c-stop1", "prompt": "add a line to a.txt",
                                  "agent": "claude", "mode": "build"}))
        p.stdin.close()
        deadline = time.monotonic() + 30
        while not started.exists() and time.monotonic() < deadline:
            time.sleep(0.05)
        assert started.exists(), p.stderr.read() if p.poll() is not None else "fake claude never started"
        time.sleep(0.3)
        os.killpg(p.pid, signal.SIGTERM)  # what killGroup does; it sends SIGKILL 2 s later
        code = p.wait(timeout=2)
    finally:
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    out = p.stdout.read() if p.stdout else ""
    assert code == 0, out[-500:]
    final = json.loads(out.strip().splitlines()[-1])
    assert final["ok"] is True
    assert final["outcome"]["end"] == "cancelled"
    assert _git("status", "--short", cwd=proj).strip() == "M a.txt"
    turns = store.load_turns(proj, chat_id="c-stop1", limit=5)
    assert [t.prompt for t in turns] == ["add a line to a.txt"]  # the prompt is kept in the chat
    undone = undo_last(store, str(proj), "c-stop1")
    assert undone["ok"] is True and undone["files"] == ["a.txt"], undone
    assert _git("status", "--short", cwd=proj).strip() == ""


def test_a_turn_stopped_while_it_waits_for_its_folder_never_runs(tmp_path, monkeypatch):
    import threading
    from types import SimpleNamespace

    from rat import desk_turn as dt

    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    folder = (tmp_path / "app").resolve()
    folder.mkdir()
    store.record_project_visit(folder, store.load_state())
    ran: list = []

    class App:
        def __init__(self, engine) -> None:
            pass

        def execute(self, request, on_event):
            ran.append(request)
            return SimpleNamespace(native_result=None, payload={})

    monkeypatch.setattr(dt, "RatApplication", App)
    cancel = threading.Event()
    cancel.set()
    out = dt.run_turn(store, None, {"project": "app", "chatId": "c-1", "prompt": "go"}, lambda *_: None, cancel)
    assert ran == [] and out["cancelled"] is True


def test_the_desk_turn_hands_its_cancel_to_the_turn(tmp_path, monkeypatch):
    import threading
    from types import SimpleNamespace

    from rat import desk_turn as dt

    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    folder = (tmp_path / "app").resolve()
    folder.mkdir()
    store.record_project_visit(folder, store.load_state())
    ran: list = []

    class App:
        def __init__(self, engine) -> None:
            pass

        def execute(self, request, on_event):
            ran.append(request)
            return SimpleNamespace(native_result=None, payload={})

    monkeypatch.setattr(dt, "RatApplication", App)
    cancel = threading.Event()
    dt.run_turn(store, None, {"project": "app", "chatId": "c-1", "prompt": "go"}, lambda *_: None, cancel)
    assert ran[0].cancel_event is cancel
