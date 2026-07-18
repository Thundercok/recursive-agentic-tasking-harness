"""Headless adapter for Gemini CLI (`gemini -p`)."""
from __future__ import annotations

import shutil
import subprocess
import threading
import time
from pathlib import Path

from rat import lifeline
from rat.adapters.base import (
    check_prompt_fits,
    cli_version,
    AgentAdapter,
    AgentResult,
    Budget,
    start_cancel_watcher,
    terminate_process_group,
    wall_time_stop,
)
from rat.worktree import capture_diff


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
        return cli_version(exe)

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
        exe = self._resolve_bin()
        cmd = [exe, "--approval-mode", self.approval_mode]
        if self.model:
            cmd.extend(["--model", self.model])
        check_prompt_fits(task, "gemini")
        cmd.extend(["-p", task])

        t0 = time.perf_counter()
        proc = lifeline.popen(
            cmd,
            cwd=str(workdir),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
        )
        stop_watch = start_cancel_watcher(proc, cancel_event)
        try:
            stdout_text, stderr_text = proc.communicate(timeout=budget.max_seconds)
        except subprocess.TimeoutExpired:
            terminate_process_group(proc)
            stdout_text, stderr_text = proc.communicate()
        except KeyboardInterrupt:
            terminate_process_group(proc)
            proc.wait()
            raise
        finally:
            stop_watch.set()
            lifeline.release(proc)
        wall = round(time.perf_counter() - t0, 3)
        cancelled = bool(cancel_event and cancel_event.is_set())
        exit_code = 130 if cancelled else (proc.returncode or 0)
        stopped_reason, stopped_detail = wall_time_stop(t0, budget, exit_code, cancelled)

        reported_claims = [ln.strip() for ln in stdout_text.splitlines() if ln.strip()]
        return AgentResult(
            stdout=stdout_text,
            stderr=stderr_text,
            exit_code=exit_code,
            diff=capture_diff(workdir),
            reported_claims=reported_claims,
            tokens=None,
            wall_seconds=wall,
            agent_name=self.name,
            agent_version=self.version(),
            stopped_reason=stopped_reason,
            stopped_detail=stopped_detail,
        )
