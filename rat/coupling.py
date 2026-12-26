"""Which chats of one project touch the same code: the same file, or a file the other one imports directly.

Read from the diffs RAT already keeps with each turn; no model call, no git call. Used for the one-line note in the prompt
(`note_for_turn`) and for the board (`couplings`).
"""
from __future__ import annotations

import os
import re
import time
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime
from functools import lru_cache
from pathlib import Path

from rat.ledger import DIFF_FILE_RE
from rat.pastes import collapse
from rat.store import SessionTurn, WorkspaceStore

WINDOW_HOURS = 24
_TURNS_PER_CHAT = 96  # at most, read from the end of each chat's file
_MAX_SOURCE = 400_000  # bytes; a bigger file is generated or data, not something to scan for imports
_COMMON_NAMES = frozenset({"__init__.py", "index.ts", "index.tsx", "index.js", "main.py", "README.md"})

_PY_IMPORT = re.compile(r"^[ \t]*(?:from[ \t]+([.\w]+)[ \t]+import[ \t]+(\([^)]*\)|[^\n#]+)|import[ \t]+([^\n#]+))", re.M)
_JS_IMPORT = re.compile(r"""(?:\bfrom\s*|\brequire\(\s*|\bimport\s*\(?\s*)["'](\.{1,2}/[^"'\n]+)["']""")
_JS_ENDS = ("", ".ts", ".tsx", ".js", ".jsx", ".mjs", "/index.ts", "/index.tsx", "/index.js")


@dataclass(frozen=True)
class Edit:
    """One turn that changed files."""
    chat_id: str
    title: str
    at: float  # when the turn was saved, seconds since the epoch
    files: tuple[str, ...]
    asked: str
    check: bool | None  # the project check after it: passed, failed, or None when none ran


@dataclass(frozen=True)
class Coupling:
    """Two chats that touched the same code. For an import, `a_file` imports `b_file`; else they are the same file."""
    a: str
    b: str
    kind: str  # "file" or "import"
    a_file: str
    b_file: str


@dataclass(frozen=True)
class Told:
    """A note already given on a conversation, in the shape `prompt_cache.record_radar_targets` stores."""
    rel_path: str
    symbol: str


def _seconds(timestamp: str) -> float:
    try:
        return datetime.fromisoformat(timestamp).timestamp()
    except ValueError:
        return 0.0


def _first_line(text: str, cap: int) -> str:
    line = " ".join((collapse(text).strip().splitlines() or [""])[0].split())
    return line if len(line) <= cap else line[:cap - 1] + "…"


def files_of(turn: SessionTurn) -> tuple[str, ...]:
    found = (m.group(1).strip() for m in DIFF_FILE_RE.finditer(turn.change or ""))
    return tuple(dict.fromkeys(f for f in found if f and f != "/dev/null"))


def _turns_since(store: WorkspaceStore, project: Path, chat_id: str, since: float) -> list[SessionTurn]:
    """The chat's last turns back to `since`. Diffs make these files large, so it reads a few and then more if needed."""
    want = 4
    while True:
        turns = store.load_turns(project, chat_id=chat_id, limit=want)
        if len(turns) < want or want >= _TURNS_PER_CHAT or _seconds(turns[0].timestamp) < since:
            return turns
        want = min(want * 3, _TURNS_PER_CHAT)


def recent_edits(store: WorkspaceStore, project: Path, hours: float = WINDOW_HOURS, now: float | None = None) -> list[Edit]:
    """Every turn of the project's chats that changed files in the last `hours`, the newest first."""
    since = (now or time.time()) - hours * 3600
    out: list[Edit] = []
    for chat in store.list_chats(project, include_archived=True):  # put away, but its edits are still in the repo
        if _seconds(chat.updated_at) < since:
            continue
        for t in _turns_since(store, project, chat.chat_id, since):
            at = _seconds(t.timestamp)
            files = files_of(t) if at >= since else ()
            if files:
                out.append(Edit(chat.chat_id, chat.title or chat.chat_id[:8], at, files, _first_line(t.prompt, 70),
                                t.check_passed))
    return sorted(out, key=lambda e: e.at, reverse=True)


@lru_cache(maxsize=1024)
def _source(path: str, _mtime: int, size: int) -> str:
    if size > _MAX_SOURCE:
        return ""
    try:
        return Path(path).read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return ""


def _py_targets(rel: str, text: str) -> Iterable[str]:
    here = Path(rel).parent.parts
    for m in _PY_IMPORT.finditer(text):
        if m.group(3):  # import a.b, c as d
            for name in m.group(3).split(","):
                yield name.split(" as ")[0].strip().replace(".", "/")
            continue
        mod = m.group(1)
        dots = len(mod) - len(mod.lstrip("."))
        base = list(here[:len(here) - (dots - 1)]) if dots else []
        base += [p for p in mod.lstrip(".").split(".") if p]
        yield "/".join(base)
        for name in m.group(2).strip("()").split(","):  # `from pkg import module`
            yield "/".join([*base, name.split(" as ")[0].strip()])


