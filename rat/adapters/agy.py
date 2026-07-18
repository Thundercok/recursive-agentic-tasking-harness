"""Headless adapter for Antigravity CLI (`agy -p --output-format json`)."""
from __future__ import annotations

import json
import logging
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
    billable_tokens_from_usage,
    cache_read_from_usage,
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
    except Exception:
        return raw_path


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

    ti = step_update.get("tool_info")
    params: dict = {}
    if isinstance(ti, dict):
        cand = ti.get("parameters") or ti.get("args") or ti.get("input") or ti
        if isinstance(cand, str):
            try:
                parsed = json.loads(cand)
                if isinstance(parsed, dict):
                    params = parsed
            except Exception:
                pass
        elif isinstance(cand, dict):
            params = cand
    if not params:
        for k in ("parameters", "args", "input"):
            v = step_update.get(k)
            if isinstance(v, dict):
                params = v
                break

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
    ti = step_update.get("tool_info")
    params: dict = {}
    if isinstance(ti, dict):
        cand = ti.get("parameters") or ti.get("args") or ti.get("input") or ti
        if isinstance(cand, str):
            try:
                parsed = json.loads(cand)
                if isinstance(parsed, dict):
                    params = parsed
            except Exception:
                pass
        elif isinstance(cand, dict):
            params = cand
    if not params:
        for k in ("parameters", "args", "input"):
            v = step_update.get(k)
            if isinstance(v, dict):
                params = v
                break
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
    ti = step_update.get("tool_info")
    params: dict = {}
    if isinstance(ti, dict):
        cand = ti.get("parameters") or ti.get("args") or ti.get("input") or ti
        if isinstance(cand, dict):
            params = cand
    if low == "update_focus":
        focus = str(params.get("focus") or "").strip()
        return "focus", focus, ""
    verb, raw_detail = summarize_tool_call(tool_name, step_update, workdir)
    t_sum = str(params.get("toolSummary") or "").strip()
    return verb, (t_sum or raw_detail), raw_detail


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
            raw_lines: list[str] = []
            streamed_parts: list[str] = []
            step_idx = 0
            model_calls = 0
            streamed_chars = 0
            live_exact_tokens: int | None = None
            calls_tokens = 0  # sum of every model call's context: what a long run really re-sends
            step_cache_read = 0
            saw_cache_field = False
            stopped_reason = ""
            stopped_detail = ""
            base_est = base_ctx_tokens if base_ctx_tokens > 0 else max(4_000, len(task) // 3 + 3_000)

            def _current_burn() -> tuple[int, bool]:
                if live_exact_tokens is not None:
                    return live_exact_tokens, True
                step_overhead = step_idx * max(3_500, base_est // 8)
                return base_est + step_overhead + (streamed_chars // 4), False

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
                        if has_cache_usage(_su_usage):
                            saw_cache_field = True
                            step_cache_read += cache_read_from_usage(_su_usage)
                    et = ev.get("event")
                    for container in (ev, ev.get("step_update")):
                        if isinstance(container, dict):
                            u = container.get("usage")
                            if isinstance(u, dict) and isinstance(u.get("total_tokens"), int) and u["total_tokens"] > 0:
                                live_exact_tokens = u["total_tokens"]

                    if et == "init" and isinstance(ev.get("conversation_id"), str):
                        conv_id = ev["conversation_id"]
                    elif et == "step_update":
                        su = ev.get("step_update") or {}
                        if isinstance(su, dict):
                            if su.get("step_type") == "agent_response" and isinstance(su.get("usage"), dict):
                                model_calls += 1
                                if model_calls == MODEL_CALL_WARN_AT:
                                    logging.getLogger(__name__).warning(
                                        "agy run reached %d model calls; long runs re-send context each call",
                                        model_calls,
                                    )
                            if su.get("step_type") == "agent_response" and isinstance(su.get("text_delta"), str):
                                delta = su["text_delta"]
                                streamed_parts.append(delta)
                                streamed_chars += len(delta)
                                if on_delta is not None:
                                    on_delta(delta)
                                if on_progress is not None:
                                    b_tok, b_ex = _current_burn()
                                    on_progress(b_tok, b_ex, step_idx)
                            elif su.get("step_type") == "tool":
                                st_state = str(su.get("state") or "ACTIVE").upper()
                                tname = su.get("tool_name")
                                if tname:
                                    if st_state == "ACTIVE":
                                        step_idx += 1
                                    b_tok, b_ex = _current_burn()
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
                                if context is None:
                                    context = context_from_usage(usage)
                                if has_cache_usage(usage):
                                    saw_cache_field = True
                                    cache_read = cache_read_from_usage(usage)
                            resp = res_obj.get("response")
                            if isinstance(resp, str) and resp.strip():
                                clean_response = resp.strip()
                                reported_claims = [x.strip() for x in resp.splitlines() if x.strip()]
                    if et == "step_update":
                        cap_note = turn_cap_hit(budget, max(_current_burn()[0], calls_tokens), model_calls)
                        if cap_note:
                            stopped_reason = "turn_cap"
                            stopped_detail = cap_note
                            logging.getLogger(__name__).info("agy run stopped: %s", cap_note)
                            terminate_process_group(proc)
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
            stdout_text = "".join(raw_lines)
            cancelled = bool(cancel_event and cancel_event.is_set())
            exit_code = 130 if cancelled else (proc.returncode or 0)
            if not stopped_reason:
                stopped_reason, stopped_detail = wall_time_stop(t0, budget, exit_code, cancelled)
            if not clean_response and streamed_parts:
                clean_response = "".join(streamed_parts).strip()
            if not reported_claims and clean_response:
                reported_claims = [x.strip() for x in clean_response.splitlines() if x.strip()]
            if cache_read == 0 and step_cache_read > 0:
                cache_read = step_cache_read
            if tokens is not None and (cache_read > 0 or saw_cache_field):
                uncached_tokens = max(0, tokens - cache_read)
            if tokens is None and calls_tokens > 0:
                # Stopped before agy's result (turn cap, cancel, timeout): count the model calls already made.
                tokens = calls_tokens
            wall = round(time.perf_counter() - t0, 3)
            return AgentResult(
                stdout=stdout_text,
                stderr=stderr_text,
                exit_code=exit_code,
                diff=capture_diff(workdir),
                reported_claims=reported_claims,
                tokens=tokens,
                uncached_tokens=uncached_tokens,
                cache_read_tokens=cache_read,
                context_tokens=context,
                wall_seconds=wall,
                agent_name=self.name,
                agent_version=self.version(),
                conversation_id=conv_id,
                response_text=clean_response,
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
            context_tokens=context,
            wall_seconds=wall,
            agent_name=self.name,
            agent_version=self.version(),
            conversation_id=conv_id,
            response_text=clean_response,
            stopped_reason=stopped_reason,
            stopped_detail=stopped_detail,
        )
