"""Which chats of one project touch the same code: the same file, or a file the other one imports directly.

Read from the diffs RAT already keeps with each turn; no model call, no git call. Used for the one-line note in the prompt
(`note_for_turn`) and for the board (`couplings`).
"""
from __future__ import annotations

import os
import re
import time
from collections.abc import Callable, Iterable, Sequence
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
_RUST_PATH = re.compile(r"(?<![\w:])(crate|super|self)((?:::\w+)*)(?:::(\{|\*))?")
_RUST_MOD = re.compile(r"^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?mod[ \t]+(\w+)[ \t]*;", re.M)
_C_INCLUDE = re.compile(r'^[ \t]*#[ \t]*include[ \t]*"([^"\n]+)"', re.M)
_C_ENDS = (".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh", ".m", ".mm")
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
    """Chat `by` changed `files`; chat `to` changed them too, or changed a file that imports them."""
    by: str
    to: str
    kind: str  # "same_file" or "import_dep"
    files: tuple[str, ...]


@dataclass(frozen=True)
class Told:
    """A note already given on a conversation, in the shape `prompt_cache.record_radar_targets` stores."""
    rel_path: str
    symbol: str


def epoch(timestamp: str) -> float:
    """A turn's timestamp in seconds, 0 when it cannot be read."""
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
        if len(turns) < want or want >= _TURNS_PER_CHAT or epoch(turns[0].timestamp) < since:
            return turns
        want = min(want * 3, _TURNS_PER_CHAT)


def recent_edits(store: WorkspaceStore, project: Path, hours: float = WINDOW_HOURS, now: float | None = None) -> list[Edit]:
    """Every turn of the project's chats that changed files in the last `hours`, the newest first."""
    since = (now or time.time()) - hours * 3600
    out: list[Edit] = []
    for chat in store.list_chats(project, include_archived=True):  # put away, but its edits are still in the repo
        if epoch(chat.updated_at) < since:
            continue
        for t in _turns_since(store, project, chat.chat_id, since):
            at = epoch(t.timestamp)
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


def _group(text: str, start: int) -> list[str]:
    """The first name of each entry in a `{a, b::{c, d}, self}` that opens just before `start`."""
    names, word, depth = [], "", 1
    for ch in text[start:start + 4000]:
        depth += (ch == "{") - (ch == "}")
        if depth == 0 or (ch == "," and depth == 1):
            names.append(word)
            word = ""
            if depth == 0:
                break
        elif depth == 1:
            word += ch
    return [m.group(0) for n in names if (m := re.match(r"\w+", n.strip()))]


def _rust_imports(root: Path, rel: str, text: str) -> set[str]:
    """`mod x;` and the paths that start with crate, super or self. Another crate is not followed."""
    text = re.split(r"^[ \t]*mod tests? \{", text, maxsplit=1, flags=re.M)[0]  # there, `super` is this file
    here = Path(rel)
    inside = here.parent if here.stem in ("mod", "main", "lib") else here.parent / here.stem  # where its submodules are
    src = next((p for p in here.parents if p.name == "src"), here.parent)

    def _module(folder: Path) -> str:  # the file that is the module `folder`
        ways = [folder / "main.rs", folder / "lib.rs"] if folder == src else [folder / "mod.rs", folder.with_suffix(".rs")]
        return next((w.as_posix() for w in ways if (root / w).is_file()), "")

    def _resolve(folder: Path, names: list[str]) -> str:  # names past the last module are items inside it
        found = ""
        for name in names:
            folder = folder / name
            nxt = _module(folder)
            if not nxt:
                break
            found = nxt
        return found

    out = {_resolve(inside, [name]) for name in _RUST_MOD.findall(text)}
    for m in _RUST_PATH.finditer(text):
        names = [n for n in m.group(2).split("::") if n]
        base = {"crate": src, "self": inside, "super": inside.parent}[m.group(1)]
        while names[:1] == ["super"]:
            base, names = base.parent, names[1:]
        ends = [[*names, n] for n in _group(text, m.end())] if m.group(3) == "{" else [names]
        out |= {_resolve(base, e) or _module(base) for e in ends if e or m.group(3)}
    return out


def _c_imports(root: Path, rel: str, text: str) -> set[str]:
    """`#include "x.h"`, looked for beside the file and then up the tree, with the x.c that holds what x.h declares."""
    out: set[str] = set()
    for name in _C_INCLUDE.findall(text):
        for up in Path(rel).parents:
            hit = next((h for d in ("", "include", "src", "inc")
                        if (root / (h := os.path.normpath(up / d / name).replace(os.sep, "/"))).is_file()), "")
            if hit:
                stem = os.path.splitext(hit)[0]
                out |= {hit, *(stem + end for end in (".c", ".cc", ".cpp", ".m") if (root / (stem + end)).is_file())}
                break
    return out


@lru_cache(maxsize=1024)
def _scanned(root: Path, rel: str, mtime: int, size: int) -> frozenset[str]:
    text = _source(str(root / rel), mtime, size)
    found = _rust_imports(root, rel, text) if rel.endswith(".rs") else _c_imports(root, rel, text)
    return frozenset(f for f in found if f and f != rel and not f.startswith(".."))


def imports_of(root: Path, rel: str) -> frozenset[str]:
    """The project's own files that `rel` imports directly: Python, JS and TS (relative), Rust, C and C++."""
    path = root / rel
    try:
        st = path.stat()
    except OSError:
        return frozenset()
    if rel.endswith((".rs", *_C_ENDS)):
        return _scanned(root, rel, st.st_mtime_ns, st.st_size)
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
    base = str(root)  # plain strings: a board asks for some 30,000 of these, and as Path objects they took half its time
    return frozenset(w for w in dict.fromkeys(ways) if w != rel and not w.startswith("..") and os.path.isfile(f"{base}/{w}"))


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


def couplings(project: Path, edits: Sequence[Edit], imports: Callable[[str], frozenset[str]] | None = None) -> list[Coupling]:
    """Which chats in `edits` (the newest first) touched the same code. A pair that changed the same file is reported
    once, from the chat that changed it last; its imports then add nothing. `imports` is a caller's cached
    `imports_of(project, …)`, so one request reads a file's imports once."""
    imports = imports or (lambda rel: imports_of(project, rel))
    chats: dict[str, list[str]] = {}
    for e in edits:
        chats[e.chat_id] = list(dict.fromkeys([*chats.get(e.chat_id, []), *e.files]))
    needs = {cid: {i for f in files for i in imports(f)} for cid, files in chats.items()}
    ids = list(chats)
    out: list[Coupling] = []
    for n, a in enumerate(ids):
        for b in ids[n + 1:]:
            if both := [f for f in chats[a] if f in chats[b]]:
                by = next(e.chat_id for e in edits if e.chat_id in (a, b) and both[0] in e.files)
                out.append(Coupling(by, b if by == a else a, "same_file", tuple(both)))
                continue
            for x, y in ((a, b), (b, a)):
                if used := [f for f in chats[x] if f in needs[y]]:
                    out.append(Coupling(x, y, "import_dep", tuple(used)))
    return out
