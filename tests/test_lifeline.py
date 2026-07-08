"""lifeline: a child started through it ends when agent_p_core ends, even on kill -9 or a closed terminal (SIGHUP)."""
from __future__ import annotations

import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from agent_p_core import lifeline

REPO = Path(__file__).resolve().parent.parent

# A stand-in for agent_p_core: starts `argv` through lifeline the way warm_pool starts agy, then idles.
PARENT = """
import sys, time
from agent_p_core import lifeline
p = lifeline.popen(sys.argv[1:], start_new_session=True)
print("child", p.pid, flush=True)
time.sleep(60)
"""

pytestmark = pytest.mark.skipif(os.name != "posix", reason="lifeline is POSIX only")


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _gone_within(pid: int, seconds: float) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if not _alive(pid):
            return True
        time.sleep(0.05)
    return not _alive(pid)


def _start_parent(*argv: str) -> subprocess.Popen:
    env = {**os.environ, "PYTHONPATH": str(REPO)}
    return subprocess.Popen([sys.executable, "-c", PARENT, *argv], stdout=subprocess.PIPE, text=True, env=env)


def _read_pids(parent: subprocess.Popen, want: set[str]) -> dict[str, int]:
    pids: dict[str, int] = {}
    assert parent.stdout is not None
    while want - pids.keys():
        tag, pid = parent.stdout.readline().split()
        pids[tag] = int(pid)
    return pids


def _cleanup(*pids: int) -> None:
    for pid in pids:
        if _alive(pid):
            try:
                os.killpg(pid, signal.SIGKILL)
            except OSError:
                os.kill(pid, signal.SIGKILL)


@pytest.mark.parametrize("sig", [signal.SIGKILL, signal.SIGHUP])
def test_child_ends_when_parent_dies(sig: signal.Signals) -> None:
    parent = _start_parent("sleep", "60")
    child = _read_pids(parent, {"child"})["child"]
    try:
        assert _alive(child)
        os.kill(parent.pid, sig)
        parent.wait(timeout=5)
        assert _gone_within(child, 5.0), f"child {child} outlived its parent ({sig.name})"
    finally:
        _cleanup(child)


def test_grandchildren_end_too() -> None:
    # claude and agy start helpers of their own; the whole group must go, not just the direct child.
    parent = _start_parent("sh", "-c", 'sleep 60 & echo grand $! ; wait')
    pids = _read_pids(parent, {"child", "grand"})
    try:
        os.kill(parent.pid, signal.SIGKILL)
        parent.wait(timeout=5)
        assert _gone_within(pids["grand"], 5.0), "grandchild outlived its parent"
    finally:
        _cleanup(pids["child"], pids["grand"])


def test_start_token_is_stable_for_one_process_and_empty_once_it_is_gone() -> None:
    proc = subprocess.Popen(["sleep", "60"])
    try:
        first = lifeline.start_token(proc.pid)
        assert first, "a running process must have a token"
        for _ in range(5):          # its state changes (running, sleeping); its token must not
            time.sleep(0.05)
            assert lifeline.start_token(proc.pid) == first
    finally:
        proc.kill()
        proc.wait()
    assert lifeline.start_token(proc.pid) == ""


def test_release_of_a_still_running_child_keeps_it_watched(tmp_path: Path) -> None:
    # A `finally: release(proc)` reached by an unexpected error while the CLI still runs must not unguard it.
    script = tmp_path / "release.py"
    script.write_text(
        "import sys, time\n"
        "from agent_p_core import lifeline\n"
        "p = lifeline.popen(['sleep', '60'], start_new_session=True)\n"
        "lifeline.release(p)\n"
        "print('child', p.pid, flush=True)\n"
        "time.sleep(60)\n",
        encoding="utf-8",
    )
    env = {**os.environ, "PYTHONPATH": str(REPO)}
    parent = subprocess.Popen([sys.executable, str(script)], stdout=subprocess.PIPE, text=True, env=env)
    child = _read_pids(parent, {"child"})["child"]
    try:
        os.kill(parent.pid, signal.SIGKILL)
        parent.wait(timeout=5)
        assert _gone_within(child, 5.0), "release() unguarded a child that was still running"
    finally:
        _cleanup(child)
