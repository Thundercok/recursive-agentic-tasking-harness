"""Run Codex CLI turns and translate its JSONL events into RAT events."""
from __future__ import annotations

import json
import subprocess
import tempfile
import threading
import time
from pathlib import Path

from rat import lifeline
from rat.adapters.base import (
    AgentAdapter, AgentResult, Budget, TokenSplit, cli_version, drain_stderr,
    emit_tool_hook, start_cancel_watcher, terminate_process_group, wall_time_stop,
)
from rat.worktree import capture_diff
from rat.runtime_binary import resolve_binary


def _item_action(item: dict) -> tuple[str, str] | None:
    """Translate the tool events exposed by Codex into RAT's display verbs."""
    kind = item.get("type")
    if kind == "command_execution":
        return "run", str(item.get("command") or "")
    if kind == "file_change":
        changes = item.get("changes")
        paths = [str(c["path"]) for c in changes if isinstance(c, dict) and c.get("path")] if isinstance(changes, list) else []
        return "edit", ", ".join(paths)
    if kind == "mcp_tool_call":
        return "run", ".".join(str(item[k]) for k in ("server", "tool") if item.get(k))
    if kind == "web_search":
        return "search", str(item.get("query") or "")
    return None


def _count(value: object) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else 0


class CodexAdapter(AgentAdapter):
    name = "codex"
    stateful = True

    def __init__(
        self, binary: str = "codex", model: str | None = None,
        effort: str | None = None, mode: str = "build", conversation_id: str | None = None,
    ) -> None:
        self.binary = binary
        self.model = model
        self.effort = effort
        self.mode = mode
        self.conversation_id = conversation_id

    def _resolve_bin(self) -> str:
        exe = resolve_binary(self.binary)
        if not exe:
            raise FileNotFoundError(f"Codex CLI `{self.binary}` not found on PATH.")
        return exe

    def version(self) -> str:
        return cli_version(self._resolve_bin())

    def run(
        self, task: str, workdir: Path, budget: Budget, on_delta=None, base_ctx_tokens: int = 0,
        on_progress=None, on_tool=None, on_step=None, cancel_event: threading.Event | None = None,
    ) -> AgentResult:
        if (self.mode or "build").strip().lower() != "build":
            raise RuntimeError("Codex non-build modes are not supported by this adapter yet.")
        exe = self._resolve_bin()
        cmd = [exe, "exec"]
        if self.conversation_id:
            cmd.append("resume")
        cmd.append("--json")
        if self.model and self.model != "default":
            cmd.extend(["--model", self.model])
        if self.effort and self.effort != "auto":
            effort = "xhigh" if self.effort == "max" else self.effort
            if effort not in ("low", "medium", "high", "xhigh"):
                raise ValueError(f"Unknown Codex effort `{self.effort}`.")
            cmd.extend(["--effort", effort])
        if self.conversation_id:
            cmd.append(self.conversation_id)
        cmd.append("-")

        t0 = time.perf_counter()
        events: list[str] = []
        answers: list[str] = []
        thread_id = self.conversation_id
        split: TokenSplit | None = None
        failed = False
        completed = False
        failure_message = ""
        step = 0
        seen: dict[str, int] = {}
        # A file avoids blocking on a large prompt while the CLI is producing output.
        with tempfile.TemporaryFile(mode="w+", encoding="utf-8") as prompt:
            prompt.write(task)
            prompt.seek(0)
            proc = lifeline.popen(
                cmd, cwd=str(workdir), stdin=prompt, stdout=subprocess.PIPE,
                stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
                start_new_session=True,
            )
            stop_watch = start_cancel_watcher(proc, cancel_event, budget.max_seconds)
            stderr_so_far = drain_stderr(proc)
            try:
                for line in proc.stdout:
                    events.append(line)
                    try:
                        event = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(event, dict):
                        continue
                    kind = event.get("type")
                    if kind == "thread.started" and isinstance(event.get("thread_id"), str):
                        thread_id = event["thread_id"]
                    elif kind == "turn.failed":
                        failed = True
                        error = event.get("error")
                        if isinstance(error, dict):
                            failure_message = str(error.get("message") or "")
                    elif kind == "turn.completed":
                        completed = True
                        usage = event.get("usage")
                        if isinstance(usage, dict):
                            total_in = _count(usage.get("input_tokens"))
                            cached = min(total_in, _count(usage.get("cached_input_tokens")))
                            part = TokenSplit(input=total_in - cached, output=_count(usage.get("output_tokens")), cache_read=cached)
                            split = part if split is None else split + part
                            if on_progress:
                                on_progress(split.input + split.output, True, step)
                    elif kind in ("item.started", "item.completed"):
                        item = event.get("item")
                        if not isinstance(item, dict):
                            continue
                        if kind == "item.completed" and item.get("type") == "agent_message":
                            text = item.get("text")
                            if isinstance(text, str) and text:
                                if answers and on_delta:
                                    on_delta("\n\n")
                                answers.append(text)
                                if on_delta:
                                    on_delta(text)
                            continue
                        action = _item_action(item)
                        if not action:
                            continue
                        key = str(item.get("id") or "")
                        if kind == "item.started" or not key or key not in seen:
                            step += 1
                            if key:
                                seen[key] = step
                            if on_tool:
                                emit_tool_hook(on_tool, step, *action, 0, False, time.perf_counter() - t0)
                        idx = seen.get(key, step)
                        if on_step:
                            on_step(idx, *action, "", "ACTIVE" if kind == "item.started" else "DONE",
                                    0, False, time.perf_counter() - t0)
                proc.wait()
            except BaseException:
                terminate_process_group(proc)
                proc.wait()
                raise
            finally:
                stop_watch.set()
                lifeline.release(proc)
            stderr_text = stderr_so_far()
        cancelled = bool(cancel_event and cancel_event.is_set())
        code = 130 if cancelled else (proc.returncode or 0)
        if not cancelled and (failed or not completed):
            code = code or 1
            stderr_text = stderr_text or failure_message or "Codex did not complete the turn."
        reason, detail = wall_time_stop(t0, budget, code, cancelled)
        # Codex may emit progress messages before its final answer.
        response = answers[-1] if answers else ""
        tokens = split.input + split.output + split.cache_read if split is not None else None
        return AgentResult(
            stdout="".join(events), stderr=stderr_text, exit_code=code, diff=capture_diff(workdir),
            reported_claims=[s.strip() for s in response.splitlines() if s.strip()],
            tokens=tokens, total_tokens=tokens, token_split=split,
            uncached_tokens=split.input + split.output if split is not None else None,
            cache_read_tokens=split.cache_read if split is not None else 0,
            wall_seconds=round(time.perf_counter() - t0, 3), agent_name=self.name,
            agent_version=cli_version(exe), conversation_id=thread_id, response_text=response,
            stopped_reason=reason, stopped_detail=detail,
        )
