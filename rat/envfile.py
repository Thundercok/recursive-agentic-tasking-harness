"""The project's .env file: read, set and remove keys, and hand them to the CLIs RAT starts.

Values set here go only to <project>/.env (mode 600, added to .gitignore) and to the environment of processes RAT
spawns for that project: agent CLIs, the project check and `!` commands. They never enter a prompt or a log.

`use_project(dir)` marks the project a turn runs for; `lifeline.popen` reads it, so every agent spawn inside the
turn gets the project's keys without each adapter passing them along.
"""
from __future__ import annotations

import os
import re
import subprocess
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
from typing import Iterator

ENV_NAME = ".env"
_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_LINE_RE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$")
_current: ContextVar[Path | None] = ContextVar("rat_env_project", default=None)


def env_path(project: Path) -> Path:
    return project / ENV_NAME


def _unquote(raw: str) -> str:
    raw = raw.strip()
    if raw[:1] == '"':
        out, i = [], 1
        while i < len(raw) and raw[i] != '"':
            if raw[i] == "\\" and i + 1 < len(raw):
                i += 1
                out.append({"n": "\n", "t": "\t"}.get(raw[i], raw[i]))
            else:
                out.append(raw[i])
            i += 1
        return "".join(out)
    if raw[:1] == "'":
        end = raw.find("'", 1)
        return raw[1:end] if end > 0 else raw[1:]
    return re.split(r"\s+#", raw, maxsplit=1)[0].strip()


def parse(text: str) -> dict[str, str]:
    """KEY=VALUE lines, with optional `export `, quotes and trailing comments; anything else is skipped."""
    out: dict[str, str] = {}
    for ln in text.splitlines():
        m = _LINE_RE.match(ln)
        if m and not ln.lstrip().startswith("#"):
            out[m.group(1)] = _unquote(m.group(2))
    return out


def read(project: Path) -> dict[str, str]:
    fp = env_path(project)
    try:
        return parse(fp.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeDecodeError):
        return {}


def _quote(value: str) -> str:
    if value and re.fullmatch(r"[A-Za-z0-9_./:@%+,=-]+", value):
        return value
    # Single quotes are literal for every .env reader (docker compose, dotenv-expand, Vite). In double quotes
    # those readers expand `$NAME`, so a key like `pa$$word` reached the project's own tools changed.
    if "'" not in value:
        return f"'{value}'"
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _write(fp: Path, lines: list[str]) -> None:
    # Write a private temp file and rename it over .env: truncating .env in place lost every key in it when the
    # write failed halfway (full disk, a crash).
    if fp.is_symlink():  # a symlinked .env is written through to its target, so the link stays
        fp = fp.resolve()
    tmp = fp.with_name(f".{fp.name}.{os.getpid()}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write("".join(ln if ln.endswith("\n") else ln + "\n" for ln in lines))
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, fp)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def set_key(project: Path, key: str, value: str) -> Path:
    """Set `key` in the project's .env, replacing its line or appending one; other lines stay as they are."""
    if not _KEY_RE.match(key):
        raise ValueError(f"not a valid variable name: {key!r}")
    if "\n" in value or "\r" in value:
        raise ValueError("a value cannot span lines")
    fp = env_path(project)
    lines = fp.read_text(encoding="utf-8-sig").splitlines(keepends=True) if fp.is_file() else []
    new_line = f"{key}={_quote(value)}\n"
    for i in range(len(lines) - 1, -1, -1):  # the last line of a repeated key is the one readers use
        ln = lines[i]
        m = _LINE_RE.match(ln)
        if m and m.group(1) == key and not ln.lstrip().startswith("#"):
            lines[i] = new_line
            break
    else:
        lines.append(new_line)
    _write(fp, lines)
    return fp


def remove_key(project: Path, key: str) -> bool:
    fp = env_path(project)
    if not fp.is_file():
        return False
    lines = fp.read_text(encoding="utf-8-sig").splitlines(keepends=True)
    kept = [ln for ln in lines if not ((m := _LINE_RE.match(ln)) and m.group(1) == key and not ln.lstrip().startswith("#"))]
    if len(kept) == len(lines):
        return False
    _write(fp, kept)
    return True


def ensure_ignored(project: Path) -> bool:
    """Add `.env` to the project's .gitignore when the project is a git repo that does not ignore it yet.
    Returns True when the .gitignore was changed."""
    try:
        inside = subprocess.run(["git", "rev-parse", "--is-inside-work-tree"], cwd=project,
                                capture_output=True, text=True, timeout=5)
        if inside.returncode != 0:
            return False
        ignored = subprocess.run(["git", "check-ignore", "-q", ENV_NAME], cwd=project, capture_output=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return False
    if ignored.returncode == 0:
        return False
    gi = project / ".gitignore"
    prev = gi.read_text(encoding="utf-8") if gi.is_file() else ""
    gi.write_text(prev + ("" if not prev or prev.endswith("\n") else "\n") + ENV_NAME + "\n", encoding="utf-8")
    return True


def child_env(project: Path) -> dict[str, str]:
    """RAT's environment with the project's .env on top (the file wins: it is the setting made for this project)."""
    return {**os.environ, **read(project)}


@contextmanager
def use_project(project: Path) -> Iterator[None]:
    """Processes started through lifeline.popen inside this block get `project`'s .env."""
    token = _current.set(project)
    try:
        yield
    finally:
        _current.reset(token)


def current_env() -> dict[str, str] | None:
    """The environment for a spawn in the current project, or None outside `use_project`."""
    project = _current.get()
    return child_env(project) if project is not None else None
