"""Persistent warm `agy --input-format stream-json --output-format stream-json` process pool."""
from __future__ import annotations

import atexit
import hashlib
import json
import shutil
import subprocess
import threading
import time
from pathlib import Path

from rat import envfile, lifeline
from rat.adapters.agy import AgyStreamReducer, agy_cli_mode
from rat.adapters.base import (
    AgentResult,
    Budget,
    drain_stderr,
    start_cancel_watcher,
    terminate_process_group,
    wall_time_stop,
)
from rat.models import resolve_agy_model_and_effort
from rat.worktree import capture_diff


def _env_sig(workdir: Path) -> str:
    """Fingerprint of the project's .env: the warm process got its keys at start, so a change needs a new process.
    So does an order, whose processes cannot push."""
    seen = (sorted(envfile.read(workdir).items()), envfile.pushes_blocked())
    return hashlib.sha1(repr(seen).encode("utf-8")).hexdigest()


class WarmAgySession:
    """Single persistent `agy` stdio stream-json process."""

    def __init__(
        self,
        binary: str,
        agent_name: str,
        workdir: Path,
        eff_model: str | None,
        eff_effort: str | None,
        cli_mode: str,
        lean_mode: bool,
        conversation_id: str | None = None,
    ) -> None:
        self.binary = binary
        self.agent_name = agent_name
        self.workdir = workdir.resolve()
        self.eff_model = eff_model
        self.eff_effort = eff_effort
        self.cli_mode = cli_mode
        self.lean_mode = lean_mode
        self.conversation_id = conversation_id
        self.config_sig = (str(self.workdir), eff_model or "", eff_effort or "", cli_mode, lean_mode)
        self.env_sig = _env_sig(self.workdir)
        self.prev_cum_tokens: int = 0
        self.prev_cum_cache_read: int = 0
        self.alive: bool = False
        self.proc: subprocess.Popen[str] | None = None
        self._start()

    def _start(self) -> None:
        exe = shutil.which(self.binary)
        if not exe:
            raise FileNotFoundError(f"Antigravity CLI `{self.binary}` not found on PATH.")
        cmd = [exe, "--input-format", "stream-json", "--output-format", "stream-json", "--mode", self.cli_mode]
        if self.lean_mode:
            cmd.append("--disable-slash-commands")
        if self.conversation_id:
            cmd.extend(["--conversation", self.conversation_id])
        else:
            cmd.extend(["--new-project", "--add-dir", str(self.workdir)])
        if self.eff_model:
            cmd.extend(["--model", self.eff_model])
        if self.eff_effort:
            cmd.extend(["--effort", self.eff_effort])

        self.proc = lifeline.popen(
            cmd,
            cwd=str(self.workdir),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
            start_new_session=True,
        )
        # Read stderr for the life of the session so it cannot fill the pipe; keep the tail for failed turns.
        self.stderr_tail = drain_stderr(self.proc, keep=8_000)
        self.alive = True

    def close(self) -> None:
        self.alive = False
        if self.proc is not None and self.proc.poll() is None:
            terminate_process_group(self.proc)
            try:
                self.proc.wait(timeout=1.5)
            except (OSError, subprocess.SubprocessError):
                pass
        lifeline.release(self.proc)
        self.proc = None

    def run_turn(
        self,
        prompt: str,
        workdir: Path,
        budget: Budget,
        on_delta=None,
        base_ctx_tokens: int = 0,
        on_progress=None,
        on_tool=None,
        on_step=None,
        cancel_event: threading.Event | None = None,
    ) -> tuple[AgentResult, int]:
        if not self.alive or self.proc is None or self.proc.poll() is not None:
            raise RuntimeError("Warm agy session is not alive")
        assert self.proc.stdin is not None and self.proc.stdout is not None

        t0 = time.perf_counter()
        payload = json.dumps({"event": "user", "message": {"content": prompt}}, ensure_ascii=False)
        try:
            self.proc.stdin.write(payload + "\n")
            self.proc.stdin.flush()
        except OSError:
            self.close()  # the process ended unseen; mark it dead so the next turn starts a new one
            raise

        reducer = AgyStreamReducer(
            prompt=prompt,
            workdir=workdir,
            budget=budget,
            t0=t0,
            base_ctx_tokens=base_ctx_tokens,
            conversation_id=self.conversation_id,
            prev_cum_tokens=self.prev_cum_tokens,
            prev_cum_cache_read=self.prev_cum_cache_read,
            on_delta=on_delta,
            on_progress=on_progress,
            on_tool=on_tool,
            on_step=on_step,
        )
        exit_code = 0

        # The deadline kills a stalled CLI; stdout then ends and the session is marked dead below.
        stop_watch = start_cancel_watcher(self.proc, cancel_event, budget.max_seconds)
        try:
            for ln in self.proc.stdout:
                if cancel_event is not None and cancel_event.is_set():
                    self.close()
                    exit_code = 130
                    break
                action = reducer.feed_line(ln)
                if action == "stop":
                    # Stop the run; the next turn reopens the session on the same conversation.
                    self.close()
                    exit_code = 1
                    break
                if action == "done":
                    break
            else:
                self.alive = False
                exit_code = self.proc.poll() or 1
        except Exception:
            self.close()
            raise
        finally:
            stop_watch.set()

        summary = reducer.finalize()
        self.conversation_id = summary.conversation_id
        self.prev_cum_tokens = summary.new_cum_tokens
        self.prev_cum_cache_read = summary.new_cum_cache_read
        if summary.result_error and exit_code == 0 and not summary.stopped_reason:
            exit_code = 1
        if cancel_event is not None and cancel_event.is_set() and not self.alive:
            # Cancelled mid-turn; the cancel watcher may have killed the process before the loop saw the event.
            self.close()
            exit_code = 130
        stopped_reason, stopped_detail = summary.stopped_reason, summary.stopped_detail
        if not stopped_reason:  # the watcher killed a stalled CLI at max_seconds: a pause at the cap
            stopped_reason, stopped_detail = wall_time_stop(t0, budget, exit_code, exit_code == 130)

        wall = round(time.perf_counter() - t0, 3)

        return (
            AgentResult(
                stdout=summary.stdout,
                stderr=(
                    self.stderr_tail()
                    if (exit_code not in (0, 130) and stopped_reason not in ("turn_cap", "loop_guard"))
                    else ""
                ),
                exit_code=exit_code,
                diff=capture_diff(workdir),
                reported_claims=summary.reported_claims,
                tokens=summary.tokens,
                uncached_tokens=summary.uncached_tokens,
                cache_read_tokens=summary.cache_read_tokens,
                context_tokens=summary.context_tokens,
                wall_seconds=wall,
                agent_name=self.agent_name,
                agent_version="warm",
                conversation_id=summary.conversation_id,
                response_text=summary.response_text,
                stopped_reason=stopped_reason,
                stopped_detail=stopped_detail,
            ),
            summary.cache_read_tokens,
        )


