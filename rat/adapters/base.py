"""Base interface for headless coding-agent adapters."""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
import difflib
import json
import os
from pathlib import Path
import signal
import subprocess
import threading
import time
from typing import Any, Callable


def terminate_process_group(proc: subprocess.Popen) -> None:
    """Terminate `proc` and its entire child process group (POSIX safe)."""
    if proc.poll() is not None:
        return
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except (OSError, ProcessLookupError):
        try:
            proc.terminate()
        except (OSError, ProcessLookupError):
            return
    deadline = time.monotonic() + 0.25
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            return
        time.sleep(0.02)
    if proc.poll() is None:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except (OSError, ProcessLookupError):
            try:
                proc.kill()
            except (OSError, ProcessLookupError):
                pass


def start_cancel_watcher(
    proc: subprocess.Popen,
    cancel_event: threading.Event | None,
    max_seconds: float | None = None,
) -> threading.Event:
    """Watch `cancel_event` and kill `proc`'s process group immediately when set.

    With `max_seconds`, also kill it once that much time has passed: a streaming
    reader blocks on stdout, so a timeout on the wait after the loop never fires
    while the agent keeps the pipe open."""
    stop_watch = threading.Event()
    if cancel_event is None and max_seconds is None:
        return stop_watch
    if cancel_event is not None and cancel_event.is_set():
        terminate_process_group(proc)
        return stop_watch
    deadline = None if max_seconds is None else time.monotonic() + max(0.0, float(max_seconds))

    def _watch() -> None:
        while not stop_watch.wait(0.05):
            if (cancel_event is not None and cancel_event.is_set()) or (
                deadline is not None and time.monotonic() >= deadline
            ):
                terminate_process_group(proc)
                return

    threading.Thread(target=_watch, daemon=True).start()
    return stop_watch


def drain_stderr(proc: subprocess.Popen, keep: int | None = None) -> Callable[[], str]:
    """Read `proc.stderr` on a thread while stdout streams, so a CLI that writes a lot to stderr cannot fill the pipe
    and stall the turn. Returns a function that gives what was read; `keep` caps it to the last `keep` characters.
    Once the process has ended it waits briefly for the reader to finish; while it runs it returns what is read so far."""
    parts: list[str] = []
    size = 0
    if proc.stderr is None:
        return lambda: ""

    def _read() -> None:
        nonlocal size
        for chunk in iter(proc.stderr.readline, ""):
            parts.append(chunk)
            size += len(chunk)
            if keep is not None and size > 2 * keep:
                tail = "".join(parts)[-keep:]
                parts[:] = [tail]
                size = len(tail)

    reader = threading.Thread(target=_read, daemon=True)
    reader.start()

    def _get() -> str:
        if proc.poll() is not None:
            reader.join(timeout=2.0)
        text = "".join(parts)
        return text[-keep:] if keep is not None else text

    return _get


DEFAULT_MAX_TOKENS = 16000  # the one run budget; engine and CLI use the default


@dataclass(frozen=True)
class Budget:
    max_steps: int = 10
    max_seconds: float = 300.0
    max_tokens: int = DEFAULT_MAX_TOKENS
    # Live per-turn caps (model ladder). None: no cap. Enforced by lanes that stream usage (agy); a hit stops the run.
    turn_token_cap: int | None = None
    max_model_calls: int | None = None


_VERB_MAP: dict[str, str] = {
    "bash": "run",
    "shell": "run",
    "exec": "run",
    "execute_command": "run",
    "run_command": "run",
    "manage_task": "run",
    "read": "read",
    "read_file": "read",
    "view_file": "read",
    "read_resource": "read",
    "list_dir": "read",
    "find_by_name": "read",
    "cat": "read",
    "edit": "edit",
    "multiedit": "edit",
    "edit_file": "edit",
    "replace_file_content": "edit",
    "replace_with_file_content": "edit",
    "multi_replace_file_content": "edit",
    "delete_file": "edit",
    "write": "write",
    "write_file": "write",
    "write_to_file": "write",
    "create_file": "write",
    "grep": "search",
    "grep_search": "search",
    "glob": "search",
    "codebase_search": "search",
    "search_web": "search",
    "search": "search",
    "update_steps": "plan",
    "plan": "plan",
    "agent": "delegate",
    "task": "delegate",
    "invoke_subagent": "delegate",
    "run_workflow": "delegate",
    "delegate": "delegate",
}


