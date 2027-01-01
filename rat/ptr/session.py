"""A child's session: its ref namespace, what it may write, its read log and its deref budget. External agent CLIs do
not pass environment variables the same way, so a session is bound to the child's folder (a /tree step's worktree);
RAT_PTR_NS overrides the folder binding. Also the report tool, which needs a session."""
from __future__ import annotations

import hashlib
import json
import os
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from pathlib import Path

from rat.ptr import settings
from rat.ptr.cards import card_for
from rat.ptr.contract import ChildBrief, OutputRef, ReadEntry, clip_words
from rat.ptr.errors import PtrError
from rat.ptr.events import log_event
from rat.ptr.hashing import KINDS, short_id
from rat.ptr.objects import ObjectStore
from rat.ptr.pointer import parse_pointer
from rat.ptr.tools import ToolContext, ToolResult

CHARGED = ("deref", "ask")  # the reads that count against the deref budget
BUDGET_MESSAGE = ("the deref budget of {budget:,} tokens is spent ({spent:,} read); use grep or peek on a pointer, "
                  "or ask about it, for a smaller read")


@dataclass(frozen=True)
class ChildSession:
    ns: str
    write_ns: tuple[str, ...]
    agent: str
    folder: Path                 # the leaf space path, or the chat's folder
    readlog: Path                # <store>/sessions/<sha12(ns)>.reads.jsonl
    deref_budget: int


def _sha12(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:12]


def _sessions(store: ObjectStore) -> Path:
    d = store.root / "sessions"
    d.mkdir(exist_ok=True)
    return d


def _binding(store: ObjectStore, folder: Path) -> Path:
    return _sessions(store) / f"{_sha12(str(Path(folder).resolve()))}.json"


def readlog_of(store: ObjectStore, ns: str) -> Path:
    return _sessions(store) / f"{_sha12(ns)}.reads.jsonl"


def open_session(store: ObjectStore, brief: ChildBrief, folder: Path) -> ChildSession:
    """Bind the folder to the brief's namespace, start an empty read log and pin the brief's inputs."""
    s = ChildSession(brief.ns, brief.write_ns or (brief.ns + "/",), brief.ns, Path(folder).resolve(),
                     readlog_of(store, brief.ns), brief.budget.deref_tokens)
    s.readlog.unlink(missing_ok=True)  # one attempt, one read log
    record = {**asdict(s), "folder": str(s.folder), "readlog": str(s.readlog), "pid": os.getpid(),
              "started": time.time()}
    _binding(store, s.folder).write_text(json.dumps(record), encoding="utf-8")
    store.pin(f"session-{brief.ns}", [i.oid for i in brief.inputs])
    return s


def close_session(store: ObjectStore, s: ChildSession) -> None:
    """Remove the folder binding and the pin file; the read log stays for the report."""
    _binding(store, s.folder).unlink(missing_ok=True)
    store.unpin(f"session-{s.ns}")


