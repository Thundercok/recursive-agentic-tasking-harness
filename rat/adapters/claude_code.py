"""Headless & streaming adapter for Claude Code CLI (`claude -p --output-format stream-json`)."""
from __future__ import annotations

import json
import os
import queue
import shlex
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path

from rat import context_guard, lifeline
from rat.cost_backfill import result_cost, sane_cost
from rat.adapters.base import (
    check_prompt_fits,
    cli_version,
    AgentAdapter,
    AgentResult,
    Budget,
    ToolLoopGuard,
    TokenSplit,
    billable_tokens_from_usage,
    drain_stderr,
    token_split_from_usage,
    emit_tool_hook,
    line_diff_counts,
    normalize_tool_verb,
    start_cancel_watcher,
    terminate_process_group,
    tool_call_sig,
    tool_loop_limit,
    turn_cap_hit,
)
from rat.worktree import audit_new_untracked, capture_diff, list_untracked_files


def summarize_claude_tool_stats(tool_name: str, tool_input: dict, workdir: Path) -> tuple[str, str, int, int]:
    """Map Claude Code `tool_use` blocks into `(verb, detail, ins, dels)`."""
    t = tool_name.strip()
    low = t.lower()
    if low == "read":
        raw_p = str(tool_input.get("file_path") or tool_input.get("path") or "")
        return "read", _rel_path(raw_p, workdir), 0, 0
    if low in ("edit", "multiedit"):
        raw_p = str(tool_input.get("file_path") or tool_input.get("path") or "")
        ins = dels = 0
        if low == "edit":
            ins, dels = line_diff_counts(
                str(tool_input.get("old_string") or ""),
                str(tool_input.get("new_string") or ""),
            )
        else:
            edits = tool_input.get("edits")
            if isinstance(edits, list):
                for item in edits:
                    if isinstance(item, dict):
                        a, d = line_diff_counts(
                            str(item.get("old_string") or ""),
                            str(item.get("new_string") or ""),
                        )
                        ins += a
                        dels += d
        return "edit", _rel_path(raw_p, workdir), ins, dels
    if low == "write":
        raw_p = str(tool_input.get("file_path") or tool_input.get("path") or "")
        content = str(tool_input.get("content") or "")
        ins = len(content.splitlines()) if content else 0
        return "write", _rel_path(raw_p, workdir), ins, 0
    if low == "bash":
        cmd = (str(tool_input.get("command") or "").strip().splitlines() or [""])[0]
        return "run", cmd[:56], 0, 0
    if low in ("grep", "glob"):
        pat = str(tool_input.get("pattern") or "")
        return "search", pat[:48], 0, 0
    if low in ("agent", "task"):
        who = str(tool_input.get("subagent_type") or "agent")
        what = str(tool_input.get("description") or "").strip()
        return "delegate", (f"{who}: {what}"[:56] if what else who), 0, 0
    return normalize_tool_verb(low), "", 0, 0


def summarize_claude_tool(tool_name: str, tool_input: dict, workdir: Path) -> tuple[str, str]:
    """Map Claude Code `tool_use` blocks into concise `(verb, detail)` pairs."""
    verb, detail, _, _ = summarize_claude_tool_stats(tool_name, tool_input, workdir)
    return verb, detail


def _rel_path(raw_p: str, workdir: Path) -> str:
    if not raw_p:
        return ""
    try:
        p = Path(raw_p)
        if p.is_absolute() and p.is_relative_to(workdir.resolve()):
            return str(p.relative_to(workdir.resolve()))
        return raw_p
    except (OSError, ValueError, TypeError):
        return raw_p


_tool_call_sig = tool_call_sig
# Tools that are meant to be called again with the same input while something runs (a background shell or task):
# repeating them is waiting, not looping.
_POLLING_TOOLS = frozenset({"BashOutput", "TaskOutput", "AgentOutputTool"})


def _claude_loop_limit() -> int:
    """Max consecutive identical tool calls before stopping (0 disables)."""
    return tool_loop_limit("RAT_CLAUDE_LOOP_LIMIT")


