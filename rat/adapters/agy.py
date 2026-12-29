"""Headless adapter for Antigravity CLI (`agy -p --output-format json`)."""
from __future__ import annotations

import json
import logging
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path

from rat import lifeline
from rat.adapters.base import (
    check_prompt_fits,
    cli_version,
    AgentAdapter,
    AgentResult,
    Budget,
    ToolLoopGuard,
    billable_tokens_from_usage,
    cache_read_from_usage,
    token_split_from_usage,
    context_from_usage,
    drain_stderr,
    emit_tool_hook,
    has_cache_usage,
    line_diff_counts,
    normalize_tool_verb,
    start_cancel_watcher,
    terminate_process_group,
    turn_cap_hit,
    wall_time_stop,
)
from rat.worktree import capture_diff

# Warn (log only, never stop) once a headless run makes this many model calls.
MODEL_CALL_WARN_AT = 10


def agy_cli_mode(mode: str | None) -> str:
    """Map wakeup session mode to enforced `agy --mode` flag."""
    m = (mode or "build").strip().lower()
    if m in ("plan", "ask", "architect"):
        return "plan"
    if m == "accept-edits":
        return "accept-edits"
    return "auto"


def _shorten_path(raw_path: str, workdir: Path) -> str:
    try:
        wd = workdir.resolve()
        cand = Path(raw_path).expanduser()
        p = cand.resolve() if cand.is_absolute() else (wd / cand).resolve()
        if p.is_relative_to(wd):
            rel = str(p.relative_to(wd))
            return "." if rel == "" else rel
        home = Path.home().resolve()
        if p.is_relative_to(home):
            return "~/" + str(p.relative_to(home))
        return p.name or raw_path
    except (OSError, ValueError, TypeError, KeyError):
        return raw_path


def _tool_params(step_update: dict) -> dict:
    """Extract parameter dictionary from an `agy` tool `step_update`."""
    ti = step_update.get("tool_info")
    if isinstance(ti, dict):
        cand = ti.get("parameters") or ti.get("args") or ti.get("input") or ti
        if isinstance(cand, str):
            try:
                parsed = json.loads(cand)
                if isinstance(parsed, dict):
                    return parsed
            except (OSError, ValueError, TypeError, KeyError):
                pass
        elif isinstance(cand, dict):
            return cand
    for k in ("parameters", "args", "input"):
        v = step_update.get(k)
        if isinstance(v, dict):
            return v
    return {}


def summarize_tool_call(tool_name: str, step_update: dict, workdir: Path) -> tuple[str, str]:
    """Extract a concise `(verb, detail)` pair from an `agy` tool step_update."""
    low = tool_name.strip().lower()
    if low in ("read_file", "view_file", "read_resource", "list_dir", "find_by_name"):
        verb = "read"
    elif low in ("write_file", "create_file"):
        verb = "write"
    elif low in ("edit_file", "replace_file_content", "multi_replace_file_content", "delete_file"):
        verb = "edit"
    elif low in ("run_command", "bash", "execute_command", "manage_task"):
        verb = "run"
    elif low in ("grep_search", "grep", "search_web", "codebase_search", "glob"):
        verb = "search"
    elif low == "update_steps":
        verb = "plan"
    elif low in ("invoke_subagent", "run_workflow"):
        verb = "delegate"
    else:
        verb = normalize_tool_verb(low)

    params = _tool_params(step_update)

    detail = ""
    for pk in ("Path", "path", "file_path", "TargetFile", "ScriptPath", "Directory", "SearchPath"):
        val = params.get(pk)
        if isinstance(val, str) and val.strip():
            detail = _shorten_path(val.strip(), workdir)
            s_ln, e_ln = params.get("StartLine"), params.get("EndLine")
            if isinstance(s_ln, int) and isinstance(e_ln, int):
                detail += f":{s_ln}-{e_ln}"
            elif isinstance(s_ln, int):
                detail += f":{s_ln}"
            break

    if not detail:
        for ck in ("CommandLine", "command", "cmd"):
            val = params.get(ck)
            if isinstance(val, str) and val.strip():
                one_line = " ".join(val.strip().split())
                detail = one_line if len(one_line) <= 58 else one_line[:55] + "…"
                break

    if not detail:
        for qk in ("Query", "query", "Pattern", "pattern"):
            val = params.get(qk)
            if isinstance(val, str) and val.strip():
                q = " ".join(val.strip().split())
                detail = f'"{q[:48]}…"' if len(q) > 48 else f'"{q}"'
                break

    if not detail and low == "update_steps":
        steps = params.get("steps")
        if isinstance(steps, list):
            for st in steps:
                if isinstance(st, dict) and st.get("status") == "in_progress" and isinstance(st.get("title"), str):
                    detail = st["title"].strip()
                    break

    if not detail:
        for sk in ("Role", "toolSummary", "Description", "TypeName"):
            val = params.get(sk)
            if isinstance(val, str) and val.strip():
                detail = val.strip()[:56]
                break

    return verb, detail


