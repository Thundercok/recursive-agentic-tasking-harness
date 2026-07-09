"""The debug terminal's PTY bridge must not leave the shell running once Node closes its stdin."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

BRIDGE = Path(__file__).resolve().parent.parent / "server" / "ptyBridge.py"

pytestmark = pytest.mark.skipif(sys.platform == "win32" or not shutil.which("bash"), reason="needs POSIX pty and bash")


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    # a zombie still answers kill(0); treat it as gone
    try:
        with open(f"/proc/{pid}/stat") as fh:
            return fh.read().split()[2] != "Z"
    except OSError:
        return True


def test_closing_stdin_ends_an_interactive_bash(tmp_path):
    env = {**os.environ, "HOME": str(tmp_path), "PS1": "$ "}
    proc = subprocess.Popen([sys.executable, str(BRIDGE), "80", "24", "bash", "--norc", "-i"], stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env)
    ready = json.loads(proc.stdout.readline())
    assert ready["t"] == "ready"
    shell_pid = ready["pid"]
    time.sleep(0.5)
    proc.stdin.close()  # what happens when the Node server goes away
    try:
        proc.wait(timeout=8)
    except subprocess.TimeoutExpired:
        proc.kill()
        os.kill(shell_pid, 9)
        pytest.fail("bridge kept running after its stdin closed")
    deadline = time.monotonic() + 3
    while _alive(shell_pid) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert not _alive(shell_pid), "the shell survived the bridge"
