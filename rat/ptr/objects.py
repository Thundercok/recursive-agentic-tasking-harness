"""ObjectStore: the content-addressed object files plus a SQLite index (objects, meta, derived, refs, reflog, repo_map).

One store per project: <main checkout>/.rat/objects, found through `git rev-parse --git-common-dir`, so every worktree of
the repo (/tree leaf spaces, child chats) shares it and siblings dedupe. RAT_PTR_STORE overrides it; outside git it is
<workdir>/.rat/objects. Pointers are store-local. Layout under the store folder:

    .gitignore                 "*": no project's own .gitignore needs editing
    objects/<2 hex>/<62 hex>   object bytes, zlib-compressed; the name is the id without "sha256:"
    objects/tmp/               writes in flight; os.replace moves them into place
    index.sqlite               WAL mode, busy_timeout 5000
    pins/<holder>.json         GC roots a live run writes (a list of oids), removed when it ends
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import subprocess
import time
import uuid
import zlib
from dataclasses import dataclass
from pathlib import Path

from rat.ptr import hashing, settings
from rat.ptr.errors import PtrError
from rat.tokens import estimate_tokens

SCHEMA_VERSION = 1
SCHEMA = """
CREATE TABLE IF NOT EXISTS objects (oid TEXT PRIMARY KEY, type TEXT NOT NULL, kind TEXT, size INTEGER NOT NULL,
                                    tokens INTEGER NOT NULL, created REAL NOT NULL, last_used REAL NOT NULL);
CREATE TABLE IF NOT EXISTS meta (oid TEXT PRIMARY KEY, title TEXT, created_by TEXT, taint TEXT, raw_of TEXT,
                                 source TEXT, gone REAL);
CREATE TABLE IF NOT EXISTS derived (action TEXT PRIMARY KEY, fn TEXT, fn_version INTEGER, model TEXT, params TEXT,
                                    inputs TEXT, output TEXT NOT NULL, created REAL, last_used REAL);
