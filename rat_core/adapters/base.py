"""Base interface for headless coding-agent adapters."""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path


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
    wall_seconds: float = 0.0
    agent_name: str = ""
    agent_version: str = ""
    conversation_id: str | None = None


class AgentAdapter(ABC):
    """Abstract adapter for a scriptable headless coding agent."""

    name: str

    @abstractmethod
    def version(self) -> str:
        """Return installed CLI/model version string."""

    @abstractmethod
    def run(self, task: str, workdir: Path, budget: Budget) -> AgentResult:
        """Run `task` non-interactively inside `workdir` within `budget`."""