@contextmanager
def child_session(store: ObjectStore, brief: ChildBrief, folder: Path) -> Iterator[ChildSession]:
    s = open_session(store, brief, folder)
    try:
        yield s
    finally:
        close_session(store, s)


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def _from_file(fp: Path) -> ChildSession | None:
    try:
        d = json.loads(fp.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not _alive(int(d.get("pid") or 0)) and time.time() - float(d.get("started") or 0) > settings.session_ttl_s():
        return None  # left behind by a run that died
    return ChildSession(d["ns"], tuple(d["write_ns"]), d["agent"], Path(d["folder"]), Path(d["readlog"]),
                        int(d["deref_budget"]))


def current_session(workdir: Path, store: ObjectStore) -> ChildSession | None:
    """RAT_PTR_NS first, then the nearest registered folder at or above workdir."""
    ns = settings.session_ns()
    if ns:
        d = store.root / "sessions"
        for fp in sorted(d.glob("*.json")) if d.is_dir() else []:
            s = _from_file(fp)
            if s is not None and s.ns == ns:
                return s
        return ChildSession(ns, (ns + "/",), ns, Path(workdir).resolve(), readlog_of(store, ns),
                            settings.deref_budget())
    if not (store.root / "sessions").is_dir():
        return None
    here = Path(workdir).resolve()
    for folder in (here, *here.parents):
        fp = _binding(store, folder)
        if fp.is_file():
            s = _from_file(fp)
            if s is not None:
                return s
    return None


# ── the read log ─────────────────────────────────────────────────────────────

def _lines(s: ChildSession) -> list[dict]:
    try:
        text = s.readlog.read_text(encoding="utf-8")
    except OSError:
        return []
    out = []
    for line in text.splitlines():
        try:
            out.append(json.loads(line))
        except ValueError:
            continue
    return out


def read_entries(s: ChildSession) -> list[ReadEntry]:
    """One entry per object read, in first-read order, with the tokens charged for it."""
    seen: dict[str, ReadEntry] = {}
    for d in _lines(s):
        old = seen.get(d["oid"])
        path = (old.path if old else "") or d.get("path", "")
        seen[d["oid"]] = ReadEntry(d["oid"], "deref", path, (old.tokens if old else 0) + int(d.get("tokens") or 0))
    return list(seen.values())


def deref_spent(s: ChildSession) -> int:
    return sum(int(d.get("tokens") or 0) for d in _lines(s) if d.get("tool") in CHARGED)


def _path_of(store: ObjectStore, ptr: str | None, oid: str) -> str:
    if ptr:
        try:
            p = parse_pointer(ptr)
        except PtrError:
            p = None
        if p is not None and p.scheme == "repo":
            return p.target
    try:
        source = store.info(oid).source or ""
    except PtrError:
        return ""
    return source[len("repo:"):].rsplit("@", 1)[0] if source.startswith("repo:") else ""


def log_reads(store: ObjectStore, s: ChildSession, tool: str, result: ToolResult) -> None:
    rows = []
    for i, oid in enumerate(result.read):
        tokens = result.tokens if i == 0 and tool in CHARGED else 0
        rows.append(json.dumps({"oid": oid, "ptr": result.ptr, "path": _path_of(store, result.ptr, oid),
                                "tokens": tokens, "tool": tool}))
    if rows:
        with s.readlog.open("a", encoding="utf-8") as fh:
            fh.write("\n".join(rows) + "\n")


def over_budget(store: ObjectStore, s: ChildSession) -> PtrError | None:
    spent = deref_spent(s)
    if spent < s.deref_budget:
        return None
    log_event(store, "budget_refused", ns=s.ns)
    return PtrError("BUDGET", BUDGET_MESSAGE.format(budget=s.deref_budget, spent=spent),
                    {"spent": spent, "budget": s.deref_budget})


# ── the report tool ──────────────────────────────────────────────────────────

def _output(ctx: ToolContext, item: str) -> OutputRef:
    text, kind = item, ""
    head, _, tail = item.rpartition("=")
    if head and tail in KINDS and not head.endswith("#sym"):
        text, kind = head, tail
    card = card_for(ctx.store, text, workdir=ctx.workdir)
    return OutputRef(card.ptr, kind or card.kind, card.summary)


def report(ctx: ToolContext, summary: str, output: list[str] | None = None, status: str = "done") -> ToolResult:
    """Save this child's report draft under <ns>/report-draft; a repeat call replaces it. The harness finalizes it."""
    s = ctx.session
    if s is None:
        raise PtrError("NO_SESSION", "report works only inside a child session (a /tree step or a child chat)")
    outs = [_output(ctx, item) for item in output or []]
    draft = {"summary": clip_words(summary), "outputs": [asdict(o) for o in outs], "status": status}
    oid = ctx.store.put_blob(json.dumps(draft, ensure_ascii=False, sort_keys=True), "json",
                             title=f"report draft {s.ns}", created_by=s.ns)
    name = f"{s.ns}/report-draft"
    ctx.store.ref_set(name, oid, ctx.store.ref_get(name), by=s.ns)  # always logged: the harness counts the moves
    return ToolResult(True, f"report saved for {s.ns} ({len(outs)} outputs); the harness finalizes it",
                      f"ptr://ref/{name}@{short_id(oid)}", oid)


def draft_moves(store: ObjectStore, ns: str) -> int:
    """How often the draft was written; a draft written during an attempt moved it."""
    return len(store.reflog(f"{ns}/report-draft", limit=1_000_000))


def load_draft(store: ObjectStore, ns: str) -> dict | None:
    oid = store.ref_get(f"{ns}/report-draft")
    return None if oid is None else json.loads(store.get(oid))