def _format_untracked_audit(
    new_files: list[str],
    trash_files: list[str],
    limit: int = 12,
) -> tuple[str, list[dict]]:
    """Format a post-turn warning note and structured trace entry for newly created untracked files."""
    if not new_files:
        return "", []
    shown = trash_files if trash_files else new_files
    label = "new untracked files (suspect trash)" if trash_files else "new untracked files"
    head = ", ".join(shown[:limit])
    more = f" (+{len(shown) - limit} more)" if len(shown) > limit else ""
    note = f"[rat audit] {label}: {head}{more}"
    trace = [{"tool": "rat_audit", "new_untracked": new_files, "suspect_trash": trash_files}]
    return note, trace


def _save_claude_limits(ev: dict) -> None:
    """Cache Claude limits from a stream `rate_limit_event` or a legacy result's `rate_limits`."""
    try:
        from rat.config import load_config
        from rat.quota_store import claude_usage_from_event, save_claude_usage_file

        snap = claude_usage_from_event(ev)
        if snap:
            save_claude_usage_file(load_config().claude_limits_file, snap)
    except (OSError, ValueError, TypeError):
        pass



class _ModelCalls:
    """Usage of every model call in one Claude run, summed.

    A streamed message repeats its usage on each content block, so calls are keyed by message id and counted once.
    A message with no id counts once per event (assumed: the CLI always sends ids).
    """

    def __init__(self) -> None:
        self.past_cap = False  # a possible answer crossed the turn cap (`_cap_note`)
        self._usage: dict[str, int] = {}
        self._billable: dict[str, int] = {}
        self._split: dict[str, TokenSplit] = {}
        self._unmetered: set[str] = set()
        self._anon = 0
        self._open: dict[object, str] = {}  # the message now streaming, per chat (a helper has its own)
        self._first: dict[str, dict] = {}  # each message's usage as it began
        self._ended: set[str] = set()

    def observe(self, msg: object) -> None:
        mid = msg.get("id") if isinstance(msg, dict) else None
        if isinstance(mid, str) and mid:
            key = mid
        else:
            key = f"anon-{self._anon}"
            self._anon += 1
        usage = msg.get("usage") if isinstance(msg, dict) else None
        if key in self._ended:
            return
        if isinstance(usage, dict):
            self._first[key] = usage
        self._note(key, usage)

    def observe_stream(self, ev: dict) -> dict:
        """A message's usage at its start says an output of a few tokens; the real one comes with its last delta.
        Returns the inner event."""
        inner = ev.get("event")
        if not isinstance(inner, dict):
            return {}
        chat = ev.get("parent_tool_use_id")
        if inner.get("type") == "message_start":
            mid = (inner.get("message") or {}).get("id")
            self._open[chat] = mid if isinstance(mid, str) else ""
        elif inner.get("type") == "message_delta" and isinstance(inner.get("usage"), dict):
            if (mid := self._open.get(chat)) and mid in self._first:
                self._ended.add(mid)
                self._note(mid, {**self._first[mid], **inner["usage"]})
        return inner

    def _note(self, key: str, usage: object) -> None:
        if isinstance(usage, dict):
            self._unmetered.discard(key)
            self._usage[key] = _context_size(usage)[0] or 0
            self._billable[key] = billable_tokens_from_usage(usage) or 0
            split = token_split_from_usage(usage)
            if split is not None:
                self._split[key] = split
        elif key not in self._usage:
            self._unmetered.add(key)

    @property
    def split(self) -> TokenSplit | None:
        """Input, output, cache-write and cache-read tokens of every call, summed; None when no call reported usage."""
        return sum(self._split.values(), TokenSplit()) if self._split else None

    @property
    def total(self) -> int | None:
        return sum(self._usage.values()) if self._usage else None

    @property
    def billable(self) -> int | None:
        """Uncached-equivalent burn (cache reads at 0.1x): what the turn cap measures, as on the agy lane.

        Claude Code resends ~25k tokens of system prompt and tools as cache reads on every call; counting them in full
        stopped routine turns after ~5 tool calls."""
        return sum(self._billable.values()) if self._billable else None

    @property
    def first(self) -> int:
        """What the first call cost, by the same measure."""
        return next(iter(self._billable.values()), 0)

    @property
    def unmetered(self) -> int:
        return len(self._unmetered)

    @property
    def count(self) -> int:
        return len(set(self._usage) | self._unmetered)