def imports_of(root: Path, rel: str) -> frozenset[str]:
    """The project's own files that `rel` imports directly (Python, and relative imports in JS and TS)."""
    path = root / rel
    try:
        st = path.stat()
    except OSError:
        return frozenset()
    if rel.endswith((".py", ".pyi")):
        text = _source(str(path), st.st_mtime_ns, st.st_size)
        ways = [f"{top}{t}{end}" for t in _py_targets(rel, text) if t for top in ("", "src/") for end in (".py", "/__init__.py")]
    elif rel.endswith((".ts", ".tsx", ".js", ".jsx", ".mjs")):
        text = _source(str(path), st.st_mtime_ns, st.st_size)
        ways = []
        for m in _JS_IMPORT.finditer(text):
            target = os.path.normpath(os.path.join(os.path.dirname(rel), m.group(1))).replace(os.sep, "/")
            ways += [target + end for end in _JS_ENDS]
    else:
        return frozenset()
    return frozenset(w for w in dict.fromkeys(ways) if w != rel and not w.startswith("..") and (root / w).is_file())


def _ago(seconds: float) -> str:
    minutes = max(1, round(seconds / 60))
    return f"{minutes} min ago" if minutes < 60 else f"{round(minutes / 60)} h ago"


def note_for_turn(store: WorkspaceStore, project: Path, chat_id: str, prompt: str, my_files: Sequence[str],
                  seen: Iterable[tuple[str, str]] = (), now: float | None = None) -> tuple[str, list[Told]]:
    """One line for the agent when another chat changed code this turn is about, and what to remember as told.

    `my_files`: files this chat works on. A file the prompt names counts too. An edit is left out when this chat edited
    the same file after it, or was told about it on this conversation (`seen`).
    """
    now = now or time.time()
    edits = recent_edits(store, project, now=now)
    others = [e for e in edits if e.chat_id != chat_id]
    if not others:
        return "", []
    told = set(seen)
    mine_at: dict[str, float] = {}
    for e in edits:
        if e.chat_id == chat_id:
            for f in e.files:
                mine_at[f] = max(e.at, mine_at.get(f, 0.0))
    words = set(re.findall(r"[\w./-]+", prompt))
    named = {f for e in others for f in e.files
             if f in words or (os.path.basename(f) in words and os.path.basename(f) not in _COMMON_NAMES)}
    mine = list(dict.fromkeys([*my_files, *named]))

    same: list[tuple[Edit, str, str]] = []
    linked: list[tuple[Edit, str, str]] = []
    done: set[str] = set()
    for e in others:  # the newest first, so each file is reported once, with its last change
        for f in e.files:
            key = (f"edit:{e.chat_id}:{int(e.at)}".lower(), f.lower())
            if f in done or key in told or e.at <= mine_at.get(f, 0.0):
                continue
            done.add(f)
            if f in mine:
                same.append((e, f, ""))
            elif user := next((m for m in mine if f in imports_of(project, m)), None):
                linked.append((e, f, f", which {user} imports"))
            elif used := next((m for m in mine if m in imports_of(project, f)), None):
                linked.append((e, f, f", which imports {used}"))
    hits = same + linked
    if not hits:
        return "", []
    e, f, how = hits[0]
    check = {True: "its check passed", False: "its check FAILED", None: "no check ran"}[e.check]
    more = f" {len(hits) - 1} more file(s) like this: {', '.join(h[1] for h in hits[1:4])}." if len(hits) > 1 else ""
    line = (f"[OTHER CHAT] \"{_first_line(e.title, 40)}\" changed {f}{how}, {_ago(now - e.at)} (asked: \"{e.asked}\"); "
            f"{check}. Read it again before you build on it.{more}")
    return line, [Told(f"edit:{h[0].chat_id}:{int(h[0].at)}", h[1]) for h in hits]


def couplings(project: Path, edits: Sequence[Edit]) -> list[Coupling]:
    """Every pair of chats in `edits` that touched the same code, once per pair and file."""
    chats: dict[str, list[str]] = {}
    for e in edits:
        chats[e.chat_id] = list(dict.fromkeys([*chats.get(e.chat_id, []), *e.files]))
    ids = sorted(chats)
    imports = {f: imports_of(project, f) for f in dict.fromkeys(f for fs in chats.values() for f in fs)}
    out: list[Coupling] = []
    for i, a in enumerate(ids):
        for b in ids[i + 1:]:
            both = set(chats[a]) & set(chats[b])
            out += [Coupling(a, b, "file", f, f) for f in chats[a] if f in both]
            for x, y in ((a, b), (b, a)):
                out += [Coupling(x, y, "import", f, g) for f in chats[x] for g in chats[y]
                        if g in imports[f] and f not in both and g not in both]
    return out
