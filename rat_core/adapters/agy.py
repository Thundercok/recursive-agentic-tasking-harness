"""Headless adapter for Antigravity CLI (`agy -p --output-format json`)."""
from __future__ import annotations

import json
import shutil
import subprocess
import time
from pathlib import Path

from rat_core.adapters.base import AgentAdapter, AgentResult, Budget
from rat_core.worktree import capture_diff


class AgyAdapter(AgentAdapter):
    name = "agy"

    def __init__(
        self,
        binary: str = "agy",
        model: str | None = None,
        effort: str | None = None,
        mode: str = "auto",
        name_override: str | None = None,
        conversation_id: str | None = None,
    ) -> None:
        self.binary = binary
        self.model = model
        self.effort = effort
        self.mode = mode
        self.conversation_id = conversation_id
        if name_override:
            self.name = name_override

    def _resolve_bin(self) -> str:
        resolved = shutil.which(self.binary)
        if not resolved:
            raise FileNotFoundError(f"Antigravity CLI `{self.binary}` not found on PATH.")
        return resolved

    def is_available(self) -> bool:
        return shutil.which(self.binary) is not None

    def version(self) -> str:
        exe = self._resolve_bin()
        proc = subprocess.run([exe, "--version"], capture_output=True, text=True, check=False)
        return (proc.stdout or proc.stderr).strip() or "unknown"

    def run(self, task: str, workdir: Path, budget: Budget, on_delta=None) -> AgentResult:
        exe = self._resolve_bin()
        fmt = "stream-json" if on_delta is not None else "json"
        cmd = [exe, "--output-format", fmt, "--mode", self.mode]
        if self.conversation_id:
            cmd.extend(["--conversation", self.conversation_id])
        else:
            cmd.extend(["--new-project", "--add-dir", str(workdir.resolve())])
        if self.model:
            cmd.extend(["--model", self.model])
        if self.effort:
            cmd.extend(["--effort", self.effort])
        cmd.extend(["-p", task])

        t0 = time.perf_counter()
        tokens: int | None = None
        reported_claims: list[str] = []
        conv_id: str | None = self.conversation_id

        if on_delta is not None:
            raw_lines: list[str] = []
            streamed_parts: list[str] = []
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
                for ln in proc.stdout:
                    raw_lines.append(ln)
                    s = ln.strip()
                    if not s:
                        continue
                    try:
                        ev = json.loads(s)
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(ev, dict):
                        continue
                    et = ev.get("event")
                    if et == "init" and isinstance(ev.get("conversation_id"), str):
                        conv_id = ev["conversation_id"]
                    elif et == "step_update":
                        su = ev.get("step_update") or {}
                        if isinstance(su, dict):
                            if su.get("step_type") == "agent_response" and isinstance(su.get("text_delta"), str):
                                delta = su["text_delta"]
                                streamed_parts.append(delta)
                                on_delta(delta)
                            elif su.get("step_type") == "tool" and su.get("state") == "ACTIVE":
                                tname = su.get("tool_name")
                                if tname:
                                    on_delta(f"\033[2m· {tname}\033[0m\n")
                    elif et == "result":
                        res_obj = ev.get("result") or {}
                        if isinstance(res_obj, dict):
                            if isinstance(res_obj.get("conversation_id"), str) and res_obj["conversation_id"]:
                                conv_id = res_obj["conversation_id"]
                            usage = res_obj.get("usage")
                            if isinstance(usage, dict):
                                tot = usage.get("total_tokens")
                                if isinstance(tot, int) and tot > 0:
                                    tokens = tot
                            resp = res_obj.get("response")
                            if isinstance(resp, str) and resp.strip():
                                reported_claims = [x.strip() for x in resp.splitlines() if x.strip()]
                proc.wait(timeout=budget.max_seconds)
            except KeyboardInterrupt:
                proc.kill()
                proc.wait()
                raise
            stderr_text = proc.stderr.read() if proc.stderr else ""
            stdout_text = "".join(raw_lines)
            exit_code = proc.returncode or 0
            if not reported_claims and streamed_parts:
                full = "".join(streamed_parts).strip()
                if full:
                    reported_claims = [x.strip() for x in full.splitlines() if x.strip()]
            wall = round(time.perf_counter() - t0, 3)
            return AgentResult(
                stdout=stdout_text,
                stderr=stderr_text,
                exit_code=exit_code,
                diff=capture_diff(workdir),
                reported_claims=reported_claims,
                tokens=tokens,
                wall_seconds=wall,
                agent_name=self.name,
                agent_version=self.version(),
                conversation_id=conv_id,
            )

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

        try:
            payload = json.loads(proc.stdout)
            if isinstance(payload, dict):
                if isinstance(payload.get("conversation_id"), str) and payload["conversation_id"]:
                    conv_id = payload["conversation_id"]
                usage = payload.get("usage")
                if isinstance(usage, dict):
                    total = usage.get("total_tokens")
                    if isinstance(total, int) and total > 0:
                        tokens = total
                    else:
                        s = sum(
                            int(usage.get(k, 0))
                            for k in ("input_tokens", "output_tokens")
                            if isinstance(usage.get(k), int)
                        )
                        if s > 0:
                            tokens = s
                for key in ("result", "response", "text", "output"):
                    val = payload.get(key)
                    if isinstance(val, str) and val.strip():
                        reported_claims = [ln.strip() for ln in val.splitlines() if ln.strip()]
                        break
        except json.JSONDecodeError:
            if proc.stdout.strip():
                reported_claims = [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()]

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
            conversation_id=conv_id,
        )
