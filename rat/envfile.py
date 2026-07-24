"""The project's .env file: read, set and remove keys, and hand them to the CLIs RAT starts.

Values set here go only to <project>/.env (mode 600, added to .gitignore) and to the environment of processes RAT
spawns for that project: agent CLIs, the project check and `!` commands. They never enter a prompt or a log.

`use_project(dir)` marks the project a turn runs for; `lifeline.popen` reads it, so every agent spawn inside the
turn gets the project's keys without each adapter passing them along. `use_space(dir, space)` marks that the turn runs
in a worktree of that project (a /tree step, the proof), so Python finds the worktree's code there.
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
_space: ContextVar[tuple[Path, Path] | None] = ContextVar("rat_env_space", default=None)
_no_push: ContextVar[bool] = ContextVar("rat_env_no_push", default=False)
_WEB = ("https://", "http://", "ssh://", "git@")  # how the address of a repository on another computer begins
# where a path begins and ends in a shell command or a text; `-I/x` and `file:///x` begin one too
_PATH_START = re.compile(r"(?:(?<![\w.~@%+*?/\\\]})-])|(?<=\s-\w)|(?<=://))(?:/(?!/)|~/|\$HOME/|\$\{HOME\}/)")
_PATH_END = r"(?![\w.~@%+*?\\\[{$-])"
_TEXT_PATH_END = rf"(?:{_PATH_END}|(?=\.(?:\s|$)))"  # a full stop ends a sentence, not a path
_HOME = re.compile(r"^(?:~|\$HOME|\$\{HOME\})(?=/|$)")
# the longest text that can be one path, by the quote it is in; no path is longer than 1024
_TOKENS = {"": re.compile(r"""(?:\\.|[^\s'"`;|&<>()\\])+"""), '"': re.compile(r'(?:\\.|[^"\\\n]){1,1024}'),
           "'": re.compile(r"[^'\n]{1,1024}"), "text": re.compile(r"[^\n]{1,1024}")}
_PYTHON_PROJECT = ("pyproject.toml", "setup.py", "setup.cfg")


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
    return _for_space({**os.environ, **read(project)})


def _named_by_pth(project: Path, space: Path) -> list[str]:
    """Folders that .pth files (editable installs) in the user's .venv, linked into the space, add to sys.path."""
    found: list[str] = []
    for venv in (space / name for name in (".venv", "venv")):
        if not venv.is_symlink() or os.path.realpath(venv) != os.path.realpath(project / venv.name):
            continue
        for pattern in ("lib/python*/site-packages/*.pth", "Lib/site-packages/*.pth"):
            for file in sorted(venv.glob(pattern)):
                try:
                    lines = file.read_text(encoding="utf-8").splitlines()
                except (OSError, ValueError):
                    continue
                found += [ln.strip() for ln in lines if os.path.isabs(ln.strip())]  # so no comment, no import line
    return found


def _for_space(env: dict[str, str]) -> dict[str, str]:
    """Inside `use_space`: `env` changed so that the space's code is imported. The .venv linked into it is the user's,
    and an editable install in there names the user's folder."""
    if (now := _space.get()) is None:
        return env
    project, space = now
    if "UV_NO_SYNC" not in env and (space / ".venv").is_symlink() and \
            os.path.realpath(space / ".venv") == os.path.realpath(project / ".venv"):
        env["UV_NO_SYNC"] = "1"  # `uv run` would point that install at the space, which is deleted later

    def mapped(entry: str) -> str:  # the same string when it is not in the project folder
        for root in (project.absolute(), project.resolve()):
            if Path(entry).is_relative_to(root):
                return str(space / Path(entry).relative_to(root))
        return entry

    paths = [mapped(entry) for entry in env["PYTHONPATH"].split(os.pathsep)] if env.get("PYTHONPATH") else []
    own = [mapped(entry) for entry in _named_by_pth(project, space) if mapped(entry) != entry]
    if not own and any((project / name).is_file() for name in _PYTHON_PROJECT):
        own = [str(space / "src" if (space / "src").is_dir() else space)]
    paths = own + paths
    if paths:
        env["PYTHONPATH"] = os.pathsep.join(dict.fromkeys(paths))
    return env


def command_in_space(cmd: str, project: Path, space: Path) -> str:
    """`cmd` with the project's own path replaced by that of `space`, a worktree of it: `cd /x/proj && pytest` would
    judge the user's folder. Whole paths only: not /x/proj2, not /y/x/proj."""
    return _move_paths(cmd, project, space.absolute(), shell=True)


def text_in_space(text: str, project: Path, space: Path) -> str:
    """The same for text that no shell reads, like a goal."""
    return _move_paths(text, project, space.absolute(), shell=False)


def command_from_space(cmd: str, project: Path, space: Path) -> str:
    """`cmd`, written for `space`, with the project's path in place of the space's, which is deleted later."""
    return _move_paths(cmd, space, project.absolute(), shell=True)


def text_from_space(text: str, project: Path, space: Path) -> str:
    return _move_paths(text, space, project.absolute(), shell=False)


