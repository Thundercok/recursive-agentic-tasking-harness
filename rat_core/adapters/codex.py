"""Placeholder adapter for Codex CLI (not installed on this machine)."""
from __future__ import annotations

import threading
from pathlib import Path

from rat_core.adapters.base import AgentAdapter, AgentResult, Budget


class CodexAdapter(AgentAdapter):
    name = "codex"

    def version(self) -> str:
        raise NotImplementedError("codex CLI is not installed on this machine (`which codex` returned not found).")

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
        raise NotImplementedError("codex CLI is not installed on this machine (`which codex` returned not found).")
