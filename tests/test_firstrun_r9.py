"""Round 9 first-run walk: what a new user hits with the `rat` command, its launcher and its docs."""
from __future__ import annotations

import os
import socket
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
POSIX = pytest.mark.skipif(sys.platform == "win32", reason="POSIX shell and pipes")


def _env(tmp_path: Path, **extra: str) -> dict[str, str]:
    empty = tmp_path / "emptybin"
    empty.mkdir(exist_ok=True)
    env = {k: v for k, v in os.environ.items() if not k.startswith(("RAT_", "WAKEUP_", "GEMINI_"))}
    env.update(HOME=str(tmp_path / "home"), RAT_STATE_DIR=str(tmp_path / "state"), PATH=str(empty),
               PYTHONPATH=str(ROOT), NO_COLOR="1")
    env.update(extra)
    return env


def _rat(tmp_path: Path, *args: str, stdin=subprocess.DEVNULL, timeout: float = 30, cwd: Path | None = None,
         **extra: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-m", "rat", *args], env=_env(tmp_path, **extra), stdin=stdin,
                          capture_output=True, text=True, timeout=timeout, cwd=str(cwd or tmp_path))


@POSIX
def test_run_with_a_task_does_not_wait_on_an_idle_inherited_stdin(tmp_path: Path):
    """An IDE, CI runner or parent process often hands rat a socket or pipe that nobody writes to or closes."""
    a, b = socket.socketpair()
    try:
        out = _rat(tmp_path, "run", "explain this repo", stdin=a.fileno(), timeout=20)
    finally:
        a.close()
        b.close()
    assert out.returncode == 2
    assert "no agent CLI" in out.stderr


@POSIX
def test_run_still_reads_a_piped_task(tmp_path: Path):
    out = subprocess.run([sys.executable, "-m", "rat", "run"], env=_env(tmp_path), input="fix the failing test\n",
                         capture_output=True, text=True, timeout=20, cwd=str(tmp_path))
    assert out.returncode == 2
    assert "give the task" not in out.stderr  # the piped text is the task
    assert "no agent CLI" in out.stderr
