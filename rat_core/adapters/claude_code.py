"""Headless adapter for Claude Code CLI (`claude -p --output-format json`).

Verified on this machine against `claude --help` (Claude Code 2.1.331):
  - `-p, --print`: non-interactive print-and-exit mode
  - `--output-format json`: single JSON result payload
  - `--no-session-persistence`: do not persist ephemeral harness sessions to disk
"""
from __future__ import annotations

import json
import shutil
import subprocess
import time
from pathlib import Path

from rat_core.adapters.base import AgentAdapter, AgentResult, Budget
from rat_core.worktree import capture_diff


class ClaudeCodeAdapter(AgentAdapter):
    name = "claude_code"

    def __init__(self, binary: str = "claude", model: str | None = None) -> None:
        self.binary = binary
        self.model = model

    def _resolve_bin(self) -> str:
        resolved = shutil.which(self.binary)
        if not resolved:
            raise FileNotFoundError(f"Claude Code CLI `{self.binary}` not found on PATH.")
        return resolved

    def version(self) -> str:
        exe = self._resolve_bin()
        proc = subprocess.run([exe, "--version"], capture_output=True, text=True, check=False)
        return (proc.stdout or proc.stderr).strip() or "unknown"

    def run(self, task: str, workdir: Path, budget: Budget) -> AgentResult:
        exe = self._resolve_bin()
        cmd = [exe, "-p", "--output-format", "json", "--no-session-persistence"]
        if self.model:
            cmd.extend(["--model", self.model])
        cmd.append(task)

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

        tokens: int | None = None
        reported_claims: list[str] = []
        try:
            payload = json.loads(proc.stdout)
            if isinstance(payload, dict):
                rl = payload.get("rate_limits")
                if isinstance(rl, dict):
                    h5_raw = (rl.get("five_hour") or {}).get("used_percentage")
                    d7_raw = (rl.get("seven_day") or {}).get("used_percentage")
                    if h5_raw is not None or d7_raw is not None:
                        try:
                            cache_p = Path.home() / ".local" / "state" / "rat" / "claude_limits.json"
                            cache_p.parent.mkdir(parents=True, exist_ok=True)
                            cache_p.write_text(json.dumps({
                                "five_hour_used": h5_raw,
                                "seven_day_used": d7_raw,
                                "updated_at": int(time.time()),
                            }))
                        except Exception:
                            pass
                usage = payload.get("usage")
                if isinstance(usage, dict):
                    total = sum(
                        int(usage.get(k, 0))
                        for k in ("input_tokens", "output_tokens")
                        if isinstance(usage.get(k), int)
                    )
                    if total > 0:
                        tokens = total
                result_text = payload.get("result")
                if isinstance(result_text, str) and result_text.strip():
                    reported_claims = [ln.strip() for ln in result_text.splitlines() if ln.strip()]
        except json.JSONDecodeError:
            pass

        return AgentResult(
            stdout=proc.stdout,
            stderr=proc.stderr,
            exit_code=proc.returncode,
            diff=capture_diff(workdir),
            reported_claims=reported_claims,
            tokens=tokens,
            wall_seconds=wall,
            agent_name=self.name,
            agent_version=self.version(),
        )
