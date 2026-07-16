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
from rat.adapters.agy import agy_cli_mode, extract_agy_step, summarize_tool_call_stats
from rat.adapters.base import (
    AgentResult,
    Budget,
    billable_tokens_from_usage,
    cache_read_from_usage,
    context_from_usage,
    drain_stderr,
    emit_tool_hook,
    has_cache_usage,
    start_cancel_watcher,
    terminate_process_group,
    turn_cap_hit,
    wall_time_stop,
)
from rat.models import resolve_agy_model_and_effort
from rat.worktree import capture_diff


def _env_sig(workdir: Path) -> str:
    """Fingerprint of the project's .env: the warm process got its keys at start, so a change needs a new process."""
    return hashlib.sha1(repr(sorted(envfile.read(workdir).items())).encode("utf-8")).hexdigest()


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
            except Exception:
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

        raw_lines: list[str] = []
        streamed_parts: list[str] = []
        step_idx = 0
        streamed_chars = 0
        live_exact_tokens: int | None = None
        base_est = base_ctx_tokens if base_ctx_tokens > 0 else max(4_000, len(prompt) // 3 + 3_000)
        clean_response = ""
        reported_claims: list[str] = []
        turn_total_tokens: int | None = None
        turn_uncached_tokens: int | None = None
        context: int | None = None
        turn_cache_read = 0
        exit_code = 0
        model_calls = 0
        calls_tokens = 0
        stopped_reason = ""
        stopped_detail = ""

        # The deadline kills a stalled CLI; stdout then ends and the session is marked dead below.
        stop_watch = start_cancel_watcher(self.proc, cancel_event, budget.max_seconds)
        try:
            for ln in self.proc.stdout:
                if cancel_event is not None and cancel_event.is_set():
                    self.close()
                    exit_code = 130
                    break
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

                _su = ev.get("step_update")
                if isinstance(_su, dict) and _su.get("step_type") == "agent_response":
                    _su_usage = _su.get("usage")
                    _ctx = context_from_usage(_su_usage)  # per model call, not cumulative
                    if _ctx:
                        context = _ctx
                    _billable = billable_tokens_from_usage(_su_usage)
                    if _billable:
                        calls_tokens += _billable
                    if isinstance(_su_usage, dict):
                        model_calls += 1
                et = ev.get("event")
                for container in (ev, ev.get("step_update")):
                    if isinstance(container, dict):
                        u = container.get("usage")
                        if isinstance(u, dict) and isinstance(u.get("total_tokens"), int) and u["total_tokens"] > 0:
                            live_exact_tokens = max(0, int(u["total_tokens"]) - self.prev_cum_tokens)

                if et == "init" and isinstance(ev.get("conversation_id"), str):
                    self.conversation_id = ev["conversation_id"]
                elif et == "step_update":
                    su = ev.get("step_update") or {}
                    if isinstance(su, dict):
                        st_type = su.get("step_type")
                        st_state = str(su.get("state") or "ACTIVE").upper()
                        if st_type == "agent_response" and isinstance(su.get("text_delta"), str):
                            delta = su["text_delta"]
                            streamed_parts.append(delta)
                            streamed_chars += len(delta)
                            if on_delta is not None:
                                on_delta(delta)
                            if on_progress is not None:
                                tok_now = live_exact_tokens if live_exact_tokens is not None else (base_est + streamed_chars // 4)
                                on_progress(tok_now, live_exact_tokens is not None, step_idx)
                        elif st_type == "tool":
                            tname = str(su.get("tool_name") or "")
                            if tname:
                                if st_state == "ACTIVE":
                                    step_idx += 1
                                b_tok = live_exact_tokens if live_exact_tokens is not None else (base_est + step_idx * 3_500 + streamed_chars // 4)
                                b_ex = live_exact_tokens is not None
                                el = time.perf_counter() - t0
                                if st_state == "ACTIVE":
                                    if on_progress is not None:
                                        on_progress(b_tok, b_ex, step_idx)
                                    if on_tool is not None:
                                        verb, detail, ins_n, dels_n = summarize_tool_call_stats(tname, su, workdir)
                                        emit_tool_hook(on_tool, step_idx, verb, detail, b_tok, b_ex, el, ins_n, dels_n)
                                if on_step is not None:
                                    verb, h_sum, r_det = extract_agy_step(tname, su, workdir)
                                    on_step(step_idx, verb, h_sum, r_det, st_state, b_tok, b_ex, el)
                    burn = live_exact_tokens if live_exact_tokens is not None else (base_est + step_idx * 3_500 + streamed_chars // 4)
                    cap_note = turn_cap_hit(budget, max(burn, calls_tokens), model_calls)
                    if cap_note:
                        # Stop the run; the next turn reopens the session on the same conversation.
                        self.close()
                        exit_code = 1
                        stopped_reason = "turn_cap"
                        stopped_detail = cap_note
                        break
                elif et == "result":
                    res_obj = ev.get("result") or {}
                    if isinstance(res_obj, dict):
                        if isinstance(res_obj.get("conversation_id"), str) and res_obj["conversation_id"]:
                            self.conversation_id = res_obj["conversation_id"]
                        usage = res_obj.get("usage")
                        if isinstance(usage, dict):
                            cum_tot = int(usage.get("total_tokens") or 0)
                            cum_cr = cache_read_from_usage(usage)
                            if context is None:
                                context = context_from_usage(usage)
                            if cum_tot > 0:
                                delta_tot = max(0, cum_tot - self.prev_cum_tokens)
                                delta_cr = max(0, cum_cr - self.prev_cum_cache_read)
                                self.prev_cum_tokens = cum_tot
                                self.prev_cum_cache_read = cum_cr
                                turn_cache_read = delta_cr
                                turn_total_tokens = delta_tot
                                if delta_cr > 0 or has_cache_usage(usage):
                                    turn_uncached_tokens = max(0, delta_tot - delta_cr)
                        resp = res_obj.get("response")
                        if isinstance(resp, str) and resp.strip():
                            clean_response = resp.strip()
                            reported_claims = [x.strip() for x in resp.splitlines() if x.strip()]
                        if str(res_obj.get("status") or "").upper() == "ERROR":
                            exit_code = 1
                    break
            else:
                self.alive = False
                exit_code = self.proc.poll() or 1
        except Exception:
            self.close()
            raise
        finally:
            stop_watch.set()
        if cancel_event is not None and cancel_event.is_set() and not self.alive:
            # Cancelled mid-turn; the cancel watcher may have killed the process before the loop saw the event.
            self.close()
            exit_code = 130
        if not stopped_reason:  # the watcher killed a stalled CLI at max_seconds: a pause at the cap
            stopped_reason, stopped_detail = wall_time_stop(t0, budget, exit_code, exit_code == 130)

        if turn_total_tokens is None and calls_tokens > 0:
            # Stopped before agy's result (turn cap, cancel, timeout): count the model calls already made.
            turn_total_tokens = calls_tokens
        if not clean_response and streamed_parts:
            clean_response = "".join(streamed_parts).strip()
        if not reported_claims and clean_response:
            reported_claims = [x.strip() for x in clean_response.splitlines() if x.strip()]
        wall = round(time.perf_counter() - t0, 3)

        return (
            AgentResult(
                stdout="".join(raw_lines),
                stderr=self.stderr_tail() if (exit_code not in (0, 130) and stopped_reason != "turn_cap") else "",
                exit_code=exit_code,
                diff=capture_diff(workdir),
                reported_claims=reported_claims,
                tokens=turn_total_tokens,
                uncached_tokens=turn_uncached_tokens,
                cache_read_tokens=turn_cache_read,
                context_tokens=context,
                wall_seconds=wall,
                agent_name=self.agent_name,
                agent_version="warm",
                conversation_id=self.conversation_id,
                response_text=clean_response,
                stopped_reason=stopped_reason,
                stopped_detail=stopped_detail,
            ),
            turn_cache_read,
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