def _context_size(usage: object) -> tuple[int | None, int]:
    """(context tokens, cache-read tokens) from a Claude usage dict.

    Counts cached input too: Claude Code resends system prompt, tools and the whole resumed chat on every call, mostly
    as cache reads. input+output alone reads ~3k on a 200k-token chat.
    """
    if not isinstance(usage, dict):
        return None, 0

    def _n(k: str) -> int:
        v = usage.get(k)
        return v if isinstance(v, int) and v > 0 else 0

    c_read = _n("cache_read_input_tokens")
    total = _n("input_tokens") + _n("cache_creation_input_tokens") + c_read + _n("output_tokens")
    return (total or None), c_read


def _mcp_args(workdir: Path) -> list[str]:
    """Load only the project's own MCP servers (RAT_CLAUDE_MCP=1: load all of the user's).

    The user's connectors and plugins (Gmail, Drive, bio-research...) cost ~9.4k tokens on every call
    (measured 35.6k vs 26.2k base context) and a coding turn in RAT almost never uses them.
    """
    if os.environ.get("RAT_CLAUDE_MCP") == "1":
        return []
    args = ["--strict-mcp-config"]
    proj = workdir / ".mcp.json"
    if proj.is_file():
        args.extend(["--mcp-config", str(proj)])
    return args


# Claude Code's tools that no turn of RAT called in 2,075 runs: artifacts, schedules, worktrees (RAT makes its own), notebooks,
# notifications. Their definitions go along on every call.
UNUSED_TOOLS = ("Artifact", "ArtifactComments", "ArtifactData", "CronCreate", "CronDelete", "CronList", "DesignSync", "EnterWorktree",
                "ExitWorktree", "ListAgents", "McpTaskCheck", "NotebookEdit", "PushNotification", "RemoteTrigger", "ReportFindings",
                "SendMessage")


def _tool_args() -> list[str]:
    """`--disallowedTools` with the tools that turns never use (RAT_CLAUDE_TOOLS=all: keep them).

    Measured on Sonnet: a new thread starts with 12.1k tokens instead of 30.4k. `--tools` with a list of the used ones left
    15.0k: without ToolSearch every tool on it is sent in full. The list is the same in every mode, since another one makes
    the cached thread worthless.
    """
    if os.environ.get("RAT_CLAUDE_TOOLS") == "all" or os.environ.get("RAT_CLAUDE_USER") == "1":
        return []
    return ["--disallowedTools", ",".join(UNUSED_TOOLS)]


EXPLORE_HINT = (
    "Send every look-up you can already name in one message: several Read/Grep/Glob calls at once, "
    "or one Bash command. Read only the lines you need."
)


def _settings_args() -> list[str]:
    """Skip user-level settings but keep the user's CLAUDE.md (RAT_CLAUDE_USER=1: load everything).

    User plugins and their session-start text cost ~10k tokens on every call (measured 27.0k vs 16.6k base context).
    Project and local settings still load, so rules granted with /allow keep working.
    """
    if os.environ.get("RAT_CLAUDE_USER") == "1":
        return []
    args = ["--setting-sources", "project,local"]
    home = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude").expanduser()
    try:
        rules = (home / "CLAUDE.md").read_text(encoding="utf-8").strip()
    except (OSError, UnicodeDecodeError):
        rules = ""
    if os.environ.get("RAT_EXPLORE_HINT", "1") != "0":
        rules = f"{rules}\n\n{EXPLORE_HINT}".strip()
    if rules:
        args.extend(["--append-system-prompt", rules])
    return args


def _guard_settings_args() -> list[str]:
    """`--settings` with the hook that blocks whole-file reads of big files (`rat.context_guard`)."""
    if os.environ.get("RAT_CLAUDE_USER") == "1":
        return []
    from rat.config import load_config
    from rat.jsonio import atomic_write_json, read_json_dict

    # By path and isolated (-I): with `-m`, the project's folder would come first on sys.path.
    command = shlex.join([sys.executable, "-I", "-S", os.path.abspath(context_guard.__file__)])
    hook = {"matcher": "Read|Bash", "hooks": [{"type": "command", "command": command}]}
    settings = {"hooks": {"PreToolUse": [hook]}}
    path = load_config().state_dir / "claude_guard.json"
    try:
        if read_json_dict(path) != settings:
            atomic_write_json(path, settings)
    except OSError:
        return []  # no guard is better than no turn
    return ["--settings", str(path)]