def summarize_tool_call_stats(tool_name: str, step_update: dict, workdir: Path) -> tuple[str, str, int, int]:
    """Return `(verb, detail, ins, dels)` for an `agy` tool `step_update`."""
    verb, detail = summarize_tool_call(tool_name, step_update, workdir)
    if verb not in ("edit", "write"):
        return verb, detail, 0, 0
    params = _tool_params(step_update)
    ins = dels = 0
    chunks = params.get("ReplacementChunks")
    if isinstance(chunks, list):
        for ch in chunks:
            if isinstance(ch, dict):
                a, d = line_diff_counts(
                    str(ch.get("TargetContent") or ""),
                    str(ch.get("ReplacementContent") or ""),
                )
                ins += a
                dels += d
    elif "TargetContent" in params or "ReplacementContent" in params or "old_string" in params or "new_string" in params:
        ins, dels = line_diff_counts(
            str(params.get("TargetContent") or params.get("old_string") or ""),
            str(params.get("ReplacementContent") or params.get("new_string") or ""),
        )
    elif verb == "write":
        code = str(params.get("CodeContent") or params.get("content") or "")
        ins = len(code.splitlines()) if code else 0
    return verb, detail, ins, dels


def extract_agy_step(tool_name: str, step_update: dict, workdir: Path) -> tuple[str, str, str]:
    """Return `(verb, human_summary, raw_detail)` for the collapsible activity tree."""
    low = tool_name.strip().lower()
    params = _tool_params(step_update)
    if low == "update_focus":
        focus = str(params.get("focus") or "").strip()
        return "focus", focus, ""
    verb, raw_detail = summarize_tool_call(tool_name, step_update, workdir)
    t_sum = str(params.get("toolSummary") or "").strip()
    return verb, (t_sum or raw_detail), raw_detail


@dataclass(frozen=True)
class AgyStreamSummary:
    """Finalized stream state shared by cold (`AgyAdapter`) and warm (`WarmAgySession`) lanes."""

    stdout: str
    response_text: str
    reported_claims: list[str]
    tokens: int | None
    uncached_tokens: int | None
    cache_read_tokens: int
    context_tokens: int | None
    conversation_id: str | None
    stopped_reason: str
    stopped_detail: str
    result_error: bool
    new_cum_tokens: int
    new_cum_cache_read: int


