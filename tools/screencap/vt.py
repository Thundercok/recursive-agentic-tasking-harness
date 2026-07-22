"""Tiny VT100 screen: enough of the escape codes prompt_toolkit and RAT emit to show what a terminal would show.
Also a pty driver: run a command at a given size, answer cursor-position queries, send keys, snapshot the screen."""
from __future__ import annotations

import fcntl
import os
import pty
import re
import select
import struct
import termios
import time
import unicodedata

CSI = re.compile(r"\x1b\[([?>=]?)([0-9;]*)([ -/]*)([@-~])")
OSC = re.compile(r"\x1b\][^\x07\x1b]*(\x07|\x1b\\)")


def cw(ch: str) -> int:
    if unicodedata.combining(ch):
        return 0
    return 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1


class Screen:
    def __init__(self, cols: int, rows: int) -> None:
        self.cols, self.rows = cols, rows
        self.grid = [[" "] * cols for _ in range(rows)]
        self.r = self.c = 0
        self.title = ""
        self.pending_wrap = False
        self.replies: list[bytes] = []
        self._pending = ""  # an escape sequence cut off at the end of the last read

    def _scroll(self) -> None:
        self.grid.pop(0)
        self.grid.append([" "] * self.cols)

    def _lf(self) -> None:
        if self.r == self.rows - 1:
            self._scroll()
        else:
            self.r += 1

    def put(self, ch: str) -> None:
        w = cw(ch)
        if w == 0:
            return
        if self.pending_wrap or self.c + w > self.cols:
            self.c = 0
            self._lf()
            self.pending_wrap = False
        self.grid[self.r][self.c] = ch
        if w == 2 and self.c + 1 < self.cols:
            self.grid[self.r][self.c + 1] = ""
        self.c += w
        if self.c >= self.cols:
            self.c = self.cols - 1
            self.pending_wrap = True

    def feed(self, data: str) -> None:
        data, self._pending = self._pending + data, ""
        i = 0
        while i < len(data):
            ch = data[i]
            if ch == "\x1b":
                rest = data[i:]
                if rest.startswith("\x1b]") and not OSC.match(data, i) and len(rest) < 512:
                    self._pending = rest  # title not finished yet
                    return
                if (rest == "\x1b" or rest.startswith("\x1b[")) and not CSI.match(data, i) and len(rest) < 32:
                    self._pending = rest
                    return
                m = OSC.match(data, i)
                if m:
                    body = m.group(0)
                    if body.startswith("\x1b]0;") or body.startswith("\x1b]2;"):
                        self.title = body[4:].rstrip("\x07").rstrip("\x1b\\")
                    i = m.end()
                    continue
                m = CSI.match(data, i)
                if m:
                    self.csi(m.group(1), m.group(2), m.group(4))
                    i = m.end()
                    continue
                i += 2  # ESC x: ignore
                continue
            if ch == "\r":
                self.c, self.pending_wrap = 0, False
            elif ch == "\n":
                self.pending_wrap = False
                self._lf()
            elif ch == "\b":
                self.c, self.pending_wrap = max(0, self.c - 1), False
            elif ch == "\t":
                self.c = min(self.cols - 1, (self.c // 8 + 1) * 8)
            elif ch >= " ":
                self.put(ch)
            i += 1

    def csi(self, priv: str, args: str, final: str) -> None:
        if priv:
            return
        nums = [int(x) if x else 0 for x in args.split(";")] if args else []
        n = (nums[0] if nums else 0) or 1
        self.pending_wrap = False
        if final == "A":
            self.r = max(0, self.r - n)
        elif final == "B":
            self.r = min(self.rows - 1, self.r + n)
        elif final == "C":
            self.c = min(self.cols - 1, self.c + n)
        elif final == "D":
            self.c = max(0, self.c - n)
        elif final == "G":
            self.c = min(self.cols - 1, n - 1)
        elif final in "Hf":
            self.r = min(self.rows - 1, ((nums[0] if nums else 1) or 1) - 1)
            self.c = min(self.cols - 1, ((nums[1] if len(nums) > 1 else 1) or 1) - 1)
        elif final == "J":
            mode = nums[0] if nums else 0
            if mode == 0:
                self.grid[self.r][self.c:] = [" "] * (self.cols - self.c)
                for rr in range(self.r + 1, self.rows):
                    self.grid[rr] = [" "] * self.cols
            elif mode == 2:
                self.grid = [[" "] * self.cols for _ in range(self.rows)]
        elif final == "K":
            mode = nums[0] if nums else 0
            if mode == 0:
                self.grid[self.r][self.c:] = [" "] * (self.cols - self.c)
            elif mode == 2:
                self.grid[self.r] = [" "] * self.cols
        elif final == "n" and nums[:1] == [6]:
            self.replies.append(f"\x1b[{self.r + 1};{self.c + 1}R".encode())

    def text(self) -> str:
        lines = ["".join(row).rstrip() for row in self.grid]
        return "\n".join(lines)


class Term:
    def __init__(self, argv: list[str], cols: int, rows: int, env: dict, cwd: str) -> None:
        self.scr = Screen(cols, rows)
        pid, fd = pty.fork()
        if pid == 0:
            os.chdir(cwd)
            os.execvpe(argv[0], argv, env)
        self.pid, self.fd = pid, fd
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        self.raw = b""

    def pump(self, seconds: float) -> None:
        end = time.time() + seconds
        while time.time() < end:
            r, _, _ = select.select([self.fd], [], [], 0.05)
            if r:
                try:
                    data = os.read(self.fd, 65536)
                except OSError:
                    return
                if not data:
                    return
                self.raw += data
                self.scr.feed(data.decode("utf-8", errors="replace"))
                for rep in self.scr.replies:
                    os.write(self.fd, rep)
                self.scr.replies.clear()

    def send(self, s: str, wait: float = 1.0) -> None:
        os.write(self.fd, s.encode())
        self.pump(wait)

    def close(self) -> None:
        try:
            os.kill(self.pid, 9)
        except OSError:
            pass
