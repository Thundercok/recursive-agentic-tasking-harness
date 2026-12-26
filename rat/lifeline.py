"""A process rat starts ends when rat ends, however rat ends.

The graceful path is the caller's own (terminate_process_group on cancel, warm_pool.close_all at exit). This module is
the guarantee behind it for the cases where none of that runs: kill -9, a crash, the terminal window closed (SIGHUP;
the agent CLIs run in their own session, so the hangup never reaches them).

macOS has no PR_SET_PDEATHSIG, so each child gets a small watcher process holding a pipe to us. When we die the pipe
closes, the watcher reads EOF and ends the child's process group, after checking with ``start_token`` that the PID
still belongs to the same process. ``release`` stands the watcher down once the child has ended; a watcher also
leaves by itself when its child ends unreleased.

The watcher is this file run as a script (``python -I lifeline.py PID TOKEN``): stdlib imports only, here at the top.
Pattern from Strata's serve/lifeline.py (MIT).
"""
from __future__ import annotations

import os
import select
import signal
import subprocess
import sys
import threading
import time

_watchers: dict[int, subprocess.Popen] = {}
_owners: dict[int, str] = {}  # agent pid -> the chat (session key) whose worker thread started it
_owning = threading.local()
_lock = threading.Lock()

TERM_GRACE_S = 4.0


def start_token(pid: int) -> str:
    """The same string for the whole life of one process, a different one for a later process given the same PID,
    and "" once `pid` names no running process."""
    # Start time alone: anything else ps reports (state R/S, CPU) changes while the process runs, and a token that
    # drifts makes the watcher spare the child it was meant to end. lstart has one-second resolution; a PID reused
    # within the same second is accepted as a risk, as Strata does.
    try:
        out = subprocess.run(["ps", "-o", "lstart=", "-p", str(pid)], capture_output=True, text=True, timeout=5,
                             stdin=subprocess.DEVNULL).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""
    return "p:" + out if out else ""


def popen(args, **kw) -> subprocess.Popen:
    """``subprocess.Popen(args, **kw)`` for a process that must not outlive us. Pass start_new_session=True so the
    watcher can end the child's whole group (the agent CLIs start helpers of their own).

    Inside ``envfile.use_project`` the child also gets that project's .env, and inside ``envfile.use_space`` what makes
    it use that worktree's code, unless ``env`` is passed."""
    if "env" not in kw:
        from rat.envfile import current_env  # here, not at the top: this file also runs as the bare watcher
        from rat.jobs import env_vars as job_env_vars

        project_env = current_env()
        job_env = job_env_vars()
        if project_env is not None or job_env:
            merged = project_env if project_env is not None else dict(os.environ)
            if job_env:
                merged = {**merged, **job_env}
            kw["env"] = merged
    child = subprocess.Popen(args, **kw)
    owner = getattr(_owning, "key", None)
    if owner:
        with _lock:
            _owners[child.pid] = owner
    token = start_token(child.pid)
    if not token:
        return child                    # already gone, or unreadable: nothing to watch
    try:
        watcher = subprocess.Popen(
            [sys.executable, "-I", os.path.abspath(__file__), str(child.pid), token],
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            close_fds=True, start_new_session=True,
        )
    except OSError:
        return child                    # a watcher is a safety net, never a reason to fail a start
    with _lock:
        _watchers[child.pid] = watcher
    return child


def run_owned(key: str, fn):
    """Wrap a thread target so every agent process it starts is recorded under `key` (a chat's session key)."""
    def _run(*args, **kw):
        _owning.key = key
        try:
            return fn(*args, **kw)
        finally:
            _owning.key = None
    return _run


def owners() -> dict[int, str]:
    with _lock:
        return dict(_owners)


def forget_owners(pids) -> None:
    with _lock:
        for pid in pids:
            _owners.pop(pid, None)


def release(child: subprocess.Popen | None) -> None:
    """The child has ended: stop watching it. Harmless when nothing is watching. A child that is still running stays
    watched, so a ``finally: release(proc)`` reached by an unexpected error never leaves a live CLI unguarded."""
    if child is None or child.poll() is None:
        return
    with _lock:
        watcher = _watchers.pop(child.pid, None)
    if watcher is None:
        return
    try:
        watcher.stdin.write(b"x")
        watcher.stdin.close()
    except (OSError, ValueError):
        pass
    try:
        watcher.wait(timeout=2)
    except subprocess.TimeoutExpired:
        watcher.kill()


def finish(proc: subprocess.Popen, timeout: float, cancel_event: threading.Event | None = None) -> tuple[str, bool]:
    """Wait for `proc` and read its output: (output, timed out). At the time limit, or once `cancel_event` is set, its
    process group is killed. Start it with start_new_session=True."""
    deadline = time.monotonic() + timeout
    timed_out = False
    try:
        while True:
            left = deadline - time.monotonic()
            try:
                out, _ = proc.communicate(timeout=max(0.0, left if cancel_event is None else min(left, 0.1)))
                break
            except subprocess.TimeoutExpired:
                timed_out = time.monotonic() >= deadline
                if not timed_out and not (cancel_event is not None and cancel_event.is_set()):
                    continue
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except (OSError, ProcessLookupError):
                    proc.kill()
                out, _ = proc.communicate()
                break
    finally:
        release(proc)
    return out or "", timed_out


def _signal_group(pid: int, sig: int) -> None:
    try:
        os.killpg(pid, sig)             # pid leads its own group when started with start_new_session=True
    except ProcessLookupError:
        try:
            os.kill(pid, sig)           # not a group leader: end the process alone
        except OSError:
            pass
    except OSError:
        pass


def _end(pid: int, token: str) -> None:
    if start_token(pid) != token:
        return                          # gone, or the PID now belongs to someone else
    _signal_group(pid, signal.SIGTERM)
    deadline = time.monotonic() + TERM_GRACE_S
    while time.monotonic() < deadline:
        if start_token(pid) != token:
            return
        time.sleep(0.1)
    if start_token(pid) == token:
        _signal_group(pid, signal.SIGKILL)


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _watch(pid: int, token: str) -> None:
    for s in (signal.SIGINT, signal.SIGHUP, signal.SIGTERM):
        signal.signal(s, signal.SIG_IGN)            # it ends with its pipe, not with the terminal
    data = b""
    while True:
        ready, _, _ = select.select([0], [], [], 2.0)
        if not ready:
            if not _alive(pid):
                return                  # the child ended on its own and nobody released it
            continue
        chunk = os.read(0, 16)
        if not chunk:
            break                       # EOF: the parent is gone
        data += chunk
        if b"x" in data:
            return                      # released
    _end(pid, token)


if __name__ == "__main__":
    _watch(int(sys.argv[1]), sys.argv[2])