class WarmProcessPool:
    """Thread-safe registry of persistent warm `agy` sessions keyed by `session_key`."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._sessions: dict[str, WarmAgySession] = {}
        atexit.register(self.close_all)

    def run_turn(
        self,
        skey: str,
        binary: str,
        agent_name: str,
        workdir: Path,
        model: str | None,
        effort: str | None,
        mode: str,
        lean_mode: bool,
        conversation_id: str | None,
        prompt: str,
        budget: Budget,
        on_delta=None,
        base_ctx_tokens: int = 0,
        on_progress=None,
        on_tool=None,
        on_step=None,
        cancel_event: threading.Event | None = None,
    ) -> tuple[AgentResult, int]:
        eff_model, eff_effort = resolve_agy_model_and_effort(model, effort)
        cli_mode = agy_cli_mode(mode)
        want_sig = (str(workdir.resolve()), eff_model or "", eff_effort or "", cli_mode, lean_mode)
        want_env = _env_sig(workdir.resolve())

        with self._lock:
            sess = self._sessions.get(skey)
            if sess is not None:
                want_fresh = conversation_id is None and bool(sess.conversation_id)
                cid_mismatch = bool(
                    conversation_id and sess.conversation_id and conversation_id != sess.conversation_id
                )
                proc = getattr(sess, "proc", None)
                proc_dead = proc is not None and proc.poll() is not None  # ended while idle
                env_changed = getattr(sess, "env_sig", want_env) != want_env
                if not sess.alive or proc_dead or sess.config_sig != want_sig or env_changed or want_fresh or cid_mismatch:
                    sess.close()
                    self._sessions.pop(skey, None)
                    sess = None

            if sess is None:
                sess = WarmAgySession(
                    binary=binary,
                    agent_name=agent_name,
                    workdir=workdir,
                    eff_model=eff_model,
                    eff_effort=eff_effort,
                    cli_mode=cli_mode,
                    lean_mode=lean_mode,
                    conversation_id=conversation_id,
                )
                self._sessions[skey] = sess

        return sess.run_turn(
            prompt=prompt,
            workdir=workdir,
            budget=budget,
            on_delta=on_delta,
            base_ctx_tokens=base_ctx_tokens,
            on_progress=on_progress,
            on_tool=on_tool,
            on_step=on_step,
            cancel_event=cancel_event,
        )

    def close_session(self, skey: str) -> None:
        with self._lock:
            sess = self._sessions.pop(skey, None)
        if sess is not None:
            sess.close()

    def close_project(self, slug: str) -> None:
        """Close every warm session of one project (its environment changed), keyed `<slug>:<chat_id>`."""
        with self._lock:
            keys = [k for k in self._sessions if k.startswith(f"{slug}:")]
        for k in keys:
            self.close_session(k)

    def close_all(self) -> None:
        with self._lock:
            all_s = list(self._sessions.values())
            self._sessions.clear()
        for s in all_s:
            s.close()
