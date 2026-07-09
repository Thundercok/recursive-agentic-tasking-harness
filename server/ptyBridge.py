#!/usr/bin/env python3
"""Stdlib-only PTY bridge for the development-only RAT Debug Terminal.

Protocol (JSON lines over stdin/stdout):
  Node -> Python (stdin):
    {"t": "in", "d": "<base64 bytes>"}
    {"t": "resize", "cols": 120, "rows": 36}
    {"t": "kill"}
  Python -> Node (stdout):
    {"t": "ready", "pid": 12345}
    {"t": "out", "d": "<base64 bytes>"}
    {"t": "exit", "code": 0}
"""
from __future__ import annotations

import base64
import errno
import fcntl
import json
import os
import pty
import select
import signal
import struct
import subprocess
import sys
import termios
import time


def _set_winsize(fd: int, rows: int, cols: int) -> None:
    rows = max(6, min(120, int(rows)))
    cols = max(20, min(320, int(cols)))
    winsize = struct.pack("HHHH", rows, cols, 0, 0)
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)
    except OSError:
        pass


def _emit(payload: dict) -> None:
    try:
        sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
        sys.stdout.flush()
    except BrokenPipeError:
        pass


def _write_all(fd: int, data: bytes) -> None:
    view = memoryview(data)
    written = 0
    total = len(view)
    while written < total:
        try:
            n = os.write(fd, view[written:])
            if n <= 0:
                break
            written += n
        except OSError as exc:
            if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                select.select([], [fd], [], 0.2)
                continue
            break


def main() -> int:
    if len(sys.argv) < 4:
        _emit({"t": "error", "message": "Usage: ptyBridge.py <cols> <rows> <cmd> [args...]"})
        return 2

    cols = int(sys.argv[1])
    rows = int(sys.argv[2])
    cmd = sys.argv[3:]

    master_fd, slave_fd = pty.openpty()
    _set_winsize(slave_fd, rows, cols)

    def _preexec() -> None:
        os.setsid()
        try:
            fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
        except OSError:
            pass

    try:
        proc = subprocess.Popen(
            cmd,
            stdin=slave_fd,
            stdout=slave_fd,
            stderr=slave_fd,
            close_fds=True,
            preexec_fn=_preexec,
        )
    except OSError as exc:
        os.close(master_fd)
        os.close(slave_fd)
        _emit({"t": "error", "message": f"Failed to launch PTY command: {exc}"})
        return 1

    os.close(slave_fd)
    _set_winsize(master_fd, rows, cols)
    _emit({"t": "ready", "pid": proc.pid})

    # Make stdin and master_fd non-blocking for multiplexed select
    stdin_fd = sys.stdin.fileno()
    for fd in (master_fd, stdin_fd):
        flags = fcntl.fcntl(fd, fcntl.F_GETFL)
        fcntl.fcntl(fd, fcntl.F_SETFL, flags | os.O_NONBLOCK)

    stdin_buf = b""
    stdin_open = True

    kill_deadline: list[float] = []  # set once a stop was asked for; SIGKILL after it passes

    def _terminate_child() -> None:
        """Hang up the shell like a closed terminal would. An interactive bash ignores SIGTERM, so SIGHUP goes first,
        and the main loop sends SIGKILL if the group is still there after a grace period."""
        if not kill_deadline:
            kill_deadline.append(time.monotonic() + 1.5)
        if proc.poll() is not None:
            return
        for sig in (signal.SIGHUP, signal.SIGTERM):
            try:
                os.killpg(proc.pid, sig)
            except OSError:
                try:
                    proc.send_signal(sig)
                except OSError:
                    pass

    def _on_sigterm(_signum, _frame) -> None:
        _terminate_child()

    signal.signal(signal.SIGTERM, _on_sigterm)
    signal.signal(signal.SIGINT, _on_sigterm)

    try:
        while True:
            read_fds = [master_fd]
            if stdin_open:
                read_fds.append(stdin_fd)

            try:
                readable, _, _ = select.select(read_fds, [], [], 0.1)
            except (InterruptedError, OSError):
                if proc.poll() is not None:
                    break
                continue

            if master_fd in readable:
                try:
                    chunk = os.read(master_fd, 8192)
                except OSError as exc:
                    if exc.errno in (errno.EIO, errno.EBADF):
                        chunk = b""
                    elif exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                        chunk = None
                    else:
                        raise
                if chunk == b"":
                    break
                if chunk:
                    _emit({"t": "out", "d": base64.b64encode(chunk).decode("ascii")})

            if stdin_open and stdin_fd in readable:
                try:
                    raw = os.read(stdin_fd, 8192)
                except OSError as exc:
                    if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                        raw = None
                    else:
                        raw = b""
                if raw == b"":
                    stdin_open = False
                    _terminate_child()
                elif raw:
                    stdin_buf += raw
                    while b"\n" in stdin_buf:
                        line, stdin_buf = stdin_buf.split(b"\n", 1)
                        line = line.strip()
                        if not line:
                            continue
                        try:
                            msg = json.loads(line.decode("utf-8"))
                        except Exception:
                            continue
                        msg_type = msg.get("t")
                        if msg_type == "in":
                            data_b64 = msg.get("d", "")
                            if isinstance(data_b64, str) and data_b64:
                                try:
                                    data = base64.b64decode(data_b64)
                                    _write_all(master_fd, data)
                                except Exception:
                                    pass
                        elif msg_type == "resize":
                            c = msg.get("cols", cols)
                            r = msg.get("rows", rows)
                            _set_winsize(master_fd, r, c)
                            try:
                                os.killpg(proc.pid, signal.SIGWINCH)
                            except OSError:
                                pass
                        elif msg_type == "kill":
                            _terminate_child()

            if kill_deadline and proc.poll() is None and time.monotonic() > kill_deadline[0]:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except OSError:
                    pass

            if proc.poll() is not None:
                # Drain any remaining buffered PTY output before exiting
                while True:
                    try:
                        tail = os.read(master_fd, 8192)
                        if not tail:
                            break
                        _emit({"t": "out", "d": base64.b64encode(tail).decode("ascii")})
                    except OSError:
                        break
                break
    finally:
        _terminate_child()
        try:
            os.close(master_fd)
        except OSError:
            pass

    try:
        code = proc.wait(timeout=1.5)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass
        code = -9

    _emit({"t": "exit", "code": int(code)})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
