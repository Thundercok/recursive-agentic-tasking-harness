"""Provider-agnostic tool-calling loop for local/API lanes (Ollama now, Codex later)."""
from __future__ import annotations

import http.client
import json
import os
import shlex
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from rat import lifeline
from rat.permissions import _chain_segments
from rat.adapters.base import (
    Budget,
    ToolLoopGuard,
    emit_tool_hook,
    line_diff_counts,
    normalize_tool_verb,
    start_cancel_watcher,
    terminate_process_group,
    turn_cap_hit,
)

DEFAULT_SYSTEM_PROMPT = (
    "You are a coding assistant. read_file, edit_file, write_file and search are limited to the workspace "
    "(read_file also reads the files the user attached, at the absolute paths given); "
    "run_command runs a shell command in the workspace folder, only for allow-listed programs (tests, builds, "
    "git status/diff/log, ls, cat, grep and the like), and is not sandboxed. "
    "Only claim actions you actually performed with tool results."
)

READ_ONLY_SYSTEM_PROMPT = (
    "You are a coding assistant with read-only tools scoped to the workspace. "
    "Use read_file and search to inspect files; read_file also reads the files the user attached, at the absolute "
    "paths given. You cannot change files or run commands. "
    "Only claim actions you actually performed with tool results."
)

TOOL_OUTPUT_CAP = 8_000
MAX_READ_LINES = 400
DEFAULT_CMD_TIMEOUT = 30.0

TOOL_SCHEMAS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read a text file inside the workspace, or a file the user attached (absolute path).",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Relative path inside the workspace, or the absolute "
                                                              "path of an attached file."},
                    "start_line": {"type": "integer", "description": "1-based start line (optional)."},
                    "end_line": {"type": "integer", "description": "1-based inclusive end line (optional)."},
                },
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "edit_file",
            "description": "Replace an exact substring in a workspace file.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Relative path inside the workspace."},
                    "old_text": {"type": "string", "description": "Exact existing text to replace."},
                    "new_text": {"type": "string", "description": "Replacement text."},
                },
                "required": ["path", "old_text", "new_text"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_file",
            "description": "Create or overwrite a text file inside the workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Relative path inside the workspace."},
                    "content": {"type": "string", "description": "Full file contents."},
                },
                "required": ["path", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_command",
            "description": "Run an allow-listed command (tests, builds, git status/diff/log, ls, cat, grep, ...) in the workspace folder and return exit code, stdout, and stderr.",
            "parameters": {
                "type": "object",
                "properties": {
                    "cmd": {"type": "string", "description": "Shell command to run."},
                    "timeout": {"type": "number", "description": "Timeout in seconds (optional, capped by budget)."},
                },
                "required": ["cmd"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search",
            "description": ("Search workspace files for lines that contain the text, or match it as a Python/Perl-style "
                            "regex (e.g. `def (foo|bar)`, `\\d+`). Prints file:line:text."),
            "parameters": {
                "type": "object",
                "properties": {
                    "pattern": {"type": "string", "description": "Plain text or a regex."},
                    "path": {"type": "string", "description": "Optional relative file or directory to scope the search."},
                },
                "required": ["pattern"],
            },
        },
    },
]

READ_ONLY_TOOLS = [t for t in TOOL_SCHEMAS if t["function"]["name"] in ("read_file", "search")]


def _ptr_on() -> bool:
    from rat.ptr.settings import enabled

    return enabled()