def normalize_tool_verb(verb: str) -> str:
    """Map adapter-specific tool names/verbs to one canonical RAT verb."""
    raw = (verb or "").strip().lower()
    if not raw:
        return "run"
    if raw in _VERB_MAP:
        return _VERB_MAP[raw]
    return raw.replace("_", " ")


def line_diff_counts(old_text: str, new_text: str) -> tuple[int, int]:
    """Return `(inserted_lines, deleted_lines)` between two snippets for live edit stats."""
    old_lines = old_text.splitlines() if old_text else []
    new_lines = new_text.splitlines() if new_text else []
    if not old_lines and not new_lines:
        return 0, 0
    if not old_lines:
        return len(new_lines), 0
    if not new_lines:
        return 0, len(old_lines)
    ins = 0
    dels = 0
    sm = difflib.SequenceMatcher(None, old_lines, new_lines, autojunk=False)
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag in ("replace", "insert"):
            ins += j2 - j1
        if tag in ("replace", "delete"):
            dels += i2 - i1
    return ins, dels


def emit_tool_hook(
    on_tool,
    step: int,
    verb: str,
    detail: str,
    tokens: int,
    exact: bool,
    elapsed: float,
    ins: int = 0,
    dels: int = 0,
) -> None:
    """Invoke `on_tool` while remaining compatible with legacy 6-argument test hooks."""
    if on_tool is None:
        return
    if ins or dels:
        try:
            on_tool(step, verb, detail, tokens, exact, elapsed, ins=ins, dels=dels)
            return
        except TypeError:
            pass
    on_tool(step, verb, detail, tokens, exact, elapsed)


def context_from_usage(usage: object) -> int | None:
    """Context size of one model call from its usage dict (Claude or agy key names); None if absent."""
    if not isinstance(usage, dict):
        return None

    def _n(k: str) -> int:
        v = usage.get(k)
        return v if isinstance(v, int) and v > 0 else 0

    total = (
        _n("input_tokens") + _n("cache_creation_input_tokens") + _n("cache_read_input_tokens")
        + _n("cache_read_tokens") + _n("output_tokens")
    )
    return total or None


@dataclass(frozen=True)
class TokenSplit:
    """Tokens of one run by kind, summed over its model calls: uncached input, output, cache writes, cache reads."""
    input: int = 0
    output: int = 0
    cache_write: int = 0
    cache_read: int = 0

    def __add__(self, other: TokenSplit) -> TokenSplit:
        return TokenSplit(self.input + other.input, self.output + other.output,
                          self.cache_write + other.cache_write, self.cache_read + other.cache_read)


def token_split_from_usage(usage: object) -> TokenSplit | None:
    """The split of one usage dict (Claude or agy key names); None when it reports no token count at all."""
    if not isinstance(usage, dict):
        return None

    def _n(k: str) -> int:
        v = usage.get(k)
        return v if isinstance(v, int) and v > 0 else 0

    keys = ("input_tokens", "output_tokens", "cache_creation_input_tokens", *_CACHE_READ_KEYS)
    if not any(isinstance(usage.get(k), int) for k in keys):
        return None
    return TokenSplit(_n("input_tokens"), _n("output_tokens"), _n("cache_creation_input_tokens"),
                      cache_read_from_usage(usage))


_CACHE_READ_KEYS: tuple[str, ...] = ("cache_read_tokens", "cache_read_input_tokens", "cached_tokens")
CACHE_READ_WEIGHT: float = 0.10


