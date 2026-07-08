"""Shared dataclasses passed between the shell and command handlers."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from rich.console import Console

from rat_core.engine import WakeupEngine
from rat_core.runtime import ExecutionManager
from rat_core.session import SessionManager
from rat_core.ui import ShellEventView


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
    dismissed_rot_chats: set[str] = field(default_factory=set)


@dataclass
class CommandResult:
    handled: bool = True
    exit_code: int | None = None
    inline_prompt: str | None = None   # send to the agent, after the assist pre-flight
    ready_prompt: str | None = None    # send to the agent as is (already shaped, e.g. by /pin)
    bypass_diet: bool = False          # bypass automatic token diet for this turn (/raw)
