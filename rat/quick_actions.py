"""Things in an agent's reply the user can act on from rat: keys to set, commands to run, files to edit, links to open.

Read from the reply text only. Nothing here runs anything; /do acts on the one the user picks.
"""
from __future__ import annotations

import os
import re
import shlex
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

ActionKind = Literal["env", "run", "file", "open"]

_FENCE_RE = re.compile(r"```[^\n]*\n(.*?)```", re.S)
_SPAN_RE = re.compile(r"`([^`\n]+)`")
_URL_RE = re.compile(r"https?://[^\s<>()\[\]`'\"]+")
_EXPORT_RE = re.compile(r"\bexport\s+([A-Z][A-Z0-9_]*)=")
_ENV_NAME_RE = re.compile(r"^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$")
# Names that look like settings the user must supply, even when written as plain prose.
_ENV_PROSE_RE = re.compile(r"\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:KEY|TOKEN|SECRET|PROJECT|URL|ID)\b")
# A path with an extension, optionally :LINE. Only paths that exist inside the project are kept.
_PATH_RE = re.compile(r"(?<![\w/.-])((?:\.{1,2}/)*(?:[\w.-]+/)*[\w-][\w.-]*\.[A-Za-z0-9]+)(?::(\d+))?")


@dataclass(frozen=True)
class Action:
    kind: ActionKind
    value: str  # env: variable name · run: shell command · file: path[:line] · open: URL

    @property
    def label(self) -> str:
        return {"env": f"set {self.value} in .env", "run": f"$ {self.value}", "file": f"edit {self.value}",
                "open": f"open {self.value}"}[self.kind]


def _is_command(text: str, cwd: Path) -> bool:
    try:
        words = shlex.split(text)
    except ValueError:
        return False
    if not words:
        return False
    head = words[0]
    if "/" in head:
        exe = (cwd / head).resolve() if not head.startswith(("/", "~")) else Path(head).expanduser()
        return exe.is_file() and os.access(exe, os.X_OK)
    return len(words) >= 2 and shutil.which(head) is not None


def _project_file(rel: str, cwd: Path) -> bool:
    root = cwd.resolve()
    fp = (cwd / rel).resolve()
    return fp.is_file() and fp.is_relative_to(root)


def extract_actions(text: str, cwd: Path) -> list[Action]:
    """Keys first (they usually block the rest), then commands, files, links; each once, in reply order."""
    envs: list[str] = []
    runs: list[str] = []

    def add(bucket: list[str], value: str) -> None:
        if value not in bucket:
            bucket.append(value)

    code_lines: list[str] = []
    for block in _FENCE_RE.findall(text):
        code_lines += [ln.strip().removeprefix("$ ").strip() for ln in block.splitlines() if ln.strip()]
    prose = _FENCE_RE.sub(" ", text)
    spans = [s.strip() for s in _SPAN_RE.findall(prose)]

    for m in re.finditer(r"`([^`\n]+)`|" + _ENV_PROSE_RE.pattern, prose):
        name = m.group(1).strip() if m.group(1) else m.group(0)
        if _ENV_NAME_RE.match(name):
            add(envs, name)
    for ln in code_lines:
        for name in _EXPORT_RE.findall(ln):
            add(envs, name)

    for cand in spans + code_lines:
        if cand.startswith("export ") or cand.startswith("#"):
            continue
        if _is_command(cand, cwd):
            add(runs, cand)

    run_heads = {shlex.split(r)[0] for r in runs}
    files: list[str] = []
    for m in _PATH_RE.finditer(_URL_RE.sub(" ", prose)):
        path, line = m.group(1), m.group(2)
        if path not in run_heads and _project_file(path, cwd):
            add(files, f"{path}:{line}" if line else path)

    urls: list[str] = []
    for m in _URL_RE.finditer(text):
        u = m.group(0).rstrip(".,;:!?")
        wrap = re.search(r"[*_]*$", text[:m.start()]).group(0)  # **bold** or _italic_ markdown round the link
        if wrap and u.endswith(wrap):
            u = u[: -len(wrap)].rstrip(".,;:!?")
        add(urls, u)
    return ([Action("env", v) for v in envs] + [Action("run", v) for v in runs]
            + [Action("file", v) for v in files] + [Action("open", v) for v in urls])