# Cheap helpers the pinned Claude model may hand work to (Claude Code subagents). They draw from the same Claude limit,
# but Haiku costs a fraction of Sonnet/Opus per token, and their reading stays out of the main chat's context.
HELPER_MODEL = "haiku"
HELPER_AGENTS: dict[str, dict] = {
    "scout": {
        "description": (
            "Cheap, fast code finder. Use proactively when you need to locate code, read several files, or answer "
            "'where/how is X done' before editing. Returns file:line pointers and short excerpts, not whole files."
        ),
        "prompt": (
            "You locate code for a senior engineer. Search with Grep/Glob, read only what is needed, and reply with a "
            "short list of file:line pointers, each with one line on what is there. Quote at most a few lines per "
            "hit. Do not edit files. Do not guess: say what you could not find."
        ),
        "tools": ["Read", "Grep", "Glob"],
        "model": HELPER_MODEL,
    },
    "runner": {
        "description": (
            "Cheap command runner. Use proactively to run tests, builds, linters or long commands whose output is "
            "large. Returns pass/fail and only the failing parts, so the log stays out of your context."
        ),
        "prompt": (
            "You run the commands you are given and report results. Reply with: the command, exit code, counts "
            "(passed/failed), and for each failure the test or file:line and the key error lines verbatim. Do not "
            "fix anything and do not edit files. Never summarize an error message in your own words."
        ),
        "tools": ["Bash", "Read", "Grep"],
        "model": HELPER_MODEL,
    },
}


def _helper_args(model: str | None) -> list[str]:
    """`--agents` with the cheap helpers, only with RAT_CLAUDE_HELPERS=1; a Haiku main model needs none."""
    if os.environ.get("RAT_CLAUDE_HELPERS") != "1":
        return []
    if model and "haiku" in model.lower():
        return []
    return ["--agents", json.dumps(HELPER_AGENTS)]


def _only_text(content: object) -> bool:
    return isinstance(content, list) and any(isinstance(b, dict) and b.get("type") == "text" for b in content) and all(
        isinstance(b, dict) and b.get("type") in ("text", "thinking") for b in content)


def _cap_note(budget: Budget, calls, content: object) -> str:
    """`turn_cap_hit`, but the first text past the cap gets through: it may be the answer, with only `result` to come.
    A tool call after it stops the run."""
    note = turn_cap_hit(budget, calls.billable or 0, calls.count, calls.first)
    if note and not calls.past_cap and _only_text(content):
        calls.past_cap = True
        return ""
    return note


def _start_paragraph(event, parts: list[str], on_delta):
    """Text after a tool call is a new paragraph; joined as is, it read "tests pass.Now the docs". Returns `event`."""
    if isinstance(event, dict) and event.get("type") == "content_block_start":
        if (event.get("content_block") or {}).get("type") == "text" and parts and not parts[-1].endswith("\n"):
            parts.append("\n\n")
            if on_delta is not None:
                on_delta("\n\n")
    return event