class AgyStreamReducer:
    """Pure state machine reducing `agy --output-format stream-json` lines into an `AgyStreamSummary`.

    Keeps process lifecycles separate between one-shot and persistent warm sessions while enforcing
    one token/cache accounting model, one burn estimate, one turn-cap check, and one `ToolLoopGuard`.
    """

    def __init__(
        self,
        *,
        prompt: str,
        workdir: Path,
        budget: Budget,
        t0: float,
        base_ctx_tokens: int = 0,
        conversation_id: str | None = None,
        prev_cum_tokens: int = 0,
        prev_cum_cache_read: int = 0,
        on_delta=None,
        on_progress=None,
        on_tool=None,
        on_step=None,
        loop_guard: ToolLoopGuard | None = None,
    ) -> None:
        self.workdir = workdir
        self.budget = budget
        self.t0 = t0
        self.base_est = base_ctx_tokens if base_ctx_tokens > 0 else max(4_000, len(prompt) // 3 + 3_000)
        self.conversation_id = conversation_id
        self.prev_cum_tokens = prev_cum_tokens
        self.prev_cum_cache_read = prev_cum_cache_read
        self.new_cum_tokens = prev_cum_tokens
        self.new_cum_cache_read = prev_cum_cache_read
        self.on_delta = on_delta
        self.on_progress = on_progress
        self.on_tool = on_tool
        self.on_step = on_step
        self.loop_guard = loop_guard if loop_guard is not None else ToolLoopGuard()

        self.raw_lines: list[str] = []
        self.streamed_parts: list[str] = []
        self.step_idx = 0
        self.model_calls = 0
        self.streamed_chars = 0
        self.live_exact_tokens: int | None = None
        self.first_call_tokens = 0  # what the first of them cost: the lane's own instructions, when nothing was cached
        self.calls_tokens = 0  # sum of every model call's billable context (per call, not cumulative)
        self.context: int | None = None
        self.tokens: int | None = None
        self.cache_read = 0
        self.step_cache_read = 0
        self.saw_cache_field = False
        self.clean_response = ""
        self.reported_claims: list[str] = []
        self.stopped_reason = ""
        self.stopped_detail = ""
        self.result_error = False
        self.text_step: object = None  # the step index of the last streamed text
        self.past_cap = False  # an answer crossed the cap; the next event that is not `result` stops the run

    def current_burn(self) -> tuple[int, bool]:
        if self.live_exact_tokens is not None:
            return self.live_exact_tokens, True
        step_overhead = self.step_idx * max(3_500, self.base_est // 8)
        return self.base_est + step_overhead + (self.streamed_chars // 4), False

    def _may_be_the_answer(self, step: object) -> bool:
        """A finished reply with text is the last thing before `result`, unless the agent goes on working."""
        return (isinstance(step, dict) and step.get("step_type") == "agent_response" and step.get("state") == "DONE"
                and step.get("step_index") is not None and step.get("step_index") == self.text_step)

    def feed_line(self, ln: str) -> str:
        """Consume one stdout line; return `'continue'`, `'stop'` (guard/cap hit), or `'done'` (result seen)."""
        self.raw_lines.append(ln)
        s = ln.strip()
        if not s:
            return "continue"
        try:
            ev = json.loads(s)
        except json.JSONDecodeError:
            return "continue"
        if not isinstance(ev, dict):
            return "continue"
        return self.feed_event(ev)

    def feed_event(self, ev: dict) -> str:
        """Consume one decoded stream-json event dict."""
        for container in (ev, ev.get("step_update")):
            if isinstance(container, dict):
                u = container.get("usage")
                if isinstance(u, dict) and isinstance(u.get("total_tokens"), int) and u["total_tokens"] > 0:
                    self.live_exact_tokens = max(0, int(u["total_tokens"]) - self.prev_cum_tokens)

        et = ev.get("event")
        if et == "init" and isinstance(ev.get("conversation_id"), str):
            self.conversation_id = ev["conversation_id"]
            return "continue"

        if et == "step_update":
            su = ev.get("step_update")
            if isinstance(su, dict):
                st_type = su.get("step_type")
                if st_type == "agent_response":
                    su_usage = su.get("usage")
                    ctx = context_from_usage(su_usage)  # per model call, not cumulative
                    if ctx:
                        self.context = ctx
                    billable = billable_tokens_from_usage(su_usage)
                    if billable:
                        self.first_call_tokens = self.first_call_tokens or billable
                        self.calls_tokens += billable
                    if has_cache_usage(su_usage):
                        self.saw_cache_field = True
                        self.step_cache_read += cache_read_from_usage(su_usage)
                    if isinstance(su_usage, dict):
                        self.model_calls += 1
                        if self.model_calls == MODEL_CALL_WARN_AT:
                            logging.getLogger(__name__).warning(
                                "agy run reached %d model calls; long runs re-send context each call",
                                self.model_calls,
                            )
                    if isinstance(su.get("text_delta"), str):
                        delta = su["text_delta"]
                        if delta.strip():
                            self.text_step = su.get("step_index")
                        self.streamed_parts.append(delta)
                        self.streamed_chars += len(delta)
                        if self.on_delta is not None:
                            self.on_delta(delta)
                        if self.on_progress is not None:
                            b_tok, b_ex = self.current_burn()
                            self.on_progress(b_tok, b_ex, self.step_idx)
                elif st_type == "tool":
                    st_state = str(su.get("state") or "ACTIVE").upper()
                    tname = str(su.get("tool_name") or "")
                    if tname:
                        if st_state == "ACTIVE":
                            loop_detail = self.loop_guard.observe(tname, _tool_params(su))
                            if loop_detail:
                                self.stopped_reason = "loop_guard"
                                self.stopped_detail = loop_detail
                                logging.getLogger(__name__).info("agy run stopped: %s", loop_detail)
                                return "stop"
                            self.step_idx += 1
                        b_tok, b_ex = self.current_burn()
                        el = time.perf_counter() - self.t0
                        if st_state == "ACTIVE":
                            if self.on_progress is not None:
                                self.on_progress(b_tok, b_ex, self.step_idx)
                            if self.on_tool is not None:
                                verb, detail, ins_n, dels_n = summarize_tool_call_stats(tname, su, self.workdir)
                                emit_tool_hook(self.on_tool, self.step_idx, verb, detail, b_tok, b_ex, el, ins_n, dels_n)
                        if self.on_step is not None:
                            verb, h_sum, r_det = extract_agy_step(tname, su, self.workdir)
                            self.on_step(self.step_idx, verb, h_sum, r_det, st_state, b_tok, b_ex, el)
            cap_note = turn_cap_hit(self.budget, self.calls_tokens or self.current_burn()[0], self.model_calls,
                                    self.first_call_tokens)
            if cap_note and not self.past_cap and self._may_be_the_answer(su):
                self.past_cap = True
                return "continue"
            if cap_note:
                self.stopped_reason = "turn_cap"
                self.stopped_detail = cap_note
                logging.getLogger(__name__).info("agy run stopped: %s", cap_note)
                return "stop"
            return "continue"

        if et == "result":
            res_obj = ev.get("result") or {}
            if isinstance(res_obj, dict):
                if isinstance(res_obj.get("conversation_id"), str) and res_obj["conversation_id"]:
                    self.conversation_id = res_obj["conversation_id"]
                usage = res_obj.get("usage")
                if isinstance(usage, dict):
                    cum_tot = int(usage.get("total_tokens") or 0) if isinstance(usage.get("total_tokens"), int) else 0
                    cum_cr = cache_read_from_usage(usage)
                    if self.context is None:
                        self.context = context_from_usage(usage)
                    if has_cache_usage(usage):
                        self.saw_cache_field = True
                    if cum_tot > 0:
                        self.tokens = max(0, cum_tot - self.prev_cum_tokens)
                        self.new_cum_tokens = cum_tot
                        if has_cache_usage(usage):
                            self.cache_read = max(0, cum_cr - self.prev_cum_cache_read)
                            self.new_cum_cache_read = cum_cr
                    elif has_cache_usage(usage):
                        self.cache_read = max(0, cum_cr - self.prev_cum_cache_read)
                resp = res_obj.get("response")
                if isinstance(resp, str) and resp.strip():
                    self.clean_response = resp.strip()
                    self.reported_claims = [x.strip() for x in resp.splitlines() if x.strip()]
                if str(res_obj.get("status") or "").upper() == "ERROR":
                    self.result_error = True
            return "done"

        return "continue"

    def finalize(self) -> AgyStreamSummary:
        """Apply fallbacks for stopped or partial streams and return final metrics."""
        clean_response = self.clean_response
        if not clean_response and self.streamed_parts:
            clean_response = "".join(self.streamed_parts).strip()
        reported_claims = list(self.reported_claims)
        if not reported_claims and clean_response:
            reported_claims = [x.strip() for x in clean_response.splitlines() if x.strip()]
        cache_read = self.cache_read
        if cache_read == 0 and self.step_cache_read > 0:
            cache_read = self.step_cache_read
        tokens = self.tokens
        uncached_tokens: int | None = None
        if tokens is not None and (cache_read > 0 or self.saw_cache_field):
            uncached_tokens = max(0, tokens - cache_read)
        if tokens is None and self.calls_tokens > 0:
            # Stopped before agy's result (turn cap, loop guard, cancel, timeout): count model calls already made.
            tokens = self.calls_tokens
        return AgyStreamSummary(
            stdout="".join(self.raw_lines),
            response_text=clean_response,
            reported_claims=reported_claims,
            tokens=tokens,
            uncached_tokens=uncached_tokens,
            cache_read_tokens=cache_read,
            context_tokens=self.context,
            conversation_id=self.conversation_id,
            stopped_reason=self.stopped_reason,
            stopped_detail=self.stopped_detail,
            result_error=self.result_error,
            new_cum_tokens=self.new_cum_tokens,
            new_cum_cache_read=self.new_cum_cache_read,
        )


class AgyAdapter(AgentAdapter):
    stateful = True
    name = "agy"

    def __init__(
        self,
        binary: str = "agy",
        model: str | None = None,
        effort: str | None = None,
        mode: str = "auto",
        name_override: str | None = None,
        conversation_id: str | None = None,
        lean_mode: bool = True,
    ) -> None:
        self.binary = binary
        self.model = model
        self.effort = effort
        self.mode = mode
        self.conversation_id = conversation_id
        self.lean_mode = lean_mode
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
        from rat.models import resolve_agy_model_and_effort

        exe = self._resolve_bin()
        streaming = on_delta is not None or on_tool is not None or on_step is not None
        fmt = "stream-json" if streaming else "json"
        cli_mode = agy_cli_mode(self.mode)
        eff_model, eff_effort = resolve_agy_model_and_effort(self.model, self.effort)
        cmd = [exe, "--output-format", fmt, "--mode", cli_mode]
        if self.lean_mode:
            cmd.append("--disable-slash-commands")
        if self.conversation_id:
            cmd.extend(["--conversation", self.conversation_id])
        else:
            cmd.extend(["--new-project", "--add-dir", str(workdir.resolve())])
        if eff_model:
            cmd.extend(["--model", eff_model])
        if eff_effort:
            cmd.extend(["--effort", eff_effort])
        check_prompt_fits(task, "agy")
        cmd.extend(["-p", task])

        t0 = time.perf_counter()
        tokens: int | None = None
        uncached_tokens: int | None = None
        cache_read: int = 0
        context: int | None = None
        reported_claims: list[str] = []
        clean_response = ""
        conv_id: str | None = self.conversation_id

        if streaming:
            reducer = AgyStreamReducer(
                prompt=task,
                workdir=workdir,
                budget=budget,
                t0=t0,
                base_ctx_tokens=base_ctx_tokens,
                conversation_id=conv_id,
                on_delta=on_delta,
                on_progress=on_progress,
                on_tool=on_tool,
                on_step=on_step,
            )

            proc = lifeline.popen(
                cmd,
                cwd=str(workdir),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
                start_new_session=True,
            )
            stderr_so_far = drain_stderr(proc)
            stop_watch = start_cancel_watcher(proc, cancel_event, budget.max_seconds)
            try:
                assert proc.stdout is not None
                for ln in proc.stdout:
                    if cancel_event is not None and cancel_event.is_set():
                        terminate_process_group(proc)
                        break
                    action = reducer.feed_line(ln)
                    if action == "stop":
                        terminate_process_group(proc)
                        break
                    if action == "done":
                        break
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
            stderr_text = stderr_so_far()
            summary = reducer.finalize()
            cancelled = bool(cancel_event and cancel_event.is_set())
            exit_code = 130 if cancelled else (proc.returncode or 0)
            if summary.result_error and exit_code == 0 and not summary.stopped_reason:
                exit_code = 1
            stopped_reason, stopped_detail = summary.stopped_reason, summary.stopped_detail
            if not stopped_reason:
                stopped_reason, stopped_detail = wall_time_stop(t0, budget, exit_code, cancelled)
            wall = round(time.perf_counter() - t0, 3)
            return AgentResult(
                stdout=summary.stdout,
                stderr=stderr_text,
                exit_code=exit_code,
                diff=capture_diff(workdir),
                reported_claims=summary.reported_claims,
                tokens=summary.tokens,
                uncached_tokens=summary.uncached_tokens,
                cache_read_tokens=summary.cache_read_tokens,
                context_tokens=summary.context_tokens,
                wall_seconds=wall,
                agent_name=self.name,
                agent_version=self.version(),
                conversation_id=summary.conversation_id,
                response_text=summary.response_text,
                stopped_reason=stopped_reason,
                stopped_detail=stopped_detail,
            )

        proc_sync = lifeline.popen(
            cmd,
            cwd=str(workdir),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
        )
        stop_watch = start_cancel_watcher(proc_sync, cancel_event)
        try:
            out_s, err_s = proc_sync.communicate(timeout=budget.max_seconds)
        except subprocess.TimeoutExpired:
            terminate_process_group(proc_sync)
            out_s, err_s = proc_sync.communicate()
        except KeyboardInterrupt:
            terminate_process_group(proc_sync)
            proc_sync.wait()
            raise
        finally:
            stop_watch.set()
            lifeline.release(proc_sync)
        wall = round(time.perf_counter() - t0, 3)
        cancelled = bool(cancel_event and cancel_event.is_set())
        exit_code = 130 if cancelled else (proc_sync.returncode or 0)
        stopped_reason, stopped_detail = wall_time_stop(t0, budget, exit_code, cancelled)

        split = None
        try:
            payload = json.loads(out_s)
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
                    if context is None:
                        context = context_from_usage(usage)
                    if has_cache_usage(usage):
                        cache_read = cache_read_from_usage(usage)
                        if tokens is not None:
                            uncached_tokens = max(0, tokens - cache_read)
                    split = token_split_from_usage(usage)
                for key in ("result", "response", "text", "output"):
                    val = payload.get(key)
                    if isinstance(val, str) and val.strip():
                        clean_response = val.strip()
                        reported_claims = [ln.strip() for ln in val.splitlines() if ln.strip()]
                        break
        except json.JSONDecodeError:
            if out_s.strip():
                clean_response = out_s.strip()
                reported_claims = [ln.strip() for ln in out_s.splitlines() if ln.strip()]

        return AgentResult(
            stdout=out_s,
            stderr=err_s,
            exit_code=exit_code,
            diff=capture_diff(workdir),
            reported_claims=reported_claims,
            tokens=tokens,
            uncached_tokens=uncached_tokens,
            cache_read_tokens=cache_read,
            token_split=split,
            context_tokens=context,
            wall_seconds=wall,
            agent_name=self.name,
            agent_version=self.version(),
            conversation_id=conv_id,
            response_text=clean_response,
            stopped_reason=stopped_reason,
            stopped_detail=stopped_detail,
        )
