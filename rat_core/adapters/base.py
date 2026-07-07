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


@dataclass(frozen=True)
class Budget:
    max_steps: int = 10
    max_seconds: float = 300.0
    max_tokens: int = 16000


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
    wall_seconds: float = 0.0
    agent_name: str = ""
    agent_version: str = ""
    conversation_id: str | None = None
    response_text: str = ""


class AgentAdapter(ABC):
    """Abstract adapter for a scriptable headless coding agent."""

    name: str

    @abstractmethod
    def version(self) -> str:
        """Return installed CLI/model version string."""

    @abstractmethod
    def run(self, task: str, workdir: Path, budget: Budget) -> AgentResult:
        """Run `task` non-interactively inside `workdir` within `budget`."""
