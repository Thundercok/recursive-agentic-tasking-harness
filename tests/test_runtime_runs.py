"""Run bookkeeping in ExecutionManager: one live turn per chat, and auto-mode builds in one repo take turns."""
from __future__ import annotations

import subprocess
import threading
import time
from pathlib import Path
from types import SimpleNamespace

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionConfig, SessionManager, session_key


def _manager(tmp_path: Path) -> ExecutionManager:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng.choose_agent = lambda **k: SimpleNamespace(agent="ollama")
    return ExecutionManager(eng, SessionManager(eng.store))


def _wait(pred, timeout: float = 5.0) -> bool:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if pred():
            return True
        time.sleep(0.02)
    return pred()


def test_two_submits_on_one_chat_queue_instead_of_running_together(tmp_path):
    proj = tmp_path / "p"
    proj.mkdir()
    m = _manager(tmp_path)
    live, peak, lk = [0], [0], threading.Lock()

    def fake_execute(req, on_event=None):
        with lk:
            live[0] += 1
            peak[0] = max(peak[0], live[0])
        time.sleep(0.5)
        with lk:
            live[0] -= 1
        raise RuntimeError("done")

    m.application.execute = fake_execute
    results: list[str] = []
    gate = threading.Barrier(2)

    def go(p: str) -> None:
        gate.wait()
        results.append(m.submit(proj, "c1", p)[0])

    ts = [threading.Thread(target=go, args=(p,)) for p in ("a", "b")]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert sorted(results) == ["queued", "started"]
    assert _wait(lambda: m.working_count() == 0)
    assert peak[0] == 1


def test_old_worker_does_not_drop_the_run_that_replaced_it(tmp_path):
    proj = tmp_path / "p"
    proj.mkdir()
    m = _manager(tmp_path)
    calls: list[str] = []

    def fake_execute(req, on_event=None):
        calls.append(req.prompt)
        time.sleep(3 if len(calls) == 1 else 6)  # the first turn ignores cancel for a while
        raise RuntimeError("stop")

    m.application.execute = fake_execute
    m.submit(proj, "c1", "first")
    assert _wait(lambda: calls == ["first"])
    m.steer(proj, "c1", "second")  # gives up after 2s of waiting, starts the second turn
    skey = session_key(proj.resolve(), "c1")
    assert _wait(lambda: calls == ["first", "second"])
    time.sleep(1.5)  # the first worker has now exited
    assert m.is_running(skey), "second turn must still be tracked (cancellable, queues new prompts)"
    assert m.submit(proj, "c1", "third")[0] == "queued"


def test_auto_mode_builds_in_one_repo_take_turns(tmp_path):
    proj = tmp_path / "p"
    proj.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=proj, check=True)
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "i"],
                   cwd=proj, check=True)
    m = _manager(tmp_path)
    seen: list[tuple[str, str, bool]] = []

    def fake_execute(req, on_event=None):
        seen.append((req.chat_id, req.mode, req.use_worktree))
        time.sleep(0.6)
        raise RuntimeError("x")

    m.application.execute = fake_execute
    auto = SessionConfig(mode="auto")
    m.submit(proj, "A", "fix the crash in parser.py", config=auto)
    assert _wait(lambda: len(seen) == 1)
    assert m.submit(proj, "B", "add a --verbose flag to cli.py", config=auto)[0] == "queued"
    assert _wait(lambda: len(seen) == 2)
    assert seen[0] == ("A", "build", False)
    assert seen[1] == ("B", "build", False)
    _wait(lambda: m.working_count() == 0)