def _move_paths(text: str, old: Path, new: Path, shell: bool) -> str:
    """`text` with `new` for every path that leads to `old`, however it is spelled: through a link, or from the home
    folder. A path that leads into `new` already stays."""
    real, real_new = Path(os.path.realpath(old)), Path(os.path.realpath(new))
    moves = {real: new}
    while real.name and real.name == real_new.name:  # both are the same subfolder of a repo: the repo's root moves too
        real, new, real_new = real.parent, new.parent, real_new.parent
        moves[real] = new
    moves.pop(Path("/"), None)
    out, done = [], 0
    for start in _PATH_START.finditer(text):
        if start.start() < done:
            continue
        quote = _open_quote(text[:start.start()]) if shell else "text"
        token = _TOKENS[quote].match(text, start.start())
        if token is None or (found := _leading_to(token[0], len(start[0]), moves, quote)) is None:
            continue
        end, root = found
        rest = _plain(token[0][end:], quote)
        if real_new.is_relative_to(root) and re.match(re.escape(f"/{real_new.relative_to(root)}") + _PATH_END, rest):
            continue
        out += [text[done:start.start()], _quoted(str(moves[root]), quote)]
        done = start.start() + end
    return "".join(out) + text[done:]


def _leading_to(token: str, at: int, roots: dict[Path, Path], quote: str) -> tuple[int, Path] | None:
    """Where the first part of `token` ends that leads to one of `roots`, and to which. Its first `at` characters are
    how it starts: "/", "~/" or "$HOME/"."""
    ends = [m.start() for m in re.finditer(_TEXT_PATH_END if quote == "text" else _PATH_END, token)]
    for end in ends:
        if end < at - (at > 1) or token.startswith("/..", end):  # `~` itself may be it, a bare "/" never
            continue
        path = _HOME.sub(lambda _: os.path.expanduser("~"), _plain(token[:end], quote), count=1)
        try:
            root = Path(os.path.realpath(path))
        except ValueError:  # a NUL byte: no path
            return None
        if root in roots:
            return end, root
    return None


def _open_quote(before: str) -> str:
    """The quote that a shell has open after reading `before`, or ""."""
    quote, i = "", 0
    while i < len(before):
        ch = before[i]
        if ch == "\\" and quote != "'":
            i += 1
        elif ch == quote:
            quote = ""
        elif not quote and ch in "'\"":
            quote = ch
        i += 1
    return quote


def _plain(path: str, quote: str) -> str:
    """`path` as the shell reads it."""
    if quote == "":
        return re.sub(r"\\(.)", r"\1", path)
    return re.sub(r'\\(["$`\\])', r"\1", path) if quote == '"' else path


def _quoted(path: str, quote: str) -> str:
    """`path` written so that the shell reads it back."""
    if quote == "":
        return re.sub(r"([^\w@%+=:,./-])", r"\\\1", path)
    if quote == '"':
        return re.sub(r'(["$`\\])', r"\\\1", path)
    return path.replace("'", "'\\''") if quote == "'" else path


@contextmanager
def use_project(project: Path) -> Iterator[None]:
    """Processes started through lifeline.popen inside this block get `project`'s .env."""
    token = _current.set(project)
    try:
        yield
    finally:
        _current.reset(token)


@contextmanager
def use_space(project: Path, space: Path | None) -> Iterator[None]:
    """Processes started inside this block run in `space`, a worktree of `project`; None: in the project itself.
    It holds for the current thread, and also inside a `use_project`."""
    token = _space.set((project, space.absolute()) if space is not None else None)
    try:
        yield
    finally:
        _space.reset(token)


@contextmanager
def no_push() -> Iterator[None]:
    """In processes started inside this block, `git push` to another computer fails; a fetch and a push to a folder
    still work. Nothing in the repository changes. Not covered: a remote with a push address of its own (`pushurl`)."""
    token = _no_push.set(True)
    try:
        yield
    finally:
        _no_push.reset(token)


def pushes_blocked() -> bool:
    return _no_push.get()


def _without_push(env: dict[str, str]) -> dict[str, str]:
    """`env` with git settings that send every push to an address git has no way to reach."""
    count = env.get("GIT_CONFIG_COUNT", "")
    first = int(count) if count.isdigit() else 0
    out = {**env, "GIT_CONFIG_COUNT": str(first + len(_WEB))}
    for n, start in enumerate(_WEB, first):
        out[f"GIT_CONFIG_KEY_{n}"], out[f"GIT_CONFIG_VALUE_{n}"] = "url.rat-order-no-push://.pushInsteadOf", start
    return out


def current_env() -> dict[str, str] | None:
    """The environment for a spawn in the current project or space, or with pushes blocked; None outside all three."""
    project = _current.get()
    env = None
    if project is not None:
        env = child_env(project)
    elif _space.get() is not None:
        env = _for_space(dict(os.environ))
    return _without_push(dict(os.environ) if env is None else env) if _no_push.get() else env
