"""Headless adapter for Gemini CLI (`gemini -p`)."""
from __future__ import annotations

import shutil
import subprocess
import time
from pathlib import Path

from rat_core.adapters.base import AgentAdapter, AgentResult, Budget
from rat_core.worktree import capture_diff


class GeminiAdapter(AgentAdapter):
    name = "gemini"

    def __init__(
        self,
        binary: str = "gemini",
        model: str | None = None,
        approval_mode: str = "auto_edit",
    ) -> None:
        self.binary = binary
        self.model = model
        self.approval_mode = approval_mode

    def _resolve_bin(self) -> str:
        resolved = shutil.which(self.binary)
        if not resolved:
            raise FileNotFoundError(f"Gemini CLI `{self.binary}` not found on PATH.")
        return resolved

    def is_available(self) -> bool:
        return shutil.which(self.binary) is not None

    def version(self) -> str:
        exe = self._resolve_bin()
        proc = subprocess.run([exe, "--version"], capture_output=True, text=True, check=False)
        return (proc.stdout or proc.stderr).strip() or "unknown"

    def run(self, task: str, workdir: Path, budget: Budget) -> AgentResult:
        exe = self._resolve_bin()
        cmd = [exe, "--approval-mode", self.approval_mode]
        if self.model:
            cmd.extend(["--model", self.model])
        cmd.extend(["-p", task])

        t0 = time.perf_counter()
        proc = subprocess.run(
            cmd,
            cwd=str(workdir),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=budget.max_seconds,
            check=False,
        )
        wall = round(time.perf_counter() - t0, 3)

        reported_claims = [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()]
        return AgentResult(
            stdout=proc.stdout,
            stderr=proc.stderr,
            exit_code=proc.returncode,
            diff=capture_diff(workdir),
            reported_claims=reported_claims,
            tokens=None,
            wall_seconds=wall,
            agent_name=self.name,
            agent_version=self.version(),
        )
