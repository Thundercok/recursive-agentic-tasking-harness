"""Placeholder adapter for Codex CLI (not installed on this machine)."""
from __future__ import annotations

from pathlib import Path

from rat_core.adapters.base import AgentAdapter, AgentResult, Budget


class CodexAdapter(AgentAdapter):
    name = "codex"

    def version(self) -> str:
        raise NotImplementedError("codex CLI is not installed on this machine (`which codex` returned not found).")

    def run(self, task: str, workdir: Path, budget: Budget) -> AgentResult:
        raise NotImplementedError("codex CLI is not installed on this machine (`which codex` returned not found).")
