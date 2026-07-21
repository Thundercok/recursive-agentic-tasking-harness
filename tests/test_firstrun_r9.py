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


@POSIX
@pytest.mark.parametrize("unbuffered", ["1", ""])
def test_output_into_a_closed_pipe_is_not_a_traceback(tmp_path: Path, unbuffered: str):
    """`rat status | head -3` closes the pipe early; rat must stop quietly."""
    env = _env(tmp_path, PYTHONUNBUFFERED=unbuffered)
    if not unbuffered:
        env.pop("PYTHONUNBUFFERED")
    proc = subprocess.Popen([sys.executable, "-m", "rat", "status"], env=env, cwd=str(tmp_path),
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    proc.stdout.close()
    err = proc.stderr.read()
    proc.wait(timeout=30)
    proc.stderr.close()
    assert "Traceback" not in err and "BrokenPipe" not in err, err


def test_ctrl_c_is_one_line_and_exit_130(tmp_path: Path, monkeypatch, capsys):
    from rat import cli

    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))

    def interrupted(*_a, **_k):
        raise KeyboardInterrupt

    monkeypatch.setattr(cli, "cmd_history", interrupted)
    assert cli.main(["history"]) == 130
    assert "interrupted" in capsys.readouterr().err


def test_rat_folder_run_as_a_script_works(tmp_path: Path):
    """`uv run rat status` (uv runs the folder as a script) and `python rat` used to die on 'No module named rat'."""
    env = _env(tmp_path)
    env.pop("PYTHONPATH")
    out = subprocess.run([sys.executable, str(ROOT / "rat"), "--version"], env=env, capture_output=True, text=True,
                         timeout=30, cwd=str(tmp_path), stdin=subprocess.DEVNULL)
    assert out.returncode == 0, out.stderr
    assert out.stdout.startswith("rat ")
