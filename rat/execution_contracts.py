"""Versioned execution request, result and event contracts for RAT clients."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Literal

ExecutionOperation = Literal["chat_turn", "single", "race"]

@dataclass(frozen=True)
class ExecutionRequest:
    """Client-neutral request; queueing and presentation state remain in clients."""
    operation: ExecutionOperation
    prompt: str
    workdir: Path
    chat_id: str | None = None
    state: Any = None
    pinned_agent: str | None = None
    race_agents: tuple[str, ...] = ()
    model: str | None = None
    effort: str | None = None
    mode: str = "build"
    bypass_diet: bool = False
    bypass_budget: bool = False
    use_worktree: bool = False
    cancel_event: Any = None
    steer_queue: Any = None
    split: tuple[str, str] | None = None
    expand_attachments: bool = False

    def validate(self) -> None:
        if self.operation not in ("chat_turn", "single", "race"):
            raise ValueError(f"Unsupported execution operation: {self.operation}")
        if not self.prompt.strip():
            raise ValueError("Execution prompt is required.")
        if self.operation == "chat_turn" and (not self.chat_id or self.state is None):
            raise ValueError("chat_turn requires chat_id and state.")
        if self.operation == "race" and len(self.race_agents) < 2:
            raise ValueError("race requires at least two agents.")
        if self.operation != "race" and self.race_agents:
            raise ValueError("race_agents are only valid for race operations.")

@dataclass(frozen=True)
class ExecutionEvent:
    """Stable event envelope; data is event-specific and JSON-compatible."""
    type: str
    data: dict[str, Any] = field(default_factory=dict)
    schema: str = "rat.execution-event/1"

    def to_dict(self) -> dict[str, Any]:
        return {"schema": self.schema, "type": self.type, "data": self.data}

@dataclass(frozen=True)
class ExecutionResponse:
    """Stable application result envelope."""
    operation: str
    ok: bool
    payload: dict[str, Any] = field(default_factory=dict)
    error: str | None = None
    native_result: Any = field(default=None, repr=False, compare=False)
    schema: str = "rat.execution/1"

    def to_dict(self) -> dict[str, Any]:
        return {"schema": self.schema, "ok": self.ok, "operation": self.operation,
                "payload": self.payload, "error": self.error}

EventHandler = Callable[[ExecutionEvent], None]
