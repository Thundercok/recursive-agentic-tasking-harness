"""Shared dataclasses passed between the shell and command handlers."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from rich.console import Console

from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.ui import ShellEventView


TURBO_MAX_STEPS = 6  # hands-off steps in a row before turbo hands the decision back


@dataclass
class CommandContext:
    engine: WakeupEngine
    sessions: SessionManager
    runtime: ExecutionManager
    view: ShellEventView
    console: Console
    cwd: Path
    chat_id: str
    confirm_exit: bool = False
    parked: bool = False
    turbo_streak: int = 0  # consecutive hands-off steps in turbo mode; capped so it cannot loop
    dismissed_rot_chats: set[str] = field(default_factory=set)
    dismissed_topic_chats: set[str] = field(default_factory=set)
    seen_session: tuple[Path, str] | None = None  # (project, chat) at the last prompt
    prev_session: tuple[Path, str] | None = None  # the one before it, for /- and Ctrl-^


@dataclass
class CommandResult:
    handled: bool = True
    exit_code: int | None = None
    inline_prompt: str | None = None   # send to the agent, after the assist pre-flight
    ready_prompt: str | None = None    # send to the agent as is (already shaped, e.g. by /pin)
    bypass_diet: bool = False          # bypass automatic token diet for this turn (/raw)