def has_cache_usage(usage: object) -> bool:
    """True when `usage` explicitly reports a cache-read field (even if 0)."""
    return isinstance(usage, dict) and any(isinstance(usage.get(k), int) for k in _CACHE_READ_KEYS)


def cache_read_from_usage(usage: object) -> int:
    """Cache-read tokens reported by a usage dict (Claude or agy key names), or 0."""
    if not isinstance(usage, dict):
        return 0
    for k in _CACHE_READ_KEYS:
        v = usage.get(k)
        if isinstance(v, int) and v > 0:
            return v
    return 0


def billable_tokens_from_usage(usage: object, *, cache_weight: float = CACHE_READ_WEIGHT) -> int | None:
    """Uncached-equivalent burn of one model call: uncached + cache_weight * cache_read."""
    if not isinstance(usage, dict):
        return None

    def _n(k: str) -> int:
        v = usage.get(k)
        return v if isinstance(v, int) and v > 0 else 0

    uncached = _n("input_tokens") + _n("cache_creation_input_tokens") + _n("output_tokens")
    cached = cache_read_from_usage(usage)
    total = uncached + int(round(cached * cache_weight))
    return total or None


# Linux refuses one command-line argument over 128 KiB (MAX_ARG_STRLEN) with "Argument list too long"; macOS caps all
# arguments and the environment together near 1 MiB. Lanes that take the prompt as an argument check it first.
ARG_PROMPT_LIMIT = 120_000


def check_prompt_fits(task: str, lane: str) -> None:
    """Refuse a prompt too big for the CLI's command line with what to do, instead of the OS's E2BIG error."""
    n = len(task.encode("utf-8", "surrogateescape"))
    if n > ARG_PROMPT_LIMIT:
        raise RuntimeError(
            f"the prompt is {n // 1024} KB, more than the {ARG_PROMPT_LIMIT // 1024} KB the {lane} CLI can take on "
            "its command line: attach fewer or smaller files (@file), or /trim or /handoff a long chat"
        )


def wall_time_stop(t0: float, budget: "Budget", exit_code: int, cancelled: bool) -> tuple[str, str]:
    """`("turn_cap", detail)` when a run that failed was cut off at the budget's wall limit, else `("", "")`.

    The cancel watcher kills a run at `max_seconds`; that is a pause at the cap, not a wrong answer."""
    if not cancelled and exit_code != 0 and time.perf_counter() - t0 >= budget.max_seconds:
        return "turn_cap", f"wall time {budget.max_seconds}s"
    return "", ""


CAP_ROOM = 20_000  # tokens a run may spend after its first call, however much that one cost


def turn_cap_hit(budget: "Budget", burn_tokens: int, model_calls: int, first_call: int = 0) -> str:
    """Why a live run should stop under `budget`'s turn caps, or "" to keep going. `first_call`: what the first model
    call cost. Cold, agy spends about 28k on its own instructions, more than a small turn's whole cap: the run was
    stopped as it answered "hi"."""
    cap = budget.turn_token_cap
    if cap is not None and cap > 0 and burn_tokens >= max(cap, first_call + min(cap, CAP_ROOM)):
        return f"turn token cap {cap:,} reached (~{burn_tokens:,} tok)"
    calls = budget.max_model_calls
    if calls is not None and calls > 0 and model_calls >= calls:
        return f"model call cap {calls} reached"
    return ""


def tool_call_sig(tool_name: str, tool_input: object) -> str:
    """Canonical signature for detecting repeated identical tool calls."""
    try:
        payload = json.dumps(tool_input, sort_keys=True, ensure_ascii=False)
    except TypeError:
        payload = repr(tool_input)
    return f"{tool_name}:{payload}"


def tool_loop_limit(env_var: str = "RAT_LOOP_LIMIT", fallback_default: int = 4) -> int:
    """Max consecutive identical tool calls before stopping (0 disables)."""
    raw = os.environ.get(env_var, "").strip()
    if not raw and env_var != "RAT_LOOP_LIMIT":
        raw = os.environ.get("RAT_LOOP_LIMIT", "").strip()
    if not raw:
        return fallback_default
    try:
        return max(0, int(raw))
    except ValueError:
        return fallback_default