def offered_tools(tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """`tools` plus the pointer tools (ptr_deref, ptr_peek, ...) when RAT_PTR=1; next to a read-only list, only the
    read-only ones. With the flag off the list is returned as it is, so its bytes and prompt caches do not change."""
    if not _ptr_on():
        return tools
    from rat.ptr.api import tool_schemas

    read_only = {t["function"]["name"] for t in tools} <= {t["function"]["name"] for t in READ_ONLY_TOOLS}
    return [*tools, *tool_schemas(prefix="ptr_", read_only=True if read_only else None, local_model=True)]


def _exec_ptr(workdir: Path, call: ToolCall) -> tuple[str, bool, int, int]:
    """A ptr_* call through rat.ptr.api, against the project's store of `workdir`."""
    from rat.ptr.api import REGISTRY, call_tool, context_from_env

    name = call.name.removeprefix("ptr_")
    spec = REGISTRY.get(name)
    if spec is None or not spec.local_model:
        return f"error: unknown tool: {call.name}", False, 0, 0
    ctx = context_from_env(workdir)
    try:
        result = call_tool(name, call.arguments, ctx)
    finally:
        ctx.store.close()
    return _clip(result.text), result.ok, 0, 0


@dataclass(frozen=True)
class ToolCall:
    name: str
    arguments: dict[str, Any] = field(default_factory=dict)
    call_id: str = ""


@dataclass(frozen=True)
class ModelReply:
    text: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    tokens: int | None = None
    raw: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class ToolTraceEntry:
    step: int
    name: str
    arguments: dict[str, Any]
    ok: bool
    output: str
    elapsed: float


@dataclass
class ToolLoopResult:
    response_text: str
    exit_code: int
    tokens: int | None
    steps: int
    trace: list[ToolTraceEntry] = field(default_factory=list)
    stopped_reason: str = ""
    stopped_detail: str = ""
    stderr: str = ""

    def evidence_text(self) -> str:
        """Structured trace text containing real tool outputs (separate from model prose)."""
        parts: list[str] = []
        for entry in self.trace:
            status = "ok" if entry.ok else "error"
            parts.append(f"[tool:{entry.name} step={entry.step} status={status}]\n{entry.output}")
        return "\n\n".join(parts)


ModelCaller = Callable[[list[dict[str, Any]], list[dict[str, Any]]], ModelReply]


def _clip(text: str, cap: int = TOOL_OUTPUT_CAP) -> str:
    if len(text) <= cap:
        return text
    return text[:cap] + f"\n... [truncated {len(text) - cap} chars]"


def _resolve_in_workdir(workdir: Path, rel_path: str) -> Path:
    root = workdir.resolve()
    raw = (rel_path or "").strip()
    if not raw:
        raise ValueError("path is required")
    cand = Path(raw)
    target = (cand if cand.is_absolute() else (root / cand)).resolve()
    if not target.is_relative_to(root):
        raise ValueError(f"path escapes workspace: {rel_path}")
    return target


def attachment_read_roots() -> tuple[Path, ...]:
    """Where the Desk keeps what the user attached (rat.desk.archive): read_file may read there, nothing may write."""
    from rat.config import default_state_dir
    state = default_state_dir()
    return (state / "attachments", state / "images")


def _resolve_for_read(workdir: Path, rel_path: str, read_roots: tuple[Path, ...]) -> Path:
    """A path in the workspace, or an absolute path to a file inside one of `read_roots` (after links are followed,
    so `..` or a link cannot lead out of them)."""
    try:
        return _resolve_in_workdir(workdir, rel_path)
    except ValueError:
        cand = Path((rel_path or "").strip())
        if cand.is_absolute():
            target = cand.resolve()
            for root in read_roots:
                real_root = root.resolve()
                if target != real_root and target.is_relative_to(real_root):
                    return target
        raise


def _tool_detail(call: ToolCall) -> str:
    args = call.arguments
    if call.name in ("read_file", "edit_file", "write_file"):
        return str(args.get("path") or "")[:64]
    if call.name == "run_command":
        cmd = " ".join(str(args.get("cmd") or "").split())
        return cmd if len(cmd) <= 58 else cmd[:55] + "…"
    if call.name == "search":
        pat = " ".join(str(args.get("pattern") or "").split())
        return f'"{pat[:48]}"'
    return ""


def _exec_read_file(
    workdir: Path, args: dict[str, Any], read_roots: tuple[Path, ...] = ()
) -> tuple[str, bool, int, int]:
    target = _resolve_for_read(workdir, str(args.get("path") or ""), read_roots)
    if not target.is_file():
        return f"error: file not found: {args.get('path')}", False, 0, 0
    lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
    start = args.get("start_line")
    end = args.get("end_line")
    s_idx = max(1, int(start)) - 1 if isinstance(start, int) else 0
    e_idx = min(len(lines), int(end)) if isinstance(end, int) else min(len(lines), s_idx + MAX_READ_LINES)
    slice_lines = lines[s_idx:e_idx]
    body = "\n".join(f"{s_idx + i + 1}: {ln}" for i, ln in enumerate(slice_lines))
    return _clip(body or "(empty file)"), True, 0, 0


def _exec_edit_file(workdir: Path, args: dict[str, Any]) -> tuple[str, bool, int, int]:
    target = _resolve_in_workdir(workdir, str(args.get("path") or ""))
    if not target.is_file():
        return f"error: file not found: {args.get('path')}", False, 0, 0
    old_text = str(args.get("old_text") or "")
    new_text = str(args.get("new_text") or "")
    if not old_text:
        return "error: old_text is required", False, 0, 0
    content = target.read_text(encoding="utf-8", errors="replace")
    count = content.count(old_text)
    if count == 0:
        return f"error: old_text not found in {args.get('path')}", False, 0, 0
    updated = content.replace(old_text, new_text, 1)
    target.write_text(updated, encoding="utf-8")
    ins, dels = line_diff_counts(old_text, new_text)
    note = f" (replaced 1 of {count} matches)" if count > 1 else ""
    return f"ok: edited {args.get('path')} (+{ins}/-{dels}){note}", True, ins, dels


def _exec_write_file(workdir: Path, args: dict[str, Any]) -> tuple[str, bool, int, int]:
    target = _resolve_in_workdir(workdir, str(args.get("path") or ""))
    new_text = str(args.get("content") or "")
    old_text = target.read_text(encoding="utf-8", errors="replace") if target.is_file() else ""
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(new_text, encoding="utf-8")
    ins, dels = line_diff_counts(old_text, new_text)
    return f"ok: wrote {args.get('path')} ({len(new_text)} chars, +{ins}/-{dels})", True, ins, dels


# Programs run_command may start, by their leading words. Every piece of a `&&`, `||`, `;` or `|` chain must match
# one. The Ollama lane has no permission layer of its own (Claude Code and agy enforce `permissions.allow`), so a
# prompt injected through a file the model read could otherwise run anything as the user. This is not a sandbox:
# an allowed program can still read outside the workspace, and a test runner runs the project's own code.
RUN_COMMAND_ALLOW: tuple[tuple[str, ...], ...] = tuple(tuple(e.split()) for e in (
    "ls", "pwd", "cat", "head", "tail", "wc", "grep", "rg", "diff", "sort", "uniq", "cut", "tr", "stat", "file",
    "echo", "printf", "true", "false", "test", "exit", "touch", "mkdir",
    "git status", "git diff", "git log", "git show", "git grep", "git ls-files", "git rev-parse", "git blame",
    "pytest", "python -m pytest", "python3 -m pytest", "uv run pytest", "ruff", "mypy",
    "npm test", "npm run", "pnpm test", "pnpm run", "yarn test", "yarn run", "bun test", "bun run", "tsc", "npx tsc",
    "cargo build", "cargo test", "cargo check", "cargo clippy", "go build", "go test", "go vet", "make",
))
_RUN_COMMAND_EXTRA_ENV = "RAT_OLLAMA_COMMANDS"


def _allowed_command_prefixes() -> tuple[tuple[str, ...], ...]:
    extra = os.environ.get(_RUN_COMMAND_EXTRA_ENV, "")
    added = tuple(tuple(e.split()) for e in extra.split(",") if e.strip() and e.strip() != "*")
    return RUN_COMMAND_ALLOW + added


def run_command_refusal(cmd: str) -> str | None:
    """Why run_command will not start `cmd`, or None when every piece of it starts an allowed program."""
    if os.environ.get(_RUN_COMMAND_EXTRA_ENV, "").strip() == "*":
        return None
    if "`" in cmd or "$(" in cmd or "<(" in cmd or ">(" in cmd:
        return "error: run_command refuses command substitution (`...`, $(...), <(...), >(...))"
    allowed = _allowed_command_prefixes()
    for seg in _chain_segments(cmd):
        try:
            words = shlex.split(seg)
        except ValueError:
            return f"error: run_command cannot parse: {seg[:80]}"
        if not words or "=" in words[0]:
            return f"error: run_command refuses environment assignments: {seg[:80]}"
        if not any(tuple(words[:len(p)]) == p for p in allowed):
            return (f"error: run_command only starts allow-listed programs; refused: {seg[:80]} "
                    f"(add a program with {_RUN_COMMAND_EXTRA_ENV}=\"name,name sub\")")
    return None


def _exec_run_command(
    workdir: Path,
    args: dict[str, Any],
    *,
    cancel_event: threading.Event | None = None,
    max_seconds: float = DEFAULT_CMD_TIMEOUT,
) -> tuple[str, bool, int, int]:
    cmd = str(args.get("cmd") or "").strip()
    if not cmd:
        return "error: cmd is required", False, 0, 0
    refused = run_command_refusal(cmd)
    if refused:
        return refused, False, 0, 0
    req_timeout = args.get("timeout")
    timeout = min(float(req_timeout), max_seconds) if isinstance(req_timeout, (int, float)) and req_timeout > 0 else min(DEFAULT_CMD_TIMEOUT, max_seconds)
    proc = lifeline.popen(
        cmd,
        cwd=str(workdir),
        shell=True,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    stop_watch = start_cancel_watcher(proc, cancel_event)
    try:
        out, err = proc.communicate(timeout=timeout)
        rc = proc.returncode or 0
    except subprocess.TimeoutExpired:
        terminate_process_group(proc)
        out, err = proc.communicate()
        return _clip(f"error: command timed out after {timeout:.1f}s\nstdout:\n{out}\nstderr:\n{err}"), False, 0, 0
    finally:
        stop_watch.set()
        lifeline.release(proc)
    parts = [f"exit_code={rc}"]
    if out:
        parts.append(f"stdout:\n{out.rstrip()}")
    if err:
        parts.append(f"stderr:\n{err.rstrip()}")
    return _clip("\n".join(parts)), rc == 0, 0, 0


SEARCH_MAX_HITS = 200
SEARCH_MAX_FILES = 20000
SEARCH_SECONDS = 10.0


_REGEX_CHARS = frozenset(".^$*+?{}[]\\|()")
# One line may take this long as a regex before the search goes on as plain text. Python's re cannot be interrupted
# from another thread (it holds the GIL), so regex matching runs in a child process that can be killed.
REGEX_STALL_SECONDS = 1.0

# The child: reads {"pattern", "files", "max_hits"} as JSON on stdin and writes one JSON list per line: [i, n, text]
# for a hit (file index, line number), [i, n] as a heartbeat (file i read up to line n), ["done"] at the end.
_REGEX_CHILD = r"""
import json, re, sys, time
job = json.loads(sys.stdin.buffer.read())
pat = job["pattern"]
rx = re.compile(pat)
out = sys.stdout
def say(obj):
    out.write(json.dumps(obj) + "\n"); out.flush()
say([0, 0])
last = time.monotonic()
left = job["max_hits"]
for i, name in enumerate(job["files"]):
    now = time.monotonic()
    if now - last > 0.1:
        say([i, 0]); last = now
    try:
        with open(name, "rb") as fh:
            data = fh.read()
    except OSError:
        continue
    if b"\0" in data[:8000]:
        continue
    for n, ln in enumerate(data.decode("utf-8", errors="replace").splitlines(), 1):
        now = time.monotonic()
        if now - last > 0.1:
            say([i, n - 1]); last = now
        if pat in ln or rx.search(ln) is not None:
            say([i, n, ln]); last = time.monotonic()
            left -= 1
            if left <= 0:
                say(["done"]); sys.exit(0)
say(["done"])
"""


def _search_matcher(pattern: str) -> Callable[[str], bool] | None:
    """A line matches when it holds `pattern` as plain text, or matches it as a Python (Perl-style) regex: `def
    (foo|bar)` and `\\d+` work, and so does plain text that is no valid regex (`print(`) or means more as one
    (`a[0]`). Returns the plain-text matcher, or None when the pattern needs the regex child."""
    import re  # noqa: PLC0415

    if not _REGEX_CHARS.intersection(pattern):
        return lambda line: pattern in line
    try:
        re.compile(pattern)
    except (re.error, RecursionError, OverflowError):
        return lambda line: pattern in line
    return None


def _file_lines(fp: Path) -> list[str] | None:
    try:
        data = fp.read_bytes()
    except OSError:
        return None
    if b"\0" in data[:8000]:  # binary, as git grep -I skips it
        return None
    return data.decode("utf-8", errors="replace").splitlines()


class _SearchStopped(Exception):
    pass


def _regex_search(files: list[Path], pattern: str, *, deadline: float,
                  cancel_event: threading.Event | None) -> tuple[list[tuple[int, int, str]], str, int]:
    """Search `files` for `pattern` as a regex in a child process. Returns (hits, how, file index): how is "done",
    "full" (hit cap), "stall" (one line ran over REGEX_STALL_SECONDS; the index is the file it was in), "deadline"
    or "failed" (the child could not run; the index is the first file not searched). Raises _SearchStopped on
    cancel."""
    import queue  # noqa: PLC0415
    import sys  # noqa: PLC0415

    hits: list[tuple[int, int, str]] = []
    job = json.dumps({"pattern": pattern, "files": [str(f) for f in files], "max_hits": SEARCH_MAX_HITS}).encode()
    try:
        proc = lifeline.popen([sys.executable, "-I", "-S", "-c", _REGEX_CHILD], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
    except OSError:
        return hits, "failed", 0
    lines: queue.Queue = queue.Queue()

    def feed() -> None:
        try:
            proc.stdin.write(job)
            proc.stdin.close()
        except OSError:
            pass

    def read() -> None:
        for raw in proc.stdout:
            lines.put(raw)
        lines.put(None)

    threading.Thread(target=feed, daemon=True).start()
    threading.Thread(target=read, daemon=True).start()
    at = 0
    last = time.monotonic()
    how = "failed"
    try:
        while True:
            if cancel_event is not None and cancel_event.is_set():
                raise _SearchStopped
            now = time.monotonic()
            if now >= deadline:
                how = "deadline"
                break
            if now - last > REGEX_STALL_SECONDS:
                how = "stall"
                break
            try:
                raw = lines.get(timeout=0.05)
            except queue.Empty:
                continue
            if raw is None:  # the child ended without "done": it failed
                break
            last = time.monotonic()
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            if msg == ["done"]:
                how = "full" if len(hits) >= SEARCH_MAX_HITS else "done"
                break
            at = int(msg[0])
            if len(msg) == 3:
                hits.append((at, int(msg[1]), str(msg[2])))
    finally:
        terminate_process_group(proc)
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            pass
        lifeline.release(proc)
    return hits, how, at


def _search_files(workdir: Path, root: Path) -> list[Path]:
    """The files to search under `root`: in a git checkout the tracked and untracked ones git does not ignore (files
    the model just wrote are untracked), elsewhere every file. A link that leads out of the workspace is skipped."""
    top = workdir.resolve()
    scope = str(root.relative_to(top)) if root != top else "."
    try:
        # literal: a path like `:(top)x` is a file name, never a file outside the workspace
        proc = subprocess.run(
            ["git", "--literal-pathspecs", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", scope],
            cwd=str(workdir), capture_output=True, timeout=SEARCH_SECONDS, check=False)
        if proc.returncode == 0:
            names = sorted({n for n in proc.stdout.decode("utf-8", "surrogateescape").split("\0") if n})
            found = [workdir / n for n in names]
            return [p for p in found if p.is_file() and p.resolve().is_relative_to(top)]
    except (OSError, subprocess.SubprocessError):
        pass
    if root.is_file():
        return [root]
    return sorted(p for p in root.rglob("*")
                  if ".git" not in p.relative_to(top).parts and p.is_file() and p.resolve().is_relative_to(top))


def _exec_search(workdir: Path, args: dict[str, Any], *,
                 cancel_event: threading.Event | None = None) -> tuple[str, bool, int, int]:
    pattern = str(args.get("pattern") or "")
    if not pattern:
        return "error: pattern is required", False, 0, 0
    rel = str(args.get("path") or "").strip()
    top = workdir.resolve()
    root = top
    if rel:
        root = _resolve_in_workdir(workdir, rel)
        if not root.exists():
            return f"error: path not found: {rel}", False, 0, 0
    # One behaviour in and outside git (git grep's basic regex found nothing for `def (foo|bar)` or `\\d+`, and the
    # old fallback outside git matched plain text only).
    t0 = time.perf_counter()
    deadline = time.monotonic() + SEARCH_SECONDS
    files = _search_files(workdir, root)
    notes: list[str] = []
    if len(files) > SEARCH_MAX_FILES:
        notes.append(f"(searched the first {SEARCH_MAX_FILES} of {len(files)} files; give a path to search the rest)")
        files = files[:SEARCH_MAX_FILES]

    def rel_of(fp: Path) -> str:
        return fp.relative_to(workdir).as_posix() if fp.is_relative_to(workdir) else fp.relative_to(top).as_posix()

    stopped = "(search stopped)", False, 0, 0
    hits: list[tuple[int, int, str]] = []
    plain_from: int | None = 0
    matches = _search_matcher(pattern)
    if matches is None:
        try:
            hits, how, at = _regex_search(files, pattern, deadline=deadline, cancel_event=cancel_event)
        except _SearchStopped:
            return stopped
        plain_from = None
        if how == "stall":
            notes.append(f"(the pattern ran over {REGEX_STALL_SECONDS:.0f} s on one line of {rel_of(files[at])} as a "
                         "regex; that file and the rest were searched as plain text)")
            plain_from = at
        elif how == "failed":
            notes.append("(the regex search could not run; searched as plain text)")
            plain_from = at
        elif how == "deadline":
            notes.append(f"(stopped after {SEARCH_SECONDS:.0f} s; give a path to search less)")
        matches = lambda line: pattern in line  # noqa: E731
    if plain_from is not None and len(hits) < SEARCH_MAX_HITS:
        seen = {(i, n) for i, n, _ in hits}
        for i in range(plain_from, len(files)):
            if cancel_event is not None and cancel_event.is_set():
                return stopped
            if time.perf_counter() - t0 > SEARCH_SECONDS:
                notes.append(f"(stopped after {SEARCH_SECONDS:.0f} s; give a path to search less)")
                break
            for n, ln in enumerate(_file_lines(files[i]) or (), 1):
                if (i, n) not in seen and matches(ln):
                    hits.append((i, n, ln))
                    if len(hits) >= SEARCH_MAX_HITS:
                        break
            if len(hits) >= SEARCH_MAX_HITS:
                break
    hits.sort(key=lambda h: (h[0], h[1]))
    out_lines = [f"{rel_of(files[i])}:{n}:{ln}" for i, n, ln in hits[:SEARCH_MAX_HITS]]
    if len(hits) >= SEARCH_MAX_HITS:
        return _clip("\n".join(out_lines + [f"(first {SEARCH_MAX_HITS} matches)"] + notes)), True, 0, 0
    out = "\n".join(out_lines) or "(no matches)"
    return _clip("\n".join([out, *notes])), True, 0, 0


def execute_tool(
    call: ToolCall,
    workdir: Path,
    *,
    cancel_event: threading.Event | None = None,
    max_seconds: float = DEFAULT_CMD_TIMEOUT,
    read_roots: tuple[Path, ...] | None = None,
) -> tuple[str, bool, int, int]:
    """Execute one workspace-scoped tool call. Returns `(output, ok, ins_lines, del_lines)`. read_file may also read
    inside `read_roots` (default: the attached files, `attachment_read_roots()`)."""
    try:
        if call.name == "read_file":
            roots = attachment_read_roots() if read_roots is None else read_roots
            return _exec_read_file(workdir, call.arguments, roots)
        if call.name == "edit_file":
            return _exec_edit_file(workdir, call.arguments)
        if call.name == "write_file":
            return _exec_write_file(workdir, call.arguments)
        if call.name == "run_command":
            return _exec_run_command(workdir, call.arguments, cancel_event=cancel_event, max_seconds=max_seconds)
        if call.name == "search":
            return _exec_search(workdir, call.arguments, cancel_event=cancel_event)
        if call.name.startswith("ptr_") and _ptr_on():
            return _exec_ptr(workdir, call)
        return f"error: unknown tool: {call.name}", False, 0, 0
    except Exception as exc:
        return f"error: {exc}", False, 0, 0


def _parse_tool_calls(raw_calls: Any) -> list[ToolCall]:
    if not isinstance(raw_calls, list):
        return []
    out: list[ToolCall] = []
    for tc in raw_calls:
        if not isinstance(tc, dict):
            continue
        fn = tc.get("function") or {}
        if not isinstance(fn, dict):
            continue
        name = str(fn.get("name") or "").strip()
        if not name:
            continue
        raw_args = fn.get("arguments")
        if isinstance(raw_args, str):
            try:
                args = json.loads(raw_args)
            except ValueError:
                args = {}
        elif isinstance(raw_args, dict):
            args = raw_args
        else:
            args = {}
        out.append(ToolCall(name=name, arguments=args if isinstance(args, dict) else {}, call_id=str(tc.get("id") or "")))
    return out


class _CallStopped(Exception):
    """A model call abandoned because the turn was cancelled or ran out of wall time."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def _call_model_interruptibly(call_model: ModelCaller, messages, tools, cancel_event, remaining: float) -> ModelReply:
    """Run one model call, but stop waiting on cancel or at the turn's remaining wall time.

    The HTTP call itself blocks (urlopen) for its full timeout, so a cancel or the wall cap used to wait for a
    whole slow local-model reply. The abandoned call finishes in a daemon thread and its answer is dropped. A caller
    with an `abort()` (ollama_chat_caller) has its connection closed first, so the server stops working on it."""
    if cancel_event is None and remaining == float("inf"):
        return call_model(messages, tools)
    box: dict[str, Any] = {}

    def _run() -> None:
        try:
            box["reply"] = call_model(messages, tools)
        except BaseException as exc:  # handed back to the loop below
            box["error"] = exc

    t = threading.Thread(target=_run, name="rat-ollama-call", daemon=True)
    t.start()
    deadline = time.perf_counter() + max(0.0, remaining)
    abort = getattr(call_model, "abort", None)  # closes the call's connection: Ollama stops only on a disconnect
    while t.is_alive():
        if cancel_event is not None and cancel_event.is_set():
            if abort is not None:
                abort()
            raise _CallStopped("cancelled")
        left = deadline - time.perf_counter()
        if left <= 0:
            if abort is not None:
                abort()
            raise _CallStopped("timeout")
        t.join(min(0.1, left))
    if "error" in box:
        raise box["error"]
    return box["reply"]


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    low = raw.strip().lower()
    if low in {"1", "true", "yes", "on"}:
        return True
    if low in {"0", "false", "no", "off"}:
        return False
    return default


def _env_pos_int(name: str) -> int | None:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return None
    try:
        val = int(raw.strip())
    except ValueError:
        return None
    return val if val > 0 else None


def ollama_chat_caller(
    model: str,
    *,
    endpoint: str = "http://127.0.0.1:11434/api/chat",
    timeout: float = 120.0,
    think: bool | None = None,
    num_ctx: int | None = None,
    num_predict: int | None = None,
) -> ModelCaller:
    """Create a `ModelCaller` backed by Ollama's native `/api/chat` JSON tool-calling API.

    Its `abort()` closes the connection of the call in flight (from another thread): Ollama stops generating only
    when the client disconnects, and the call waits for headers that come when the whole reply is done.

    Defaults `think` to False (override with `RAT_OLLAMA_THINK=1`) so hybrid reasoning models
    (Gemma 4 Heretic, Nemotron 3.5 Bolt) do not stall for 20-120s per tool turn.
    Optional `num_ctx` and `num_predict` are read from `RAT_OLLAMA_NUM_CTX` / `RAT_OLLAMA_NUM_PREDICT`.
    """
    eff_think = _env_bool("RAT_OLLAMA_THINK", False) if think is None else think
    eff_ctx = _env_pos_int("RAT_OLLAMA_NUM_CTX") if num_ctx is None else num_ctx
    eff_pred = _env_pos_int("RAT_OLLAMA_NUM_PREDICT") if num_predict is None else num_predict
    options: dict[str, int] = {}
    if eff_ctx is not None:
        options["num_ctx"] = eff_ctx
    if eff_pred is not None:
        options["num_predict"] = eff_pred

    live: dict[int, http.client.HTTPConnection] = {}  # thread id -> connection of the call it runs
    lock = threading.Lock()

    def _track(cls: Any) -> Callable[..., http.client.HTTPConnection]:
        def make(host: str, **kw: Any) -> http.client.HTTPConnection:
            conn = cls(host, **kw)
            with lock:
                live[threading.get_ident()] = conn
            return conn
        return make

    class _HTTP(urllib.request.HTTPHandler):
        def do_open(self, http_class, req, **kw):  # type: ignore[override]
            return super().do_open(_track(http_class), req, **kw)

    class _HTTPS(urllib.request.HTTPSHandler):
        def do_open(self, http_class, req, **kw):  # type: ignore[override]
            return super().do_open(_track(http_class), req, **kw)

    opener = urllib.request.build_opener(_HTTP(), _HTTPS())

    def _abort() -> None:
        with lock:
            conns = list(live.values())
            live.clear()
        for conn in conns:
            sock = getattr(conn, "sock", None)
            if sock is not None:
                try:
                    sock.shutdown(socket.SHUT_RDWR)  # wakes the read blocked in the call's thread and sends FIN
                except OSError:
                    pass
            try:
                conn.close()
            except OSError:
                pass

    def _call(messages: list[dict[str, Any]], tools: list[dict[str, Any]]) -> ModelReply:
        body: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "tools": tools,
            "stream": False,
            "think": eff_think,
        }
        if options:
            body["options"] = options
        payload = json.dumps(body).encode("utf-8")
        req = urllib.request.Request(
            endpoint,
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with opener.open(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
        finally:
            with lock:
                live.pop(threading.get_ident(), None)
        msg = data.get("message") or {}
        text = str(msg.get("content") or "")
        calls = _parse_tool_calls(msg.get("tool_calls"))
        p_tok = data.get("prompt_eval_count")
        e_tok = data.get("eval_count")
        tokens = (int(p_tok or 0) + int(e_tok or 0)) if (p_tok is not None or e_tok is not None) else None
        return ModelReply(text=text, tool_calls=calls, tokens=tokens, raw=data)

    _call.abort = _abort  # type: ignore[attr-defined]
    return _call


def run_tool_loop(
    task: str,
    workdir: Path,
    budget: Budget,
    call_model: ModelCaller,
    *,
    system_prompt: str = DEFAULT_SYSTEM_PROMPT,
    tools: list[dict[str, Any]] | None = None,
    on_delta=None,
    on_tool=None,
    cancel_event: threading.Event | None = None,
) -> ToolLoopResult:
    """Run a bounded multi-step tool loop using any `ModelCaller`."""
    tool_defs = offered_tools(TOOL_SCHEMAS if tools is None else tools)
    read_roots = attachment_read_roots()
    offered = [t["function"]["name"] for t in tool_defs]
    messages: list[dict[str, Any]] = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": task},
    ]
    trace: list[ToolTraceEntry] = []
    t0 = time.perf_counter()
    total_tokens = 0
    saw_tokens = False
    steps = 0
    max_steps = max(1, int(budget.max_steps))
    loop_guard = ToolLoopGuard()

    for step in range(1, max_steps + 1):
        if cancel_event is not None and cancel_event.is_set():
            return ToolLoopResult(
                response_text="", exit_code=130, tokens=total_tokens if saw_tokens else None,
                steps=steps, trace=trace, stopped_reason="cancelled", stopped_detail="cancelled by user",
            )
        remaining = budget.max_seconds - (time.perf_counter() - t0)
        if remaining <= 0:
            return ToolLoopResult(
                response_text="", exit_code=1, tokens=total_tokens if saw_tokens else None,
                steps=steps, trace=trace, stopped_reason="turn_cap",
                stopped_detail=f"wall time limit ({budget.max_seconds:.0f}s) reached",
            )
        try:
            reply = _call_model_interruptibly(call_model, messages, tool_defs, cancel_event, remaining)
        except _CallStopped as stop:
            if stop.reason == "cancelled":
                return ToolLoopResult(
                    response_text="", exit_code=130, tokens=total_tokens if saw_tokens else None,
                    steps=steps, trace=trace, stopped_reason="cancelled", stopped_detail="cancelled by user",
                )
            return ToolLoopResult(
                response_text="", exit_code=1, tokens=total_tokens if saw_tokens else None,
                steps=steps, trace=trace, stopped_reason="turn_cap",
                stopped_detail=f"wall time limit ({budget.max_seconds:.0f}s) reached",
            )
        except Exception as exc:
            return ToolLoopResult(
                response_text="", exit_code=1, tokens=total_tokens if saw_tokens else None,
                steps=steps, trace=trace, stopped_reason="error", stopped_detail=str(exc), stderr=str(exc),
            )
        steps = step
        if reply.tokens is not None:
            saw_tokens = True
            total_tokens += reply.tokens
        if not reply.tool_calls:
            if on_delta is not None and reply.text:
                on_delta(reply.text)
            return ToolLoopResult(
                response_text=reply.text.strip(),
                exit_code=0,
                tokens=total_tokens if saw_tokens else None,
                steps=steps,
                trace=trace,
            )

        cap_note = turn_cap_hit(budget, total_tokens if saw_tokens else 0, steps)
        if cap_note:
            return ToolLoopResult(
                response_text=reply.text.strip(),
                exit_code=1,
                tokens=total_tokens if saw_tokens else None,
                steps=steps,
                trace=trace,
                stopped_reason="turn_cap",
                stopped_detail=cap_note,
            )

        messages.append({
            "role": "assistant",
            "content": reply.text,
            "tool_calls": [
                {"function": {"name": c.name, "arguments": c.arguments}}
                for c in reply.tool_calls
            ],
        })
        for call in reply.tool_calls:
            if cancel_event is not None and cancel_event.is_set():
                return ToolLoopResult(
                    response_text="", exit_code=130, tokens=total_tokens if saw_tokens else None,
                    steps=steps, trace=trace, stopped_reason="cancelled", stopped_detail="cancelled by user",
                )
            loop_detail = loop_guard.observe(call.name, call.arguments)
            if loop_detail:
                return ToolLoopResult(
                    response_text="", exit_code=1, tokens=total_tokens if saw_tokens else None,
                    steps=steps, trace=trace, stopped_reason="loop_guard", stopped_detail=loop_detail,
                )
            ct0 = time.perf_counter()
            rem_cmd = max(1.0, budget.max_seconds - (time.perf_counter() - t0))
            if call.name in offered:
                out, ok, ins, dels = execute_tool(
                    call, workdir, cancel_event=cancel_event, max_seconds=rem_cmd, read_roots=read_roots
                )
            else:  # a model can call a tool nobody offered it
                out, ok, ins, dels = f"error: no tool {call.name} here (tools: {', '.join(offered)})", False, 0, 0
            elapsed = round(time.perf_counter() - ct0, 3)
            trace.append(ToolTraceEntry(step=step, name=call.name, arguments=call.arguments, ok=ok, output=out, elapsed=elapsed))
            emit_tool_hook(
                on_tool,
                step,
                normalize_tool_verb(call.name),
                _tool_detail(call),
                total_tokens if saw_tokens else 0,
                saw_tokens,
                elapsed,
                ins=ins,
                dels=dels,
            )
            messages.append({"role": "tool", "name": call.name, "content": out})

    # Out of steps with no final answer: a cap stop like the other lanes' (paused, auto-continue picks it up),
    # never exit 0 with an empty reply, which the verifier passed as "verified".
    return ToolLoopResult(
        response_text="",
        exit_code=1,
        tokens=total_tokens if saw_tokens else None,
        steps=steps,
        trace=trace,
        stopped_reason="turn_cap",
        stopped_detail=f"tool step cap {max_steps} reached before a final answer",
    )
