"""Claude Code `PreToolUse` hook that keeps whole big files out of a chat's context.

It blocks a `Read` with no line window, and a bare `cat`, of a file over the cap, and tells the model what to do
instead. Everything else passes, and so does any payload it cannot read: the guard must never stop a turn.

Runs as a script on every Read and Bash call (`python -I -S context_guard.py`): standard library only, no `rat` imports.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

MAX_READ_BYTES = 65_536
MAX_LOCK_OR_LOG_BYTES = 32_768
LOCK_AND_LOG_NAMES = frozenset({
    "uv.lock", "bun.lock", "package-lock.json", "cargo.lock", "pnpm-lock.yaml", "yarn.lock",
})
# Read shows these as pictures or pages: a line window does not apply, and their size says nothing about tokens.
_NOT_TEXT = frozenset({".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf"})
_WHOLE_CAT = re.compile(r"""(?:cd\s+(?P<dir>[^\s;&|<>]+)\s*&&\s*)?cat\s+(?P<file>[^\s;&|<>]+)""")


def _too_big(cwd: str, name: str) -> tuple[str, int] | None:
    """(file name, KB) when `name` is a file over its cap."""
    if not name:
        return None
    try:
        p = Path(cwd or ".", Path(name).expanduser())
        if not p.is_file():
            return None
        size = p.stat().st_size
    except (OSError, ValueError, RuntimeError):
        return None
    strict = p.suffix.lower() == ".jsonl" or p.name.lower() in LOCK_AND_LOG_NAMES
    return (p.name, size // 1024) if size > (MAX_LOCK_OR_LOG_BYTES if strict else MAX_READ_BYTES) else None


def check_tool_call(payload: object) -> str | None:
    """None when the call may run, else one line telling the model what to do instead."""
    if not isinstance(payload, dict) or not isinstance(payload.get("tool_input"), dict):
        return None
    tool, inp, cwd = payload.get("tool_name"), payload["tool_input"], str(payload.get("cwd") or "")
    if tool == "Read":
        name = str(inp.get("file_path") or inp.get("path") or "")
        if inp.get("limit") is not None or inp.get("offset") is not None or Path(name).suffix.lower() in _NOT_TEXT:
            return None
        if big := _too_big(cwd, name):
            return f"{big[0]} is {big[1]} KB; pass offset and limit to Read, or Grep first, to avoid filling context."
    elif tool == "Bash":
        m = _WHOLE_CAT.fullmatch(str(inp.get("command") or "").strip())
        if m:
            folder = str(Path(cwd or ".", Path((m["dir"] or ".").strip("'\"")).expanduser()))
            if big := _too_big(folder, m["file"].strip("'\"")):
                return f"{big[0]} is {big[1]} KB; use Grep or Read with offset and limit instead of cat."
    return None


def main() -> int:
    try:
        msg = check_tool_call(json.load(sys.stdin))
    except (OSError, ValueError, RuntimeError):
        return 0
    if not msg:
        return 0
    sys.stderr.write(msg + "\n")
    return 2  # Claude Code: block the call and show stderr to the model


if __name__ == "__main__":
    raise SystemExit(main())