class ToolLoopGuard:
    """Stop a streaming or tool-calling run after `limit` consecutive identical calls (0 disables)."""

    def __init__(self, limit: int | None = None) -> None:
        self.limit = tool_loop_limit() if limit is None else max(0, int(limit))
        self._last_sig = ""
        self.streak = 0

    def observe(self, tool_name: str, tool_input: object) -> str:
        """Record one tool call; return a stop detail when `limit` is hit, else ''."""
        sig = tool_call_sig(tool_name, tool_input)
        if sig == self._last_sig:
            self.streak += 1
        else:
            self._last_sig = sig
            self.streak = 1
        if self.limit > 0 and self.streak >= self.limit:
            return f"repeated identical {tool_name} call {self.streak}×"
        return ""


@dataclass
class AgentResult:
    stdout: str
    stderr: str
    exit_code: int
    diff: str
    reported_claims: list[str] = field(default_factory=list)
    tokens: int | None = None
    # Every model call in this run that reported usage, summed (None when none did). `tokens` keeps its own meaning.
    total_tokens: int | None = None
    unmetered_calls: int = 0  # model calls in this run that reported no usage
    uncached_tokens: int | None = None
    cache_read_tokens: int = 0
    # Size of the model's context on its last call (system, tools, chat, cached or not); None when the CLI does not say.
    context_tokens: int | None = None
    wall_seconds: float = 0.0
    agent_name: str = ""
    agent_version: str = ""
    conversation_id: str | None = None
    response_text: str = ""
    cost_usd: float | None = None  # what the provider billed for the run, when the CLI says (Claude does)
    stopped_reason: str = ""  # "turn_cap" when a Budget cap stopped the run; "" otherwise
    stopped_detail: str = ""  # human-readable detail for stopped_reason (e.g. from turn_cap_hit)
    tool_trace: list[dict[str, Any]] = field(default_factory=list)
    token_split: TokenSplit | None = None  # the run's tokens by kind, when the CLI reports them (Claude does)


_VERSION_CACHE: dict[tuple[str, float], str] = {}
_VERSION_LOCK = threading.Lock()
VERSION_TIMEOUT_S = 10


def cli_version(exe: str) -> str:
    """`exe --version`, run once per binary (re-run when the file changes) and never longer than VERSION_TIMEOUT_S.

    Adapters stamp every result with the CLI version. Spawning the CLI again for each turn cost a second of
    startup per turn, and a CLI that hung on --version (update or login prompt) froze the finished turn."""
    try:
        key = (exe, os.stat(exe).st_mtime)
    except OSError:
        key = (exe, 0.0)
    with _VERSION_LOCK:
        hit = _VERSION_CACHE.get(key)
    if hit is not None:
        return hit
    try:
        proc = subprocess.run(
            [exe, "--version"], capture_output=True, text=True, check=False,
            stdin=subprocess.DEVNULL, timeout=VERSION_TIMEOUT_S,
        )
        ver = (proc.stdout or proc.stderr).strip() or "unknown"
    except subprocess.TimeoutExpired:
        return "unknown"  # not cached: the next turn may get an answer
    except OSError:
        ver = "unknown"
    with _VERSION_LOCK:
        _VERSION_CACHE[key] = ver
    return ver


class AgentAdapter(ABC):
    """Abstract adapter for a scriptable headless coding agent.

    Every lane takes the same run() hooks, so the engine makes one call for every lane instead of choosing keyword
    arguments by lane name. A hook a lane cannot honor (live text, tool lines) is accepted and ignored; cancel_event is
    the exception: setting it must end the lane's process.
    """

    name: str
    stateful: bool = False      # resumes one conversation across turns through conversation_id

    @abstractmethod
    def version(self) -> str:
        """Return installed CLI/model version string."""

    @abstractmethod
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
        """Run `task` non-interactively inside `workdir` within `budget`."""
