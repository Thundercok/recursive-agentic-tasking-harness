"""Garbage collection of the pointer store: mark and sweep, plus eviction of the derived cache. Run only by
`rat ptr gc` (never automatically in Phase 1).

Roots: every ref's current oid, the oids of the last 50 reflog entries per ref, every oid in pins/*.json, and every
object created or used within the grace period. Marking follows tree entries, meta.raw_of and derived inputs; a
derived output is kept while all its inputs are. A swept object's meta row keeps its title 30 more days, so deref can
answer GONE with the summary.
"""
from __future__ import annotations

import fcntl
import json
import time
from dataclasses import dataclass

from rat.ptr import settings
from rat.ptr.errors import PtrError
from rat.ptr.objects import ObjectStore

REFLOG_KEEP = 50
GONE_META_DAYS = 30
DAY = 86_400.0


@dataclass
class GcReport:
    marked: int
    swept: int
    swept_bytes: int
    derived_evicted: int
    kept_by_grace: int


def _roots(store: ObjectStore, cutoff: float) -> tuple[set[str], set[str]]:
    """(strong roots, objects kept only for being recent)."""
    db = store._db
    roots = {r[0] for r in db.execute("SELECT oid FROM refs")}
    for (name,) in db.execute("SELECT name FROM refs").fetchall():
        for e in store.reflog(name, REFLOG_KEEP):
            roots.update(o for o in (e["old"], e["new"]) if o)
    for pin in (store.root / "pins").glob("*.json"):
        try:
            roots.update(str(o) for o in json.loads(pin.read_text(encoding="utf-8")))
        except (OSError, ValueError) as exc:
            raise PtrError("BAD_INPUT", f"unreadable pin {pin.name}: {exc}") from exc
    recent = {r[0] for r in db.execute("SELECT oid FROM objects WHERE MAX(created, last_used) >= ?", (cutoff,))}
    return roots, recent


def _mark(store: ObjectStore, roots: set[str], derived: list[tuple[str, list[str], str]]) -> set[str]:
    db = store._db
    types = dict(db.execute("SELECT oid, type FROM objects").fetchall())
    raw_of = {o: r for o, r in db.execute("SELECT oid, raw_of FROM meta WHERE raw_of != ''")}
    by_output: dict[str, list[list[str]]] = {}
    for _action, inputs, output in derived:
        by_output.setdefault(output, []).append(inputs)
    marked: set[str] = set()
    stack = [o for o in roots if o in types]
    while True:
        while stack:
            oid = stack.pop()
            if oid in marked or oid not in types:
                continue
            marked.add(oid)
            if types[oid] == "tree":
                stack.extend(e[2] for e in store.tree_entries(oid))
            if oid in raw_of:
                stack.append(raw_of[oid])
            for inputs in by_output.get(oid, []):
                stack.extend(inputs)
        # a derived output lives while all its inputs do (the cache stays useful)
        stack = [out for _a, inputs, out in derived if out not in marked and out in types
                 and all(i in marked for i in inputs)]
        if not stack:
            return marked


def _evict_derived(store: ObjectStore, dry_run: bool) -> tuple[int, list[tuple[str, list[str], str]]]:
    db = store._db
    rows = db.execute("SELECT d.action, d.inputs, d.output, COALESCE(o.size, 0) FROM derived d "
                      "LEFT JOIN objects o ON o.oid = d.output ORDER BY d.last_used ASC").fetchall()
    total, cap, evicted = sum(r[3] for r in rows), settings.derived_max_bytes(), []
    for action, _inputs, _output, size in rows:
        if total <= cap:
            break
        evicted.append(action)
        total -= size
    if evicted and not dry_run:
        db.executemany("DELETE FROM derived WHERE action=?", [(a,) for a in evicted])
    kept = [(a, json.loads(i), o) for a, i, o, _s in rows if a not in set(evicted)]
    return len(evicted), kept


def _sweep(store: ObjectStore, doomed: list[tuple[str, int]], now: float) -> None:
    db = store._db
    for oid, _size in doomed:
        store.path_of(oid).unlink(missing_ok=True)
    db.executemany("DELETE FROM objects WHERE oid=?", [(o,) for o, _s in doomed])
    db.executemany("UPDATE meta SET gone=? WHERE oid=?", [(now, o) for o, _s in doomed])
    db.execute("DELETE FROM meta WHERE gone IS NOT NULL AND (COALESCE(title, '') = '' OR gone < ?)",
               (now - GONE_META_DAYS * DAY,))
    gone = {o for o, _s in doomed}
    rows = db.execute("SELECT action, inputs, output FROM derived").fetchall()
    dead = [(a,) for a, i, o in rows if o in gone or any(x in gone for x in json.loads(i))]
    db.executemany("DELETE FROM derived WHERE action=?", dead)
    db.executemany("DELETE FROM repo_map WHERE oid=?", [(o,) for o in gone])


def gc(store: ObjectStore, *, grace_days: float | None = None, dry_run: bool = False,
       now: float | None = None) -> GcReport:
    """Sweep what nothing reaches. Holds <store>/gc.lock for the whole run."""
    now = time.time() if now is None else now
    grace = settings.gc_grace_days() if grace_days is None else grace_days
    with open(store.root / "gc.lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise PtrError("DENIED", "another gc is running on this store") from exc
        evicted, derived = _evict_derived(store, dry_run)
        roots, recent = _roots(store, now - grace * DAY)
        strong = _mark(store, roots, derived)
        marked = _mark(store, roots | recent, derived)
        sizes = store._db.execute("SELECT oid, size FROM objects").fetchall()
        doomed = [(o, s) for o, s in sizes if o not in marked]
        if not dry_run:
            _sweep(store, doomed, now)
    return GcReport(marked=len(marked), swept=len(doomed), swept_bytes=sum(s for _o, s in doomed),
                    derived_evicted=evicted, kept_by_grace=len(marked - strong))
