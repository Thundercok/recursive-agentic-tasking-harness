"""Local zero-quota adapter for Ollama (`ollama run <model>`)."""
from __future__ import annotations

import shutil
import subprocess
import time
from pathlib import Path

from rat_core.adapters.base import AgentAdapter, AgentResult, Budget
from rat_core.worktree import capture_diff


class OllamaAdapter(AgentAdapter):
    name = "ollama"

    def __init__(self, binary: str = "ollama", model: str = "qwen3:4b-instruct") -> None:
        self.binary = binary
        self.model = model

    def _resolve_bin(self) -> str:
        resolved = shutil.which(self.binary)
        if not resolved:
            raise FileNotFoundError(f"Ollama CLI `{self.binary}` not found on PATH.")
        return resolved

    def is_available(self) -> bool:
        return shutil.which(self.binary) is not None

    def version(self) -> str:
        exe = self._resolve_bin()
        proc = subprocess.run([exe, "--version"], capture_output=True, text=True, check=False)
        ver = (proc.stdout or proc.stderr).strip() or "unknown"
        return f"{ver} ({self.model})"

    def run(self, task: str, workdir: Path, budget: Budget, on_delta=None) -> AgentResult:
        exe = self._resolve_bin()
        cmd = [exe, "run", self.model, task]

        t0 = time.perf_counter()
        if on_delta is not None:
            chunks: list[str] = []
            proc = subprocess.Popen(
                cmd,
                cwd=str(workdir),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
            )
            try:
                assert proc.stdout is not None
                while True:
                    ch = proc.stdout.read(24)
                    if not ch:
                        break
                    chunks.append(ch)
                    on_delta(ch)
                proc.wait(timeout=budget.max_seconds)
            except KeyboardInterrupt:
                proc.kill()
                proc.wait()
                raise
            stdout_text = "".join(chunks)
            stderr_text = proc.stderr.read() if proc.stderr else ""
            exit_code = proc.returncode or 0
        else:
            proc_r = subprocess.run(
                cmd,
                cwd=str(workdir),
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=budget.max_seconds,
                check=False,
            )
            stdout_text, stderr_text, exit_code = proc_r.stdout, proc_r.stderr, proc_r.returncode

        wall = round(time.perf_counter() - t0, 3)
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
        )
