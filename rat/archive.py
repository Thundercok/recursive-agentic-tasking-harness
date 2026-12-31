"""Read-only live archive reader giving RAT access to accumulated logs, chats, and docs.

Reads directly from source locations (no copying into the git repo):
  - `claude`:      `$CLAUDE_CONFIG_DIR/projects/**/*.jsonl` (or `~/.claude/projects`)
  - `antigravity`: `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl`
  - `rat_state`:   the chat logs in `load_config().state_dir/sessions` (rat's own files there are not entries)
  - `docs`:        repository `docs/**/*.md`, `ARCHITECTURE.md`, `README.md`

Curation state (`visibility`, `work_status`, `binned_ids`) lives in `<rat_state>/archive_state.json`
via `rat.archive_state` — external files are never modified or deleted.

Safety guarantees:
  - Strictly read-only on all archived source files.
  - Never reads `.env*` or paths escaping the source root (including via symlinks).
  - Redacts detected API keys/tokens via `rat.secret_guard` before returning text.
  - Excludes all `binned` entries across summary, list, search, and read.
  - Zero LLM token cost.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Literal, Sequence

from rat.archive_state import (
    ARCHIVE_STATE_FILENAME,
    ArchiveContext,
    ArchiveState,
    ArchiveTier,
    Visibility,
    WorkStatus,
    bin_archive_item,
    build_context,
    canonical_archive_key,
    load_archive_state,
    record_trashed,
    score_and_classify_archive_item,
    take_trashed,
    unbin_archive_item,
    update_archive_item,
)
from rat.config import load_config
from rat.secret_guard import find_secrets, redact

ArchiveSource = Literal["claude", "antigravity", "rat_state", "docs"]
ALL_SOURCES: tuple[ArchiveSource, ...] = ("claude", "antigravity", "rat_state", "docs")

_MAX_READ_FILE_BYTES = 4 * 1024 * 1024  # cap single-file search/read slice at 4 MB
_DEFAULT_LIMIT = 25
_MAX_LIMIT = 200
_MAX_PAGE = 500  # entries in one page of list_entries_page (the Web Desk's "Load more")
_DEFAULT_MAX_CHARS = 8000
_MAX_CHARS_CAP = 50000
_INTERNAL_STATE_FILES = {ARCHIVE_STATE_FILENAME, f".{ARCHIVE_STATE_FILENAME}.lock"}


@dataclass(frozen=True)
class ArchiveRoots:
    claude: Path
    antigravity: Path
    rat_state: Path
    docs: Path


@dataclass(frozen=True)
class ArchiveEntry:
    source: ArchiveSource
    id: str
    size: int
    mtime: float
    updated_at: str
    key: str = ""
    title: str = ""
    visibility: Visibility = "shelved"
    work_status: WorkStatus = "open"
    score: float = 0.0
    tier: ArchiveTier = "deep_background"
    related_node_id: str | None = None
    repo: str | None = None


@dataclass(frozen=True)
class ArchiveHit:
    source: ArchiveSource
    id: str
    line: int
    snippet: str
    updated_at: str
    key: str = ""
    visibility: Visibility = "shelved"
    work_status: WorkStatus = "open"
    score: float = 0.0
    tier: ArchiveTier = "deep_background"
    related_node_id: str | None = None


def default_roots(repo_root: Path | None = None) -> ArchiveRoots:
    claude_home = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude").expanduser()
    agy_home = Path.home() / ".gemini" / "antigravity" / "brain"
    state_dir = load_config().state_dir
    repo = (repo_root or Path.cwd()).resolve()
    return ArchiveRoots(
        claude=claude_home / "projects",
        antigravity=agy_home,
        rat_state=state_dir,
        docs=repo,
    )


def _iso_utc(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()


def _is_env_or_hidden_secret(path: Path) -> bool:
    name = path.name.lower()
    return (
        name == ".env"
        or name.startswith(".env.")
        or name.endswith(".pem")
        or name.endswith(".key")
        or name.endswith(".lock")
        or ".tmp." in name
    )


def _safe_redact(text: str) -> str:
    if not text:
        return ""
    found = find_secrets(text)
    return redact(text, found) if found else text


def _root_for(source: ArchiveSource, roots: ArchiveRoots) -> Path:
    return getattr(roots, source)


def _iter_source_files(source: ArchiveSource, roots: ArchiveRoots) -> list[Path]:
    root = _root_for(source, roots)
    if not root.exists():
        return []
    files: list[Path] = []
    if source == "claude":
        files.extend(p for p in root.rglob("*.jsonl") if p.is_file() and not _is_env_or_hidden_secret(p))
    elif source == "antigravity":
        files.extend(
            p for p in root.glob("*/.system_generated/logs/transcript.jsonl")
            if p.is_file()
        )
    elif source == "rat_state":
        # Only chats: rat.log, wakeup_state.json, a chat's inbox or ledger and the like are rat's own
        sessions = root / "sessions"
        if sessions.is_dir():
            files.extend(
                p for p in [*sessions.glob("*.jsonl"), *sessions.glob("*/*.jsonl")]
                if p.is_file() and _is_chat_log(p.relative_to(root)) and not _is_env_or_hidden_secret(p)
            )
    elif source == "docs":
        for name in ("README.md", "ARCHITECTURE.md"):
            p = root / name
            if p.is_file():
                files.append(p)
        docs_dir = root / "docs"
        if docs_dir.is_dir():
            for p in docs_dir.rglob("*.md"):
                if p.is_file() and not _is_env_or_hidden_secret(p):
                    files.append(p)
    return files


def _entry_id(path: Path, root: Path) -> str:
    return path.relative_to(root).as_posix()


def _parse_sources(source: str | None) -> tuple[ArchiveSource, ...]:
    """"all" (or nothing), one source, or several with commas ("claude,antigravity,rat_state": the Desk's chats)."""
    if not source or source == "all":
        return ALL_SOURCES
    names = tuple(dict.fromkeys(s.strip() for s in source.split(",") if s.strip()))
    for name in names or (source,):
        if name not in ALL_SOURCES:
            raise ValueError(f"Unknown archive source: {name}")
    return names  # type: ignore[return-value]


def _resolve_entry_path(source: ArchiveSource, entry_id: str, roots: ArchiveRoots) -> Path:
    if not entry_id or "\x00" in entry_id:
        raise ValueError("Invalid entry id.")
    rel = Path(entry_id)
    if rel.is_absolute() or ".." in rel.parts:
        raise ValueError("Entry id escapes archive root.")
    root = _root_for(source, roots).resolve()
    target = (root / rel).resolve()
    try:
        target.relative_to(root)
    except ValueError as exc:
        raise ValueError("Entry id escapes archive root.") from exc
    if _is_env_or_hidden_secret(target) or target.name in _INTERNAL_STATE_FILES:
        raise ValueError("Refusing to read secret/env file.")
    if not target.is_file():
        raise FileNotFoundError(f"Archive entry not found: {source}/{entry_id}")
    return target


def _extract_light_title(source: ArchiveSource, entry_id: str, path: Path) -> str:
    """Fast 0-token title preview from the first ~2 KB of a file, redacted."""
    if source == "docs":
        try:
            with path.open("r", encoding="utf-8", errors="ignore") as fh:
                for _ in range(10):
                    ln = fh.readline()
                    if not ln:
                        break
                    s = ln.strip().lstrip("#").strip()
                    if s:
                        return _safe_redact(s[:96])
        except OSError:
            pass
        return Path(entry_id).name
    if path.suffix.lower() == ".jsonl":
        try:
            with path.open("r", encoding="utf-8", errors="ignore") as fh:
                for _ in range(8):
                    ln = fh.readline()
                    if not ln:
                        break
                    if len(ln) > 16384:
                        ln = ln[:16384]
                    try:
                        obj = json.loads(ln)
                    except ValueError:
                        continue
                    if not isinstance(obj, dict):
                        continue
                    for field_key in ("prompt", "text", "goal", "note"):
                        val = obj.get(field_key)
                        if isinstance(val, str) and val.strip():
                            first = next(
                                (x.strip() for x in val.splitlines() if x.strip() and not x.strip().lower().startswith(("[pasted", "<pasted"))),
                                "",
                            )
                            if first:
                                return _safe_redact(first[:96])
                    msg = obj.get("message")
                    if isinstance(msg, dict) and msg.get("role") == "user":
                        c = msg.get("content")
                        if isinstance(c, str) and c.strip():
                            return _safe_redact(c.strip().splitlines()[0][:96])
        except OSError:
            pass
    return Path(entry_id).stem


_CWD_HEAD_BYTES = 256 * 1024  # a transcript says its folder on its first user or assistant row


@lru_cache(maxsize=8192)
def _claude_cwd(path: str, ino: int, mtime_ns: int) -> str:
    """The folder a Claude Code chat was opened in, from the first row of its transcript that says it; "" if none."""
    try:
        with open(path, "rb") as fh:
            budget = _CWD_HEAD_BYTES
            while budget > 0:
                raw = fh.readline(min(budget, 64 * 1024))
                if not raw:
                    break
                budget -= len(raw)
                if b'"cwd"' not in raw or not raw.endswith(b"\n"):
                    continue  # a row longer than that is read on in pieces, and not parsed
                try:
                    row = json.loads(raw)
                except ValueError:
                    continue
                cwd = row.get("cwd") if isinstance(row, dict) else None
                if isinstance(cwd, str) and cwd.strip():
                    return cwd.strip()
    except OSError:
        return ""
    return ""


def _slug_of(name: str) -> str:
    return "".join(ch if ch.isascii() and ch.isalnum() else "-" for ch in name)


@lru_cache(maxsize=1024)
def _decode_claude_slug(slug: str) -> str:
    """The folder a Claude Code project folder is named after, found on disk: Claude Code writes `/a/my-repo.web` as
    `-a-my-repo-web`, so the name alone cannot say where a '-' was a '/'. "" when no folder there has that name."""

    def walk(folder: Path, rest: str, depth: int) -> str:
        if not rest:
            return str(folder)
        if depth > 24:
            return ""
        try:
            names = sorted((e.name for e in os.scandir(folder) if e.is_dir(follow_symlinks=False)), key=len, reverse=True)
        except OSError:
            return ""
        for name in names:
            enc = _slug_of(name)
            if rest == enc or rest.startswith(enc + "-"):
                found = walk(folder / name, rest[len(enc) + 1:], depth + 1)
                if found:
                    return found
        return ""

    if not slug.startswith("-"):
        return ""
    return walk(Path(Path.cwd().anchor or "/"), slug[1:], 0)


def _claude_repo(entry_id: str, path: Path | None) -> str:
    """The repository a Claude Code chat belongs to, as the line names it (chat_index): from the folder its transcript
    says it was opened in, else from its project folder's name read back to a folder on disk; "" when neither says."""
    from rat.chat_index import OTHER, _home  # noqa: PLC0415  (chat_index imports this module)

    folder = ""
    if path is not None:
        try:
            st = path.stat()
            folder = _claude_cwd(str(path), st.st_ino, st.st_mtime_ns)
        except OSError:
            folder = ""
    if not folder:
        folder = _decode_claude_slug(Path(entry_id).parts[0])
    if not folder:
        return ""
    repo = _home(folder)[0]
    if repo:
        return repo
    return OTHER if Path(folder).exists() else ""


def _infer_repo_from_entry(source: ArchiveSource, entry_id: str, path: Path | None = None) -> str | None:
    parts = Path(entry_id).parts
    if source == "rat_state" and len(parts) >= 2 and parts[0] == "sessions":
        slug = parts[1]
        prefix, sep, tail = slug.rpartition("_")
        if sep and len(tail) == 8 and prefix:
            return prefix
    if source == "claude" and len(parts) >= 2:
        if repo := _claude_repo(entry_id, path):
            return repo
        proj_slug = parts[0]
        # Claude Code encodes `/Users/foo/Documents/Github/my-repo` as `-Users-foo-Documents-Github-my-repo`
        marker = "-Github-"
        if marker in proj_slug:
            return proj_slug.split(marker, 1)[1]
    return None  # the folder's encoded name is no repository's name: no repo is better than a wrong one


def _state_for_roots(roots: ArchiveRoots, state: ArchiveState | None = None) -> ArchiveState:
    return state if state is not None else load_archive_state(roots.rat_state)


def archive_summary(roots: ArchiveRoots | None = None, *, state: ArchiveState | None = None) -> dict:
    r = roots or default_roots()
    st = _state_for_roots(r, state)
    sources: dict[str, dict] = {}
    shelved_count = 0
    for src in ALL_SOURCES:
        root = _root_for(src, r)
        files = _iter_source_files(src, r)
        total_bytes = 0
        newest_mtime = 0.0
        kept_count = 0
        for p in files:
            eid = _entry_id(p, root)
            key = canonical_archive_key(src, eid)
            if st.is_binned(key):
                continue
            try:
                fstat = p.stat()
            except OSError:
                continue
            kept_count += 1
            meta = st.get_meta(key)
            if meta.visibility == "shelved":
                shelved_count += 1
            total_bytes += fstat.st_size
            if fstat.st_mtime > newest_mtime:
                newest_mtime = fstat.st_mtime
        sources[src] = {
            "count": kept_count,
            "bytes": total_bytes,
            "newestAt": _iso_utc(newest_mtime) if newest_mtime else None,
            "root": str(root),
        }
    return {
        "available": True,
        "mode": "live-read-only",
        "sources": sources,
        "binnedCount": len(st.binned_ids),
        "shelvedCount": shelved_count,
    }


def list_entries(
    source: str | None = None,
    query: str = "",
    limit: int = _DEFAULT_LIMIT,
    roots: ArchiveRoots | None = None,
    *,
    context: ArchiveContext | None = None,
    visibility: str | None = None,
    work_status: str | None = None,
    include_deep_background: bool = True,
    state: ArchiveState | None = None,
    now: float | None = None,
) -> list[ArchiveEntry]:
    cap = max(1, min(int(limit), _MAX_LIMIT))
    return list_entries_page(
        source, query, cap, 0, roots, context=context, visibility=visibility, work_status=work_status,
        include_deep_background=include_deep_background, state=state, now=now,
    )[0]


def list_entries_page(
    source: str | None = None,
    query: str = "",
    limit: int = 100,
    offset: int = 0,
    roots: ArchiveRoots | None = None,
    *,
    context: ArchiveContext | None = None,
    visibility: str | None = None,
    work_status: str | None = None,
    include_deep_background: bool = True,
    state: ArchiveState | None = None,
    now: float | None = None,
    with_repo: bool = False,
) -> tuple[list[ArchiveEntry], int]:
    """One page of the entries in the order `list_entries` gives them (best first), and how many there are in all.
    The same `now` on every page keeps the order from shifting between them. `with_repo` leaves out the entries that
    belong to no repository (the Desk shows an entry under its repository, so it could not show those)."""
    r = roots or default_roots()
    st = _state_for_roots(r, state)
    cap = max(1, min(int(limit), _MAX_PAGE))
    start = max(0, int(offset))
    needle = query.strip().lower()
    want_vis = visibility.strip().lower() if visibility else ""
    want_ws = work_status.strip().lower() if work_status else ""

    items: list[ArchiveEntry] = []
    for src in _parse_sources(source):
        root = _root_for(src, r)
        for p in _iter_source_files(src, r):
            eid = _entry_id(p, root)
            key = canonical_archive_key(src, eid)
            if st.is_binned(key):
                continue
            meta = st.get_meta(key)
            if want_vis and meta.visibility != want_vis:
                continue
            if want_ws and meta.work_status != want_ws:
                continue
            try:
                fstat = p.stat()
            except OSError:
                continue
            title = meta.title or _extract_light_title(src, eid, p)
            inferred_repo = meta.repo or _infer_repo_from_entry(src, eid, p)
            if with_repo and not inferred_repo:
                continue
            if needle and needle not in eid.lower() and needle not in title.lower() and needle not in (inferred_repo or "").lower():
                continue
            eff_meta = meta if meta.repo else type(meta)(
                visibility=meta.visibility,
                work_status=meta.work_status,
                related_node_id=meta.related_node_id,
                repo=inferred_repo,
                title=title,
                updated_at=meta.updated_at,
            )
            score, tier, _ = score_and_classify_archive_item(
                entry_id=eid,
                mtime=fstat.st_mtime,
                meta=eff_meta,
                title=title,
                context=context,
                now=now,
            )
            if not include_deep_background and tier == "deep_background":
                continue
            items.append(
                ArchiveEntry(
                    source=src,
                    id=eid,
                    size=fstat.st_size,
                    mtime=fstat.st_mtime,
                    updated_at=_iso_utc(fstat.st_mtime),
                    key=key,
                    title=title,
                    visibility=meta.visibility,
                    work_status=meta.work_status,
                    score=score,
                    tier=tier,
                    related_node_id=meta.related_node_id,
                    repo=inferred_repo,
                )
            )
    items.sort(key=lambda e: (e.score, e.mtime), reverse=True)
    return items[start:start + cap], len(items)


def search_archive(
    query: str,
    source: str | None = None,
    limit: int = _DEFAULT_LIMIT,
    max_snippet: int = 240,
    roots: ArchiveRoots | None = None,
    *,
    context: ArchiveContext | None = None,
    include_deep_background: bool = True,
    state: ArchiveState | None = None,
    now: float | None = None,
) -> list[ArchiveHit]:
    needle = query.strip().lower()
    if not needle:
        return []
    r = roots or default_roots()
    st = _state_for_roots(r, state)
    cap = max(1, min(int(limit), _MAX_LIMIT))
    snip_cap = max(60, min(int(max_snippet), 600))
    eff_ctx = context or build_context(query=query)

    # Pre-score file candidates so open/paused & context-linked files are scanned before stale/done ones
    candidates: list[tuple[float, float, ArchiveSource, Path, Path, str]] = []
    for src in _parse_sources(source):
        root = _root_for(src, r)
        for p in _iter_source_files(src, r):
            eid = _entry_id(p, root)
            key = canonical_archive_key(src, eid)
            if st.is_binned(key):
                continue
            try:
                fstat = p.stat()
            except OSError:
                continue
            meta = st.get_meta(key)
            pre_score, _, _ = score_and_classify_archive_item(
                entry_id=eid,
                mtime=fstat.st_mtime,
                meta=meta,
                context=eff_ctx,
                now=now,
            )
            candidates.append((pre_score, fstat.st_mtime, src, root, p, key))
    candidates.sort(key=lambda t: (t[0], t[1]), reverse=True)

    hits: list[ArchiveHit] = []
    scan_cap = cap * 3
    for _pre, mtime, src, root, p, key in candidates:
        if len(hits) >= scan_cap:
            break
        try:
            with p.open("rb") as f:
                size = p.stat().st_size
                if size > _MAX_READ_FILE_BYTES:
                    f.seek(size - _MAX_READ_FILE_BYTES)
                raw = f.read().decode("utf-8", errors="ignore")
        except OSError:
            continue
        eid = _entry_id(p, root)
        meta = st.get_meta(key)
        inferred_repo = meta.repo or _infer_repo_from_entry(src, eid, p)
        eff_meta = meta if meta.repo else type(meta)(
            visibility=meta.visibility,
            work_status=meta.work_status,
            related_node_id=meta.related_node_id,
            repo=inferred_repo,
            title=meta.title,
            updated_at=meta.updated_at,
        )
        for idx, line in enumerate(raw.splitlines(), start=1):
            pos = line.lower().find(needle)
            if pos == -1:
                continue
            start = max(0, pos - snip_cap // 3)
            end = min(len(line), pos + len(needle) + (snip_cap * 2) // 3)
            snippet = _safe_redact(line[start:end].strip())
            score, tier, _ = score_and_classify_archive_item(
                entry_id=eid,
                mtime=mtime,
                meta=eff_meta,
                snippet=snippet,
                context=eff_ctx,
                now=now,
            )
            if not include_deep_background and tier == "deep_background":
                continue
            hits.append(
                ArchiveHit(
                    source=src,
                    id=eid,
                    line=idx,
                    snippet=snippet,
                    updated_at=_iso_utc(mtime),
                    key=key,
                    visibility=meta.visibility,
                    work_status=meta.work_status,
                    score=score,
                    tier=tier,
                    related_node_id=meta.related_node_id,
                )
            )
            if len(hits) >= scan_cap:
                break

    hits.sort(key=lambda h: (h.score, h.updated_at), reverse=True)
    return hits[:cap]


def read_entry(
    source: ArchiveSource,
    entry_id: str,
    *,
    max_chars: int = _DEFAULT_MAX_CHARS,
    tail: bool = True,
    roots: ArchiveRoots | None = None,
    state: ArchiveState | None = None,
) -> dict:
    r = roots or default_roots()
    if source not in ALL_SOURCES:
        raise ValueError(f"Unknown archive source: {source}")
    st = _state_for_roots(r, state)
    key = canonical_archive_key(source, entry_id)
    if st.is_binned(key):
        raise ValueError(f"Archive entry is binned: {key}")
    path = _resolve_entry_path(source, entry_id, r)
    if source == "rat_state" and not _is_chat_log(path.relative_to(_root_for(source, r).resolve())):
        raise ValueError(f"{entry_id} is rat's own state, not a chat.")
    meta = st.get_meta(key)
    cap = max(200, min(int(max_chars), _MAX_CHARS_CAP))
    fstat = path.stat()
    truncated = False
    with path.open("rb") as f:
        if fstat.st_size > cap * 4:
            truncated = True
            if tail:
                f.seek(max(0, fstat.st_size - cap * 4))
        text = f.read(cap * 4).decode("utf-8", errors="ignore")
    if len(text) > cap:
        truncated = True
        text = text[-cap:] if tail else text[:cap]
    return {
        "source": source,
        "id": entry_id,
        "key": key,
        "visibility": meta.visibility,
        "workStatus": meta.work_status,
        "relatedNodeId": meta.related_node_id,
        "size": fstat.st_size,
        "updatedAt": _iso_utc(fstat.st_mtime),
        "truncated": truncated,
        "tail": tail,
        "content": _safe_redact(text),
    }


def set_archive_entry_state(
    key: str,
    *,
    visibility: str | None = None,
    work_status: str | None = None,
    related_node_id: str | None = None,
    clear_related_node: bool = False,
    repo: str | None = None,
    title: str | None = None,
    roots: ArchiveRoots | None = None,
) -> dict:
    r = roots or default_roots()
    updated = update_archive_item(
        r.rat_state,
        key,
        visibility=visibility,
        work_status=work_status,
        related_node_id=related_node_id,
        clear_related_node=clear_related_node,
        repo=repo,
        title=title,
    )
    return {"key": key, **asdict(updated)}


def _is_chat_log(rel: Path) -> bool:
    """A chat's own log in rat's state: sessions/<project>/<chat>.jsonl (or a project's old sessions/<project>.jsonl).
    Everything else there (the state, settings, run log, locks, a chat's inbox, ledger or budget) is rat's own."""
    parts = rel.parts
    if len(parts) not in (2, 3) or parts[0] != "sessions" or rel.suffix.lower() != ".jsonl":
        return False
    return not rel.name.lower().endswith(".inbox.jsonl") and not rel.name.startswith((".", "_"))


def _default_trash() -> tuple[Path | None, str]:
    """(the trash folder, its kind): "mac" (~/.Trash), "freedesktop" ($XDG_DATA_HOME/Trash with files/ and info/,
    what Linux file managers put back from) or "windows" (the Recycle Bin, through the shell; no folder)."""
    if sys.platform == "darwin":
        return Path.home() / ".Trash", "mac"
    if sys.platform == "win32":
        return None, "windows"
    data = os.environ.get("XDG_DATA_HOME", "").strip()
    base = Path(data) if data and Path(data).is_absolute() else Path.home() / ".local" / "share"
    return base / "Trash", "freedesktop"


def _to_mac_trash(target: Path, bin_dir: Path) -> Path:
    bin_dir.mkdir(parents=True, exist_ok=True)
    dest, n = bin_dir / target.name, 1
    while dest.exists():
        n += 1
        dest = bin_dir / f"{target.stem} {n}{target.suffix}"
    shutil.move(str(target), str(dest))
    return dest


def _to_freedesktop_trash(target: Path, bin_dir: Path) -> Path:
    """The FreeDesktop.org trash: the file in files/, and info/<name>.trashinfo saying where it was and when, made
    first and exclusively so that two deletes never take one name."""
    from urllib.parse import quote  # noqa: PLC0415

    files, info = bin_dir / "files", bin_dir / "info"
    files.mkdir(parents=True, exist_ok=True)
    info.mkdir(parents=True, exist_ok=True)
    stem, suffix = (target.name, "") if target.is_dir() else (target.stem, target.suffix)
    body = (f"[Trash Info]\nPath={quote(str(target.absolute()), safe='/')}\n"
            f"DeletionDate={datetime.now().strftime('%Y-%m-%dT%H:%M:%S')}\n").encode("utf-8")
    n = 1
    while True:
        name = target.name if n == 1 else f"{stem}.{n}{suffix}"
        record = info / f"{name}.trashinfo"
        if not (files / name).exists():
            try:
                fd = os.open(record, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            except FileExistsError:
                fd = -1
            if fd >= 0:
                break
        n += 1
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(body)
        shutil.move(str(target), str(files / name))
    except BaseException:
        record.unlink(missing_ok=True)
        raise
    return files / name


def _to_recycle_bin(target: Path) -> None:
    """Windows: SHFileOperationW with FOF_ALLOWUNDO puts it in the Recycle Bin (ctypes, no package needed)."""
    import ctypes  # noqa: PLC0415
    from ctypes import wintypes  # noqa: PLC0415

    class _Op(ctypes.Structure):
        _fields_ = [("hwnd", wintypes.HWND), ("wFunc", wintypes.UINT), ("pFrom", wintypes.LPCWSTR),
                    ("pTo", wintypes.LPCWSTR), ("fFlags", ctypes.c_ushort), ("fAnyOperationsAborted", wintypes.BOOL),
                    ("hNameMappings", ctypes.c_void_p), ("lpszProgressTitle", wintypes.LPCWSTR)]

    fo_delete, allow_undo, no_confirm, silent, no_error_ui = 0x0003, 0x0040, 0x0010, 0x0004, 0x0400
    op = _Op(None, fo_delete, str(target.absolute()) + "\0", None, allow_undo | no_confirm | silent | no_error_ui,
             False, None, None)
    code = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))  # type: ignore[attr-defined]
    if code or op.fAnyOperationsAborted or target.exists():
        raise OSError(f"the Recycle Bin did not take it (code {code})")


def _trash_one(source: str, entry_id: str, r: ArchiveRoots, bin_dir: Path | None, kind: str) -> dict[str, str]:
    """Move one transcript (an Antigravity conversation's folder) to the trash: what Unbin needs to put it back
    (from, to, rel). Raises ValueError (not one that can go), FileNotFoundError or OSError."""
    target = _resolve_entry_path(source, entry_id, r)  # type: ignore[arg-type]
    root = _root_for(source, r).resolve()  # type: ignore[arg-type]
    if source == "rat_state" and not _is_chat_log(target.relative_to(root)):
        raise ValueError(f"Only a chat's log can be deleted here; {entry_id} is rat's own state.")
    if source == "antigravity":
        target = root / target.relative_to(root).parts[0]
    origin = str(target.absolute())
    if kind == "windows":
        _to_recycle_bin(target)
        dest = ""
    elif kind == "freedesktop":
        dest = str(_to_freedesktop_trash(target, bin_dir))  # type: ignore[arg-type]
    else:
        dest = str(_to_mac_trash(target, bin_dir))  # type: ignore[arg-type]
    # `rel` (under the source's folder) is where Unbin puts it back, so that it follows a state folder that moved
    return {"from": origin, "to": dest, "rel": target.relative_to(root).as_posix()}


def trash_entry(
    source: str,
    entry_id: str,
    *,
    roots: ArchiveRoots | None = None,
    trash: Path | None = None,
    also_keys: Sequence[str] = (),
    also_entries: Sequence[str] = (),
) -> dict:
    """Move one conversation to the trash, where it can still be put back: ~/.Trash on macOS, the freedesktop trash on
    Linux, the Recycle Bin on Windows (`trash`, a plain folder, replaces them). An Antigravity one is a folder. Of
    rat's own state only a chat's log can go. `also_entries` are more transcripts of the same chat in that source
    (a Claude Code chat that moved to a worktree has one in each folder): they go too. Where they went is noted under
    their keys and `also_keys` (the key the Desk binned the chat by), so that Unbin puts them all back."""
    if source not in ("claude", "antigravity", "rat_state"):
        return {"ok": False, "error": f"Refusing to delete source {source!r}."}
    r = roots or default_roots()
    bin_dir, kind = (trash, "mac") if trash is not None else _default_trash()
    try:
        first = _trash_one(source, entry_id, r, bin_dir, kind)
    except (ValueError, FileNotFoundError) as exc:
        return {"ok": False, "error": str(exc)}
    except OSError as exc:
        return {"ok": False, "error": f"Could not move it to the trash: {exc}"}
    key = canonical_archive_key(source, entry_id)
    keys, more, left = [key], [], []
    for other in dict.fromkeys(e for e in also_entries if e and e != entry_id):
        try:
            more.append(_trash_one(source, other, r, bin_dir, kind))
            keys.append(canonical_archive_key(source, other))
        except (ValueError, OSError) as exc:  # FileNotFoundError too: already gone
            left.append(f"{other}: {exc}")
    record = {"kind": kind, **first, "source": source, "at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    if more:
        record["more"] = json.dumps(more, ensure_ascii=False)
    record_trashed(r.rat_state, [*keys, *also_keys], record)
    for k in keys:
        bin_entry(k, roots=r)
    out: dict = {"ok": True, "trashed": first["to"] or "Recycle Bin"}
    if more:
        out["alsoTrashed"] = len(more)
    if left:
        out["notMoved"] = left
    return out


def _move_back(src: Path, dst: Path) -> bool:
    """Move `src` to `dst` unless something is at `dst` already (never overwrites); False when it is taken. The caller
    has checked that `dst` is under a source folder that is there, so only folders inside it are made."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    if src.is_dir():
        if dst.exists() or dst.is_symlink():
            return False
        shutil.move(str(src), str(dst))  # a rename on one disk, a copy and delete across two
        return True
    try:
        os.link(src, dst)  # fails when dst exists, so a file put there meanwhile is never replaced
    except FileExistsError:
        return False
    except OSError:
        try:
            out = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600)
        except FileExistsError:
            return False
        try:
            with os.fdopen(out, "wb") as fh, src.open("rb") as fin:
                shutil.copyfileobj(fin, fh)
            shutil.copystat(src, dst)
        except BaseException:
            dst.unlink(missing_ok=True)
            raise
    src.unlink()
    return True


def _recycle_bin_roots(origin: Path) -> list[Path]:
    """Windows: the Recycle Bin folders of the drive `origin` was on, one per user ($Recycle.Bin\\<SID>)."""
    drive = origin.drive or ""
    base = Path(f"{drive}\\$Recycle.Bin") if drive else Path("/$Recycle.Bin")
    try:
        return [p for p in base.iterdir() if p.is_dir()]
    except OSError:
        return []


def _read_recycle_info(info: Path) -> tuple[str, int] | None:
    """A Recycle Bin $I file: (the path it came from, when it was deleted as a FILETIME), or None."""
    try:
        raw = info.read_bytes()
    except OSError:
        return None
    if len(raw) < 24:
        return None
    version = int.from_bytes(raw[0:8], "little")
    when = int.from_bytes(raw[16:24], "little")
    if version == 1:
        text = raw[24:24 + 520]
    elif version == 2 and len(raw) >= 28:
        n = int.from_bytes(raw[24:28], "little")
        text = raw[28:28 + 2 * n]
    else:
        return None
    return text.decode("utf-16-le", errors="ignore").split("\0", 1)[0], when


def _find_in_recycle_bin(origin: Path, bins: Sequence[Path]) -> tuple[Path, Path] | None:
    """The newest ($R content, $I info) pair in the Recycle Bin that came from `origin`."""
    want = str(origin).lower()
    best: tuple[int, Path, Path] | None = None
    for b in bins:
        try:
            infos = [p for p in b.iterdir() if p.name.startswith("$I")]
        except OSError:
            continue
        for info in infos:
            got = _read_recycle_info(info)
            if got is None or got[0].lower() != want:
                continue
            content = info.with_name("$R" + info.name[2:])
            if content.exists() and (best is None or got[1] > best[0]):
                best = (got[1], content, info)
    return (best[1], best[2]) if best else None


_TRASH_SOURCES: tuple[ArchiveSource, ...] = ("claude", "antigravity", "rat_state")


def _place_now(record: dict[str, str], roots: ArchiveRoots) -> Path | None:
    """Where a trashed file goes back to now: its place under the current folder of its source (the state folder or an
    app's folder may have moved since). An older note has no `rel`; its archive key says the same. None when that
    folder is not there (nothing is made outside it) or the note names no place under one."""
    src, rel = record.get("source") or "", record.get("rel") or ""
    if src not in _TRASH_SOURCES or not rel:
        src, rel = "", ""
        for k in (record.get("keys") or "").split("\n"):
            s, sep, eid = k.partition(":")
            if sep and s in _TRASH_SOURCES and eid.strip("/"):
                src, rel = s, eid.strip("/")
                if s == "antigravity":  # Delete moved the conversation's folder
                    rel = Path(rel).parts[0]
                break
    if src and rel:
        relp = Path(rel)
        if relp.is_absolute() or ".." in relp.parts:
            return None
        root = _root_for(src, roots)  # type: ignore[arg-type]
        return root / relp if root.is_dir() else None
    old = Path(record.get("from") or "")
    for source in _TRASH_SOURCES:
        root = _root_for(source, roots)
        try:
            old.relative_to(root)
        except ValueError:
            continue
        return old if root.is_dir() else None
    return None


def restore_trashed(
    record: dict[str, str], *, roots: ArchiveRoots | None = None, recycle_bins: Sequence[Path] | None = None
) -> str:
    """Put what Delete moved to the trash back: the transcript, and the chat's other transcripts (`more`) with it.
    One word for all of them, as `_restore_one` gives it; the worst of them when they differ."""
    r = roots or default_roots()
    outcomes = [_restore_one(record, r, recycle_bins)]
    try:
        more = json.loads(record.get("more") or "[]")
    except ValueError:
        more = []
    for m in more if isinstance(more, list) else []:
        if isinstance(m, dict):
            sub = {k: str(v) for k, v in m.items() if k in ("from", "to", "rel")}
            outcomes.append(_restore_one({"kind": record.get("kind") or "", "source": record.get("source") or "", **sub},
                                         r, recycle_bins))
    for worst in ("kept", "nowhere", "gone"):
        if worst in outcomes:
            return worst
    return "restored" if "restored" in outcomes else "back"


def _restore_one(record: dict[str, str], roots: ArchiveRoots, recycle_bins: Sequence[Path] | None) -> str:
    """Put a file Delete moved to the trash back where it belongs now: "restored"; "back" when it is there already;
    "kept" when another file now has its place (nothing is overwritten, the trash copy stays); "gone" when the trash
    no longer has it; "nowhere" when the folder it came from is no longer there (the trash copy stays, no folder is
    made outside the current state and app folders)."""
    if not record.get("from") and not record.get("rel"):
        return "gone"
    old = Path(record.get("from") or "")  # where the trash says it came from (the Recycle Bin finds it by that)
    kind = record.get("kind") or ""
    info: Path | None = None
    if kind == "windows":
        found = _find_in_recycle_bin(old, _recycle_bin_roots(old) if recycle_bins is None else recycle_bins)
        src = found[0] if found else None
        info = found[1] if found else None
    else:
        src = Path(record.get("to") or "") if record.get("to") else None
        if src is not None and not (src.exists() or src.is_symlink()):
            src = None
        if src is not None and kind == "freedesktop":
            info = src.parent.parent / "info" / f"{src.name}.trashinfo"
    origin = _place_now(record, roots)
    if src is None:
        return "back" if origin is not None and origin.exists() else "gone"
    if origin is None:
        return "nowhere"
    if origin.exists() or origin.is_symlink():
        return "kept"
    try:
        if not _move_back(src, origin):
            return "kept"
    except OSError:
        return "kept"
    if info is not None:
        info.unlink(missing_ok=True)
    return "restored"


def bin_entry(key: str, *, roots: ArchiveRoots | None = None) -> dict:
    r = roots or default_roots()
    st = bin_archive_item(r.rat_state, key)
    return {"key": key, "binned": True, "binnedCount": len(st.binned_ids)}


def unbin_entry(key: str, *, roots: ArchiveRoots | None = None, recycle_bins: Sequence[Path] | None = None) -> dict:
    """Take `key` out of the bin. When Delete moved its file to the trash, put the file back too (`transcript` says how
    that went, see `restore_trashed`) and take every key it was binned by out of the bin."""
    r = roots or default_roots()
    record = take_trashed(r.rat_state, key)
    out: dict = {}
    if record is not None:
        out["transcript"] = restore_trashed(record, roots=r, recycle_bins=recycle_bins)
        for other in record.get("keys", "").split("\n"):
            if other and other != key:
                unbin_archive_item(r.rat_state, other)
    st = unbin_archive_item(r.rat_state, key)
    meta = st.get_meta(key)
    return {
        "key": key,
        "binned": False,
        "visibility": meta.visibility,
        "work_status": meta.work_status,
        "binnedCount": len(st.binned_ids),
        **out,
    }


def _main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="RAT read-only live archive reader")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("summary", help="Show counts and sizes per archive source")

    p_list = sub.add_parser("list", help="List archive entries ranked by status & relevance")
    p_list.add_argument("--source", default="all")
    p_list.add_argument("--query", default="")
    p_list.add_argument("--context", default="")
    p_list.add_argument("--repo", default="")
    p_list.add_argument("--node-id", default="")
    p_list.add_argument("--limit", type=int, default=_DEFAULT_LIMIT)

    p_search = sub.add_parser("search", help="Search live across archive sources")
    p_search.add_argument("query")
    p_search.add_argument("--source", default="all")
    p_search.add_argument("--context", default="")
    p_search.add_argument("--repo", default="")
    p_search.add_argument("--node-id", default="")
    p_search.add_argument("--limit", type=int, default=_DEFAULT_LIMIT)

    p_read = sub.add_parser("read", help="Read one redacted archive entry")
    p_read.add_argument("source", choices=ALL_SOURCES)
    p_read.add_argument("entry_id")
    p_read.add_argument("--max-chars", type=int, default=_DEFAULT_MAX_CHARS)
    p_read.add_argument("--head", action="store_true")

    p_set = sub.add_parser("set-state", help="Update visibility or work_status for an archive key")
    p_set.add_argument("key")
    p_set.add_argument("--visibility", choices=("active", "shelved"))
    p_set.add_argument("--work-status", choices=("open", "paused", "done", "abandoned"))
    p_set.add_argument("--related-node")
    p_set.add_argument("--repo")

    p_bin = sub.add_parser("bin", help="Hide an archive key via tombstone list")
    p_bin.add_argument("key")

    p_unbin = sub.add_parser("unbin", help="Restore a binned archive key")
    p_unbin.add_argument("key")

    args = parser.parse_args(argv)
    if args.cmd == "summary":
        print(json.dumps(archive_summary(), ensure_ascii=False))
    elif args.cmd == "list":
        ctx = build_context(query=args.context, repo=args.repo, node_id=args.node_id)
        rows = [asdict(e) for e in list_entries(args.source, args.query, args.limit, context=ctx)]
        print(json.dumps({"available": True, "entries": rows}, ensure_ascii=False))
    elif args.cmd == "search":
        ctx = build_context(query=args.context or args.query, repo=args.repo, node_id=args.node_id)
        hits = [asdict(h) for h in search_archive(args.query, args.source, args.limit, context=ctx)]
        print(json.dumps({"available": True, "hits": hits}, ensure_ascii=False))
    elif args.cmd == "read":
        data = read_entry(args.source, args.entry_id, max_chars=args.max_chars, tail=not args.head)
        print(json.dumps({"available": True, **data}, ensure_ascii=False))
    elif args.cmd == "set-state":
        res = set_archive_entry_state(
            args.key,
            visibility=args.visibility,
            work_status=args.work_status,
            related_node_id=args.related_node,
            repo=args.repo,
        )
        print(json.dumps({"ok": True, **res}, ensure_ascii=False))
    elif args.cmd == "bin":
        print(json.dumps({"ok": True, **bin_entry(args.key)}, ensure_ascii=False))
    elif args.cmd == "unbin":
        print(json.dumps({"ok": True, **unbin_entry(args.key)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(_main())