class ClaudeCodeAdapter(AgentAdapter):
    stateful = True
    supports_live_steer = True
    name = "claude_code"

    def __init__(
        self,
        binary: str = "claude",
        model: str | None = None,
        effort: str | None = None,
        mode: str = "build",
        conversation_id: str | None = None,
        persist_session: bool = False,
        lean_mode: bool = True,
    ) -> None:
        self.binary = binary
        self.model = model
        self.effort = effort
        self.mode = mode
        self.conversation_id = conversation_id
        self.persist_session = persist_session
        self.lean_mode = lean_mode
        self.fork_session = False  # with conversation_id: start a new session from a copy of that one

    def _resolve_bin(self) -> str:
        resolved = shutil.which(self.binary)
        if not resolved:
            raise FileNotFoundError(f"Claude Code CLI `{self.binary}` not found on PATH.")
        return resolved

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
        steer_queue: queue.Queue[str] | None = None,
    ) -> AgentResult:
        exe = self._resolve_bin()
        live_stream_input = (
            steer_queue is not None
            and os.environ.get("RAT_CLAUDE_STREAM_INPUT", "1") != "0"
        )
        streaming = live_stream_input or on_delta is not None or on_tool is not None or on_step is not None
        cmd = [exe, "-p"]
        if self.lean_mode:
            cmd.append("--disable-slash-commands")
            cmd.extend(_mcp_args(workdir))
            cmd.extend(_tool_args() + _settings_args())
            cmd.extend(_guard_settings_args())
        if streaming:
            if live_stream_input:
                cmd.extend(["--input-format", "stream-json"])
            cmd.extend(["--output-format", "stream-json", "--verbose", "--include-partial-messages"])
        else:
            cmd.extend(["--output-format", "json"])

        conv_id: str | None = self.conversation_id
        if self.conversation_id:
            cmd.extend(["--resume", self.conversation_id])
            if self.fork_session:
                cmd.append("--fork-session")  # the copy gets its own id, reported in the result's session_id
        elif self.persist_session:
            conv_id = str(uuid.uuid4())
            cmd.extend(["--session-id", conv_id])
        else:
            cmd.append("--no-session-persistence")
        unsaved = "--no-session-persistence" in cmd  # claude reports a session_id it never saved: not resumable

        m_low = (self.mode or "build").strip().lower()
        if m_low in ("plan", "ask", "architect"):
            cmd.extend(["--permission-mode", "plan"])
        else:
            cmd.extend(["--permission-mode", "auto"])

        if self.model:
            cmd.extend(["--model", self.model])
        if self.effort:
            cmd.extend(["--effort", self.effort])
        cmd.extend(_helper_args(self.model))
        if not live_stream_input:
            check_prompt_fits(task, "claude")
            cmd.extend(["--", task])  # a task starting with '-' is the prompt, not an option

        t0 = time.perf_counter()
        stopped_reason = stopped_detail = ""
        tokens: int | None = None
        cost_usd: float | None = None
        cache_read = 0
        context: int | None = None  # only from a per-call usage; the run total is not a context size
        calls = _ModelCalls()  # every model call's usage, summed into total_tokens
        total_tokens: int | None = None
        split: TokenSplit | None = None  # the run's tokens by kind
        reported_claims: list[str] = []
        cli_error = False  # the result event says the CLI itself failed (usage limit, auth, API error)
        clean_response = ""
        untracked_before = list_untracked_files(workdir)

        if streaming:
            raw_lines: list[str] = []
            streamed_parts: list[str] = []
            assistant_fallback_parts: list[str] = []
            step_idx = 0
            streamed_chars = 0
            loop_guard = ToolLoopGuard(_claude_loop_limit())
            base_est = base_ctx_tokens if base_ctx_tokens > 0 else max(4_000, len(task) // 3 + 3_000)

            proc = lifeline.popen(
                cmd,
                cwd=str(workdir),
                stdin=subprocess.PIPE if live_stream_input else subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
                start_new_session=True,
            )
            stderr_so_far = drain_stderr(proc)
            stop_watch = start_cancel_watcher(proc, cancel_event, budget.max_seconds)
            stop_steer = threading.Event()
            if live_stream_input and proc.stdin is not None:
                def _write_user_json(msg_text: str) -> None:
                    assert proc.stdin is not None
                    payload = json.dumps(
                        {"type": "user", "message": {"role": "user", "content": msg_text}},
                        ensure_ascii=False,
                    )
                    proc.stdin.write(payload + "\n")
                    proc.stdin.flush()

                try:
                    _write_user_json(task)
                except OSError:
                    stop_steer.set()

                def _feed_steer() -> None:
                    assert steer_queue is not None
                    while not stop_steer.is_set() and proc.poll() is None:
                        if cancel_event is not None and cancel_event.is_set():
                            break
                        try:
                            msg_text = steer_queue.get(timeout=0.05)
                        except queue.Empty:
                            continue
                        if not msg_text:
                            continue
                        try:
                            _write_user_json(msg_text)
                        except OSError:
                            break

                threading.Thread(target=_feed_steer, daemon=True).start()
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

                    if isinstance(ev.get("session_id"), str) and ev["session_id"]:
                        conv_id = ev["session_id"]

                    et = ev.get("type")
                    if et == "stream_event":
                        inner = _start_paragraph(calls.observe_stream(ev), streamed_parts, on_delta)
                        if isinstance(inner, dict) and inner.get("type") == "content_block_delta":
                            d = inner.get("delta") or {}
                            if isinstance(d, dict) and d.get("type") == "text_delta" and isinstance(d.get("text"), str):
                                delta = d["text"]
                                streamed_parts.append(delta)
                                streamed_chars += len(delta)
                                if on_delta is not None:
                                    on_delta(delta)
                                if on_progress is not None:
                                    on_progress(base_est + (streamed_chars // 4), False, step_idx)

                    elif et == "assistant":
                        msg = ev.get("message") or {}
                        calls.observe(msg)
                        if isinstance(msg, dict) and isinstance(msg.get("usage"), dict):
                            # Last API call = the real context window now (system, tools, history, cached or not).
                            c_tok, c_read = _context_size(msg["usage"])
                            if c_tok:
                                tokens, cache_read = c_tok, c_read
                                context = c_tok
                        content = msg.get("content") if isinstance(msg, dict) else None
                        cap_note = _cap_note(budget, calls, content)
                        if cap_note:
                            stopped_reason, stopped_detail = "turn_cap", cap_note
                            terminate_process_group(proc)
                            break
                        if isinstance(content, list):
                            for blk in content:
                                if not isinstance(blk, dict):
                                    continue
                                bt = blk.get("type")
                                if bt == "tool_use":
                                    if on_step is not None and step_idx > 0:
                                        on_step(step_idx, "", "", "", "DONE", base_est, False, time.perf_counter() - t0)
                                    step_idx += 1
                                    tname = str(blk.get("name") or "tool")
                                    tin = blk.get("input") if isinstance(blk.get("input"), dict) else {}
                                    loop_detail = loop_guard.observe(tname, tin)
                                    if tname in _POLLING_TOOLS:
                                        loop_detail = ""
                                    if loop_detail:
                                        stopped_reason = "loop_guard"
                                        stopped_detail = loop_detail
                                        terminate_process_group(proc)
                                        break
                                    verb, detail, ins_n, dels_n = summarize_claude_tool_stats(tname, tin, workdir)
                                    h_sum = str(tin.get("description") or "").strip() or detail
                                    el = time.perf_counter() - t0
                                    est_tok = base_est + (step_idx * 3_500) + (streamed_chars // 4)
                                    if on_progress is not None:
                                        on_progress(est_tok, False, step_idx)
                                    emit_tool_hook(on_tool, step_idx, verb, detail, est_tok, False, el, ins_n, dels_n)
                                    if on_step is not None:
                                        on_step(step_idx, verb, h_sum, detail, "ACTIVE", est_tok, False, el)
                                elif bt == "text" and isinstance(blk.get("text"), str):
                                    assistant_fallback_parts.append(blk["text"])
                        if stopped_reason == "loop_guard":
                            break

                    elif et == "rate_limit_event":
                        _save_claude_limits(ev)

                    elif et == "result":
                        _save_claude_limits(ev)
                        cost_usd = sane_cost(result_cost(ev))  # per-run; total_cost_usd would count earlier turns of a live session
                        if tokens is None:  # no per-call usage seen: fall back to the run total
                            tokens, cache_read = _context_size(ev.get("usage"))
                        if calls.total is None:
                            total_tokens = _context_size(ev.get("usage"))[0]
                            split = token_split_from_usage(ev.get("usage"))
                        res_txt = ev.get("result")
                        if isinstance(res_txt, str) and res_txt.strip():
                            clean_response = res_txt.strip()
                        cli_error = cli_error or ev.get("is_error") is True
                        if live_stream_input:
                            stop_steer.set()
                            if proc.stdin is not None:
                                try:
                                    proc.stdin.close()
                                except OSError:
                                    pass

                proc.wait(timeout=budget.max_seconds)
            except subprocess.TimeoutExpired:
                terminate_process_group(proc)
                proc.wait()
                stopped_reason, stopped_detail = "turn_cap", f"wall time {budget.max_seconds}s"
            except KeyboardInterrupt:
                terminate_process_group(proc)
                proc.wait()
                raise
            finally:
                stop_steer.set()
                if live_stream_input and proc.stdin is not None:
                    try:
                        proc.stdin.close()
                    except OSError:
                        pass
                stop_watch.set()
                lifeline.release(proc)

            stdout_str = "".join(raw_lines)
            stderr_str = stderr_so_far()
            cancelled = bool(cancel_event and cancel_event.is_set())
            exit_code = 130 if cancelled else (proc.returncode or 0)
            # the cancel watcher kills the group at the wall limit, so the wait above never times out
            if not stopped_reason and not cancelled and exit_code != 0 and time.perf_counter() - t0 >= budget.max_seconds:
                stopped_reason, stopped_detail = "turn_cap", f"wall time {budget.max_seconds}s"
            if not clean_response:
                if streamed_parts:
                    clean_response = "".join(streamed_parts).strip()
                elif assistant_fallback_parts:
                    clean_response = "\n".join(assistant_fallback_parts).strip()
            if clean_response and not cli_error:  # the CLI's own error text is not the agent's report
                reported_claims = [ln.strip() for ln in clean_response.splitlines() if ln.strip()]
            wall = round(time.perf_counter() - t0, 3)
            new_untracked, trash_files = audit_new_untracked(untracked_before, list_untracked_files(workdir))
            audit_note, audit_trace = _format_untracked_audit(new_untracked, trash_files)
            if audit_note:
                stderr_str = f"{stderr_str.rstrip()}\n{audit_note}".lstrip()
            return AgentResult(
                stdout=stdout_str,
                stderr=stderr_str,
                exit_code=exit_code,
                diff=capture_diff(workdir),
                reported_claims=reported_claims,
                tokens=tokens,
                total_tokens=calls.total if calls.total is not None else total_tokens,
                token_split=calls.split or split,
                unmetered_calls=calls.unmetered,
                cost_usd=cost_usd,
                cache_read_tokens=cache_read,
                context_tokens=context,
                wall_seconds=wall,
                agent_name=self.name,
                stopped_reason=stopped_reason,
                stopped_detail=stopped_detail,
                agent_version=self.version(),
                conversation_id=None if unsaved else conv_id,
                response_text=clean_response,
                tool_trace=audit_trace,
            )

        proc_s = lifeline.popen(
            cmd,
            cwd=str(workdir),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
        )
        stop_watch = start_cancel_watcher(proc_s, cancel_event)
        try:
            stdout_str, stderr_str = proc_s.communicate(timeout=budget.max_seconds)
        except subprocess.TimeoutExpired:
            terminate_process_group(proc_s)
            stdout_str, stderr_str = proc_s.communicate()
            stopped_reason, stopped_detail = "turn_cap", f"wall time {budget.max_seconds}s"
        except KeyboardInterrupt:
            terminate_process_group(proc_s)
            proc_s.wait()
            raise
        finally:
            stop_watch.set()
            lifeline.release(proc_s)
        wall = round(time.perf_counter() - t0, 3)
        cancelled = bool(cancel_event and cancel_event.is_set())
        exit_code = 130 if cancelled else (proc_s.returncode or 0)

        json_cost: float | None = None
        try:
            payload = json.loads(stdout_str)
            if isinstance(payload, dict):
                if isinstance(payload.get("session_id"), str) and payload["session_id"]:
                    conv_id = payload["session_id"]
                _save_claude_limits(payload)
                # json mode only reports the run total: an upper bound on the context after several calls.
                tokens, cache_read = _context_size(payload.get("usage"))
                split = token_split_from_usage(payload.get("usage"))
                per_run = result_cost(payload)
                if per_run is None and isinstance(payload.get("total_cost_usd"), (int, float)):
                    per_run = float(payload["total_cost_usd"])  # one process, one run: the total is this run's
                json_cost = sane_cost(per_run)
                result_text = payload.get("result")
                if isinstance(result_text, str) and result_text.strip():
                    clean_response = result_text.strip()
                    if payload.get("is_error") is not True:  # the CLI's own error text is not the agent's report
                        reported_claims = [ln.strip() for ln in result_text.splitlines() if ln.strip()]
        except json.JSONDecodeError:
            pass

        new_untracked, trash_files = audit_new_untracked(untracked_before, list_untracked_files(workdir))
        audit_note, audit_trace = _format_untracked_audit(new_untracked, trash_files)
        if audit_note:
            stderr_str = f"{stderr_str.rstrip()}\n{audit_note}".lstrip()
        return AgentResult(
            stdout=stdout_str,
            stderr=stderr_str,
            exit_code=exit_code,
            diff=capture_diff(workdir),
            reported_claims=reported_claims,
            tokens=tokens,
            total_tokens=tokens,  # json mode reports only the run total
            token_split=split,
            cost_usd=json_cost,
            cache_read_tokens=cache_read,
            context_tokens=context,
            wall_seconds=wall,
            agent_name=self.name,
            stopped_reason=stopped_reason,
            stopped_detail=stopped_detail,
            agent_version=self.version(),
            conversation_id=None if unsaved else conv_id,
            response_text=clean_response,
            tool_trace=audit_trace,
        )
