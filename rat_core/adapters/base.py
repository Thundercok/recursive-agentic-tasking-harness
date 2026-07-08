"""Base interface for headless coding-agent adapters."""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
import os
from pathlib import Path
import signal
import subprocess
import threading
import time
from typing import Callable


def terminate_process_group(proc: subprocess.Popen) -> None:
    """Terminate `proc` and its entire child process group (POSIX safe)."""
    if proc.poll() is not None:
        return
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except Exception:
        try:
            proc.terminate()
        except Exception:
            return
    deadline = time.monotonic() + 0.25
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            return
        time.sleep(0.02)
    if proc.poll() is None:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass


def start_cancel_watcher(
    proc: subprocess.Popen,
    cancel_event: threading.Event | None,
) -> threading.Event:
    """Watch `cancel_event` and kill `proc`'s process group immediately when set."""
    stop_watch = threading.Event()
    if cancel_event is None:
        return stop_watch
    if cancel_event.is_set():
        terminate_process_group(proc)
        return stop_watch

    def _watch() -> None:
        while not stop_watch.wait(0.05):
            if cancel_event.is_set():
                terminate_process_group(proc)
                return

    threading.Thread(target=_watch, daemon=True).start()
    return stop_watch


def drain_stderr(proc: subprocess.Popen, keep: int | None = None) -> Callable[[], str]:
    """Read `proc.stderr` on a thread while stdout streams, so a CLI that writes a lot to stderr cannot fill the pipe
    and stall the turn. Returns a function that gives what was read; `keep` caps it to the last `keep` characters.
    Once the process has ended it waits briefly for the reader to finish; while it runs it returns what is read so far."""
    parts: list[str] = []
    size = 0
    if proc.stderr is None:
        return lambda: ""

    def _read() -> None:
        nonlocal size
        for chunk in iter(proc.stderr.readline, ""):
            parts.append(chunk)
            size += len(chunk)
            if keep is not None and size > 2 * keep:
                tail = "".join(parts)[-keep:]
                parts[:] = [tail]
                size = len(tail)

    reader = threading.Thread(target=_read, daemon=True)
    reader.start()

    def _get() -> str:
        if proc.poll() is not None:
            reader.join(timeout=2.0)
        text = "".join(parts)
        return text[-keep:] if keep is not None else text

    return _get


@dataclass(frozen=True)
class Budget:
    max_steps: int = 10
    max_seconds: float = 300.0
    max_tokens: int = 16000


def context_from_usage(usage: object) -> int | None:
    """Context size of one model call from its usage dict (Claude or agy key names); None if absent."""
    if not isinstance(usage, dict):
        return None

    def _n(k: str) -> int:
        v = usage.get(k)
        return v if isinstance(v, int) and v > 0 else 0

    total = (
        _n("input_tokens") + _n("cache_creation_input_tokens") + _n("cache_read_input_tokens")
        + _n("cache_read_tokens") + _n("output_tokens")
    )
    return total or None


@dataclass
class AgentResult:
    stdout: str
    stderr: str
    exit_code: int
    diff: str
    reported_claims: list[str] = field(default_factory=list)
    tokens: int | None = None
    uncached_tokens: int | None = None
    cache_read_tokens: int = 0
    # Size of the model's context on its last call (system, tools, chat, cached or not); None when the CLI does not say.
    context_tokens: int | None = None
    wall_seconds: float = 0.0
    agent_name: str = ""
    agent_version: str = ""
    conversation_id: str | None = None
    response_text: str = ""


class AgentAdapter(ABC):
    """Abstract adapter for a scriptable headless coding agent.

    Every lane takes the same run() hooks, so the engine makes one call for every lane instead of choosing keyword
    arguments by lane name. A hook a lane cannot honor (live text, tool lines) is accepted and ignored; cancel_event is
    the exception: setting it must end the lane's process.
    """

    name: str
    stateful: bool = False      # resumes one conversation across turns through conversation_id

    @abstractmethod
    def version(self) -> str:
        """Return installed CLI/model version string."""

    @abstractmethod
    def run(
        self,
        task: str,
        workdir: Path,
        budget: Budget,
        on_delta=None,
        base_ctx_tokens: int = 0,
        on_progress=None,
        on_tool=None,
        on_step=None,
        cancel_event: threading.Event | None = None,
    ) -> AgentResult:
        """Run `task` non-interactively inside `workdir` within `budget`."""