CREATE TABLE IF NOT EXISTS refs (name TEXT PRIMARY KEY, oid TEXT NOT NULL, updated REAL, updated_by TEXT);
CREATE TABLE IF NOT EXISTS reflog (id INTEGER PRIMARY KEY, name TEXT, old TEXT, new TEXT, at REAL, by TEXT);
CREATE TABLE IF NOT EXISTS repo_map (gitsha TEXT, path TEXT, oid TEXT, PRIMARY KEY (gitsha, path));
"""
REF_RE = re.compile(r"^[a-z0-9][a-z0-9._-]*(/[a-z0-9._-]+)*$")
_PREFIX_RE = re.compile(r"^sha256:[0-9a-f]{8,64}$")
_TMP_MAX_AGE = 3600.0


@dataclass(frozen=True)
class ObjectInfo:
    oid: str
    type: str
    kind: str | None
    size: int
    tokens: int
    title: str = ""
    created_by: str = ""
    taint: str = ""
    created: float = 0.0
    source: str = ""
    raw_of: str = ""


def _git_out(workdir: Path, *args: str) -> str:
    try:
        out = subprocess.run(["git", "-C", str(workdir), *args], capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.SubprocessError):
        return ""
    return out.stdout.strip() if out.returncode == 0 else ""


def default_workdir() -> Path:
    return Path(settings.workdir_override() or Path.cwd())


def store_root(workdir: Path) -> Path:
    """RAT_PTR_STORE if set; else <main checkout>/.rat/objects; else <workdir>/.rat/objects outside git."""
    override = settings.store_override()
    if override:
        return Path(override).expanduser()
    common = _git_out(workdir, "rev-parse", "--path-format=absolute", "--git-common-dir")
    if common and Path(common).name == ".git":
        return Path(common).parent / ".rat" / "objects"
    top = _git_out(workdir, "rev-parse", "--show-toplevel")  # a bare repo or a submodule (.git/modules/...)
    return Path(top or workdir).resolve() / ".rat" / "objects"


def check_ref_name(name: str) -> None:
    if len(name) > 200 or not REF_RE.match(name):
        raise PtrError("BAD_PTR", f"bad ref name {name!r}: lowercase a-z 0-9 . _ - parts joined by /, at most 200 chars")


class ObjectStore:
    """The store in folder `root`. Safe to use from several processes at once. Adapters use for_workdir()."""

    def __init__(self, root: Path) -> None:
        self.root = Path(root)
        for sub in ("objects/tmp", "pins"):
            (self.root / sub).mkdir(parents=True, exist_ok=True)
        ignore = self.root / ".gitignore"
        if not ignore.exists():
            ignore.write_text("*\n", encoding="utf-8")
        self._db = sqlite3.connect(self.root / "index.sqlite", timeout=5.0, isolation_level=None)
        self._db.execute("PRAGMA busy_timeout=5000")
        self._db.execute("PRAGMA journal_mode=WAL")
        if self._db.execute("PRAGMA user_version").fetchone()[0] != SCHEMA_VERSION:
            self._db.executescript(SCHEMA)
            self._db.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
        self._clean_tmp()

    @classmethod
    def for_workdir(cls, workdir: Path | None = None) -> ObjectStore:
        """The project's store for `workdir` (default RAT_PTR_WORKDIR, else the current folder)."""
        return cls(store_root(Path(workdir) if workdir else default_workdir()))

    def close(self) -> None:
        self._db.close()

    def __enter__(self) -> ObjectStore:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    # -- files

    def path_of(self, oid: str) -> Path:
        hexid = oid.removeprefix(hashing.PREFIX)
        return self.root / "objects" / hexid[:2] / hexid[2:]

    def _clean_tmp(self) -> None:
        cutoff = time.time() - _TMP_MAX_AGE
        for p in (self.root / "objects" / "tmp").iterdir():
            try:
                if p.stat().st_mtime < cutoff:
                    p.unlink()
            except OSError:
                continue  # another process moved or removed it

    def _write_file(self, oid: str, data: bytes) -> None:
        path = self.path_of(oid)
        if path.exists():
            return  # same id, same bytes: never rewritten
        path.parent.mkdir(exist_ok=True)
        tmp = self.root / "objects" / "tmp" / uuid.uuid4().hex
        try:
            with open(tmp, "wb") as f:
                f.write(zlib.compress(data))
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)

    # -- objects

    def _put(self, obj_type: str, kind: str | None, data: bytes, *, title: str = "", created_by: str = "",
             taint: str = "", source: str = "", raw_of: str = "") -> str:
        oid = hashing.object_id(obj_type, data)
        self._write_file(oid, data)
        now = time.time()
        tokens = estimate_tokens(data.decode("utf-8", "replace"))
        self._db.execute("INSERT INTO objects VALUES (?,?,?,?,?,?,?) ON CONFLICT(oid) DO UPDATE SET last_used=?",
                         (oid, obj_type, kind, len(data), tokens, now, now, now))
        self._db.execute(
            "INSERT INTO meta VALUES (?,?,?,?,?,?,NULL) ON CONFLICT(oid) DO UPDATE SET "
            "title=COALESCE(NULLIF(meta.title,''), excluded.title), "
            "created_by=COALESCE(NULLIF(meta.created_by,''), excluded.created_by), "
            "taint=COALESCE(NULLIF(meta.taint,''), excluded.taint), "
            "raw_of=COALESCE(NULLIF(meta.raw_of,''), excluded.raw_of), "
            "source=COALESCE(NULLIF(meta.source,''), excluded.source), gone=NULL",
            (oid, title, created_by, taint, raw_of, source))
        return oid

    def put_blob(self, data: bytes | str, kind: str, *, title: str = "", created_by: str = "",
                 taint: str = "", source: str = "") -> str:
        """Store `data` normalized for `kind`; returns its oid. Idempotent. Non-UTF-8 text is stored as kind bytes."""
        raw = data.encode("utf-8") if isinstance(data, str) else bytes(data)
        limit = settings.max_blob_bytes()
        if len(raw) > limit:
            raise PtrError("TOO_LARGE", f"{len(raw):,} bytes is over RAT_PTR_MAX_BLOB_MB ({limit:,} bytes)",
                           {"size": len(raw), "limit": limit})
        try:
            norm = hashing.normalize(raw, kind)
        except UnicodeDecodeError:
            kind, norm = "bytes", raw
        meta = {"title": title, "created_by": created_by, "taint": taint, "source": source}
        raw_of = ""
        if kind == "log" and norm != raw:
            raw_of = self._put("blob", "bytes", raw, created_by=created_by, taint=taint, source=source)
        oid = self._put("blob", kind, norm, raw_of=raw_of, **meta)
        if kind == "log":
            scrubbed = hashing.scrub(norm)
            if scrubbed != norm:
                out = self._put("blob", "log", scrubbed, created_by="scrub", taint=taint)
                self.derived_put("scrub", 1, "", {}, [oid], out)
        return oid

    def put_tree(self, entries: list[tuple[str, str, str]], *, title: str = "", created_by: str = "") -> str:
        for name, _kind, oid in entries:
            if not name or "/" in name:
                raise PtrError("BAD_INPUT", f"bad tree entry name {name!r}")
            self.info(oid)
        return self._put("tree", "tree", hashing.tree_canonical(entries), title=title, created_by=created_by)

    def _gone(self, oid: str) -> PtrError:
        row = self._db.execute("SELECT title FROM meta WHERE oid=?", (oid,)).fetchone()
        if row is not None:
            return PtrError("GONE", f"{hashing.short_id(oid)} was garbage-collected", {"summary": row[0] or ""})
        return PtrError("NOT_FOUND", f"no object {hashing.short_id(oid)}")

    def get(self, oid: str) -> bytes:
        try:
            return zlib.decompress(self.path_of(oid).read_bytes())
        except FileNotFoundError:
            raise self._gone(oid) from None

    def info(self, oid: str) -> ObjectInfo:
        row = self._db.execute(
            "SELECT o.oid, o.type, o.kind, o.size, o.tokens, m.title, m.created_by, m.taint, o.created, m.source, "
            "m.raw_of FROM objects o LEFT JOIN meta m ON m.oid = o.oid WHERE o.oid=?", (oid,)).fetchone()
        if row is None:
            raise self._gone(oid)
        return ObjectInfo(*row[:5], *(v or "" for v in row[5:8]), row[8], row[9] or "", row[10] or "")

    def tree_entries(self, oid: str) -> list[tuple[str, str, str]]:
        if self.info(oid).type != "tree":
            raise PtrError("BAD_PTR", f"{hashing.short_id(oid)} is not a tree")
        return [tuple(e) for e in json.loads(self.get(oid))["entries"]]

    def resolve_prefix(self, prefix: str) -> str:
        """A full oid from a prefix of at least 8 hex characters (a garbage-collected one too, so get says GONE)."""
        if not _PREFIX_RE.match(prefix):
            raise PtrError("BAD_PTR", f"not an object id: {prefix!r} (sha256: and at least 8 hex characters)")
        found = [r[0] for r in self._db.execute(
            "SELECT oid FROM objects WHERE oid >= ? AND oid < ? ORDER BY oid LIMIT 11", (prefix, prefix + "g"))]
        if not found:
            found = [r[0] for r in self._db.execute(
                "SELECT oid FROM meta WHERE oid >= ? AND oid < ? ORDER BY oid LIMIT 11", (prefix, prefix + "g"))]
        if not found:
            raise PtrError("NOT_FOUND", f"no object {prefix}")
        if len(found) > 1:
            raise PtrError("AMBIGUOUS", f"{prefix} matches {len(found)} objects; give more characters",
                           {"candidates": found[:10]})
        return found[0]

    def touch(self, oid: str) -> None:
        self._db.execute("UPDATE objects SET last_used=? WHERE oid=?", (time.time(), oid))

    # -- derived (an action cache: never the truth)

    def derived_get(self, fn: str, fn_version: int, model: str, params: dict, inputs: list[str]) -> str | None:
        action = hashing.object_id("derived", hashing.derived_canonical(fn, fn_version, model, params, inputs))
        row = self._db.execute("SELECT output FROM derived WHERE action=?", (action,)).fetchone()
        if row is None or not self.path_of(row[0]).exists():
            return None
        self._db.execute("UPDATE derived SET last_used=? WHERE action=?", (time.time(), action))
        return row[0]

    def derived_put(self, fn: str, fn_version: int, model: str, params: dict, inputs: list[str], output: str) -> str:
        action = hashing.object_id("derived", hashing.derived_canonical(fn, fn_version, model, params, inputs))
        now = time.time()
        self._db.execute("INSERT OR REPLACE INTO derived VALUES (?,?,?,?,?,?,?,?,?)",
                         (action, fn, fn_version, model, hashing.canonical_json(params).decode(),
                          json.dumps(list(inputs)), output, now, now))
        return action

    def derived_latest(self, fn: str, fn_version: int, input_oid: str) -> str | None:
        """The most recently used output of fn/vN over one input, whatever the model and params."""
        for (out,) in self._db.execute("SELECT output FROM derived WHERE fn=? AND fn_version=? AND inputs=? "
                                       "ORDER BY last_used DESC", (fn, fn_version, json.dumps([input_oid]))):
            if self.path_of(out).exists():
                return out
        return None

    def derived_all(self, fn: str, fn_version: int, input_oid: str) -> list[tuple[str, dict, str]]:
        """(model, params, output) of fn/vN over one input, newest first."""
        rows = self._db.execute("SELECT model, params, output FROM derived WHERE fn=? AND fn_version=? AND inputs=? "
                                "ORDER BY created DESC, rowid DESC", (fn, fn_version, json.dumps([input_oid])))
        return [(m, json.loads(p), out) for m, p, out in rows if self.path_of(out).exists()]

    # -- refs

    def ref_get(self, name: str) -> str | None:
        check_ref_name(name)
        row = self._db.execute("SELECT oid FROM refs WHERE name=?", (name,)).fetchone()
        return row[0] if row else None

    def ref_set(self, name: str, new: str, expected_old: str | None, *, by: str = "") -> None:
        """Compare-and-set: `expected_old` None means the ref must not exist yet."""
        check_ref_name(name)
        self.info(new)
        self._db.execute("BEGIN IMMEDIATE")
        try:
            row = self._db.execute("SELECT oid FROM refs WHERE name=?", (name,)).fetchone()
            current = row[0] if row else None
            if current != expected_old:
                raise PtrError("CAS_MISMATCH", f"ref {name} is at {current and hashing.short_id(current)}, "
                                               f"not {expected_old and hashing.short_id(expected_old)}",
                               {"current": current})
            now = time.time()
            self._db.execute("INSERT OR REPLACE INTO refs VALUES (?,?,?,?)", (name, new, now, by))
            self._db.execute("INSERT INTO reflog (name, old, new, at, by) VALUES (?,?,?,?,?)",
                             (name, current, new, now, by))
        except BaseException:
            self._db.execute("ROLLBACK")
            raise
        self._db.execute("COMMIT")

    def ref_names(self, prefix: str = "") -> list[str]:
        """Ref names starting with prefix, sorted."""
        rows = self._db.execute("SELECT name FROM refs WHERE substr(name, 1, ?) = ? ORDER BY name", (len(prefix), prefix))
        return [r[0] for r in rows]

    def reflog(self, name: str, limit: int = 20) -> list[dict]:
        rows = self._db.execute("SELECT old, new, at, by FROM reflog WHERE name=? ORDER BY id DESC LIMIT ?",
                                (name, limit)).fetchall()
        return [{"old": r[0], "new": r[1], "at": r[2], "by": r[3]} for r in rows]

    # -- pins (GC roots of live runs)

    def pin(self, holder: str, oids: list[str]) -> Path:
        path = self.root / "pins" / f"{re.sub(r'[^A-Za-z0-9._-]', '_', holder)}.json"
        path.write_text(json.dumps(sorted(set(oids))), encoding="utf-8")
        return path

    def unpin(self, holder: str) -> None:
        (self.root / "pins" / f"{re.sub(r'[^A-Za-z0-9._-]', '_', holder)}.json").unlink(missing_ok=True)

    # -- repo files read through git (git objects never change, so the map is a safe cache)

    def repo_map_get(self, gitsha: str, path: str) -> str | None:
        row = self._db.execute("SELECT oid FROM repo_map WHERE gitsha=? AND path=?", (gitsha, path)).fetchone()
        return row[0] if row and self.path_of(row[0]).exists() else None

    def repo_map_put(self, gitsha: str, path: str, oid: str) -> None:
        self._db.execute("INSERT OR REPLACE INTO repo_map VALUES (?,?,?)", (gitsha, path, oid))
