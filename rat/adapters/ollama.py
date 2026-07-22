"""Local zero-quota adapter for Ollama (`ollama run <model>`)."""
from __future__ import annotations

import json
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

from rat import lifeline
from rat.adapters.base import (
    cli_version,
    AgentAdapter,
    AgentResult,
    Budget,
    drain_stderr,
    start_cancel_watcher,
    terminate_process_group,
    wall_time_stop,
)
from rat.worktree import capture_diff


def _feed_stdin(proc: subprocess.Popen, text: str) -> None:
    """Write the prompt and close stdin from a thread, so a big prompt cannot block the stdout reader."""
    def _write() -> None:
        try:
            assert proc.stdin is not None
            proc.stdin.write(text)
            proc.stdin.close()
        except (BrokenPipeError, OSError, ValueError):
            pass  # the CLI exited before reading it; its exit code and stderr say why

    threading.Thread(target=_write, daemon=True).start()


def prewarm_ollama(
    model: str = "qwen3:4b-instruct",
    *,
    keep_alive: str = "15m",
    timeout: float = 15.0,
    endpoint: str = "http://127.0.0.1:11434/api/generate",
) -> bool:
    """Load `model` into Ollama's memory without generating tokens. Best-effort; returns True on 200."""
    if not model or shutil.which("ollama") is None:
        return False
    payload = json.dumps({"model": model, "prompt": "", "stream": False, "keep_alive": keep_alive}).encode("utf-8")
    req = urllib.request.Request(endpoint, data=payload, headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return 200 <= getattr(resp, "status", 200) < 300
    except (OSError, urllib.error.URLError, ValueError):
        return False


def prewarm_ollama_async(model: str = "qwen3:4b-instruct", *, keep_alive: str = "15m") -> threading.Thread | None:
    """Prewarm `model` in a daemon thread so interactive startup never blocks."""
    if not model or shutil.which("ollama") is None:
        return None
    t = threading.Thread(
        target=prewarm_ollama,
        args=(model,),
        kwargs={"keep_alive": keep_alive},
        name="rat-ollama-prewarm",
        daemon=True,
    )
    t.start()
    return t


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
        ver = cli_version(exe)
        return f"{ver} ({self.model})"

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
        # The prompt goes in on stdin (`ollama run` reads it when stdin is not a terminal): as an argument, one over
        # 128 KiB failed to start with "Argument list too long".
        cmd = [exe, "run", self.model]

        t0 = time.perf_counter()
        if on_delta is not None:
            chunks: list[str] = []
            proc = lifeline.popen(
                cmd,
                cwd=str(workdir),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
                start_new_session=True,
            )
            stderr_so_far = drain_stderr(proc)
            _feed_stdin(proc, task)
            stop_watch = start_cancel_watcher(proc, cancel_event, budget.max_seconds)
            try:
                assert proc.stdout is not None
                while True:
                    if cancel_event is not None and cancel_event.is_set():
                        terminate_process_group(proc)
                        break
                    ch = proc.stdout.read(24)
                    if not ch:
                        break
                    chunks.append(ch)
                    on_delta(ch)
                proc.wait(timeout=budget.max_seconds)
            except subprocess.TimeoutExpired:
                terminate_process_group(proc)
                proc.wait()
            except KeyboardInterrupt:
                terminate_process_group(proc)
                proc.wait()
                raise
            finally:
                stop_watch.set()
                lifeline.release(proc)
            stdout_text = "".join(chunks)
            stderr_text = stderr_so_far()
            exit_code = 130 if (cancel_event and cancel_event.is_set()) else (proc.returncode or 0)
        else:
            proc_r = lifeline.popen(
                cmd,
                cwd=str(workdir),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                start_new_session=True,
            )
            stop_watch = start_cancel_watcher(proc_r, cancel_event)
            try:
                stdout_text, stderr_text = proc_r.communicate(input=task, timeout=budget.max_seconds)
            except subprocess.TimeoutExpired:
                terminate_process_group(proc_r)
                stdout_text, stderr_text = proc_r.communicate()
            except KeyboardInterrupt:
                terminate_process_group(proc_r)
                proc_r.wait()
                raise
            finally:
                stop_watch.set()
                lifeline.release(proc_r)
            exit_code = 130 if (cancel_event and cancel_event.is_set()) else (proc_r.returncode or 0)

        cancelled = bool(cancel_event and cancel_event.is_set())
        stopped_reason, stopped_detail = wall_time_stop(t0, budget, exit_code, cancelled)
        wall = round(time.perf_counter() - t0, 3)
        clean_response = stdout_text.strip()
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
            response_text=clean_response,
            stopped_reason=stopped_reason,
            stopped_detail=stopped_detail,
        )
