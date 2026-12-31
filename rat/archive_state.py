"""Orthogonal archive state (`visibility`, `work_status`, `binned_ids`) and shared ranking rule.

Persists user curation in `<state_dir>/archive_state.json` without ever modifying or deleting
external Claude Code, Antigravity, or repository files.

Axes:
  - `visibility`:  `active` (foreground on-screen) | `shelved` (off-screen to cut clutter; NOT done/ignored)
  - `work_status`: `open` | `paused` | `done` | `abandoned`
  - `binned_ids`:  tombstone set excluded completely from retrieval, search, read, and WorkGraph UI
                   (reversible via `unbin_archive_item`).
"""
from __future__ import annotations

import math
import re
import time
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, Sequence

from rat.jsonio import atomic_write_json, file_lock, read_json_dict

Visibility = Literal["active", "shelved"]
WorkStatus = Literal["open", "paused", "done", "abandoned"]
ArchiveTier = Literal["foreground", "ghost", "deep_background"]

VALID_VISIBILITIES: tuple[Visibility, ...] = ("active", "shelved")
VALID_WORK_STATUSES: tuple[WorkStatus, ...] = ("open", "paused", "done", "abandoned")
ARCHIVE_STATE_FILENAME = "archive_state.json"

_TOKEN_RE = re.compile(r"[a-z0-9_./-]{2,}", re.IGNORECASE)
_STOP_WORDS = frozenset({
    "the", "and", "for", "with", "from", "that", "this", "into", "jsonl", "json",
    "logs", "transcript", "system_generated", "sessions", "projects", "docs",
})


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def canonical_archive_key(source: str, entry_id: str) -> str:
    """Build a stable `<source>:<entry_id>` key (preserving already-prefixed keys when `source` is empty)."""
    clean_src = (source or "").strip()
    clean_id = (entry_id or "").strip().lstrip("/")
    if not clean_id:
        raise ValueError("Archive entry id cannot be empty.")
    if not clean_src:
        if ":" not in clean_id:
            raise ValueError("Archive key must include a source prefix (e.g. 'claude:path').")
        return clean_id
    return f"{clean_src}:{clean_id}"


def validate_visibility(val: str) -> Visibility:
    clean = (val or "").strip().lower()
    if clean not in VALID_VISIBILITIES:
        raise ValueError(f"Invalid visibility {val!r}; expected one of {VALID_VISIBILITIES}.")
    return clean  # type: ignore[return-value]


def validate_work_status(val: str) -> WorkStatus:
    clean = (val or "").strip().lower()
    if clean not in VALID_WORK_STATUSES:
        raise ValueError(f"Invalid work_status {val!r}; expected one of {VALID_WORK_STATUSES}.")
    return clean  # type: ignore[return-value]


@dataclass(frozen=True)
class ArchiveItemMeta:
    visibility: Visibility = "shelved"
    work_status: WorkStatus = "open"
    related_node_id: str | None = None
    repo: str | None = None
    title: str | None = None
    updated_at: str = ""


@dataclass
class ArchiveState:
    version: int = 1
    items: dict[str, ArchiveItemMeta] = field(default_factory=dict)
    binned_ids: set[str] = field(default_factory=set)
    # key -> where its file went when Delete moved it to the trash, so that Unbin can put it back
    trashed: dict[str, dict[str, str]] = field(default_factory=dict)

    def is_binned(self, key: str) -> bool:
        return key in self.binned_ids

    def get_meta(
        self,
        key: str,
        *,
        default_visibility: Visibility = "shelved",
        default_work_status: WorkStatus = "open",
    ) -> ArchiveItemMeta:
        hit = self.items.get(key)
        if hit is not None:
            return hit
        return ArchiveItemMeta(visibility=default_visibility, work_status=default_work_status)

    def to_dict(self) -> dict:
        out: dict = {
            "version": 1,
            "items": {k: asdict(v) for k, v in sorted(self.items.items())},
            "binned_ids": sorted(self.binned_ids),
        }
        if self.trashed:
            out["trashed"] = {k: dict(v) for k, v in sorted(self.trashed.items())}
        return out


@dataclass(frozen=True)
class ArchiveContext:
    """Current task / node context used by the shared retrieval & WorkGraph ranking rule."""
    query: str = ""
    repo: str = ""
    node_id: str = ""
    files: tuple[str, ...] = ()


def archive_state_file(state_dir: Path) -> Path:
    return Path(state_dir) / ARCHIVE_STATE_FILENAME


def load_archive_state(state_dir: Path) -> ArchiveState:
    fp = archive_state_file(state_dir)
    if not fp.is_file():
        return ArchiveState()
    raw = read_json_dict(fp)
    raw_items = raw.get("items")
    items: dict[str, ArchiveItemMeta] = {}
    if isinstance(raw_items, dict):
        for k, v in raw_items.items():
            if not isinstance(k, str) or not k.strip() or not isinstance(v, dict):
                continue
            vis_raw = str(v.get("visibility") or "shelved").lower()
            ws_raw = str(v.get("work_status") or "open").lower()
            vis: Visibility = vis_raw if vis_raw in VALID_VISIBILITIES else "shelved"  # type: ignore[assignment]
            ws: WorkStatus = ws_raw if ws_raw in VALID_WORK_STATUSES else "open"  # type: ignore[assignment]
            rel = str(v["related_node_id"]).strip() if isinstance(v.get("related_node_id"), str) and v["related_node_id"].strip() else None
            repo = str(v["repo"]).strip() if isinstance(v.get("repo"), str) and v["repo"].strip() else None
            title = str(v["title"]).strip()[:160] if isinstance(v.get("title"), str) and v["title"].strip() else None
            updated = str(v.get("updated_at") or "")
            items[k] = ArchiveItemMeta(
                visibility=vis,
                work_status=ws,
                related_node_id=rel,
                repo=repo,
                title=title,
                updated_at=updated,
            )
    raw_binned = raw.get("binned_ids")
    binned: set[str] = set()
    if isinstance(raw_binned, list):
        for x in raw_binned:
            if isinstance(x, str) and x.strip():
                binned.add(x.strip())
    raw_trashed = raw.get("trashed")
    trashed: dict[str, dict[str, str]] = {}
    if isinstance(raw_trashed, dict):
        for k, v in raw_trashed.items():
            if isinstance(k, str) and k.strip() and isinstance(v, dict):
                trashed[k.strip()] = {str(a): str(b) for a, b in v.items() if isinstance(b, (str, int, float))}
    return ArchiveState(version=1, items=items, binned_ids=binned, trashed=trashed)


def save_archive_state(state_dir: Path, state: ArchiveState) -> None:
    fp = archive_state_file(state_dir)
    fp.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_json(fp, state.to_dict())


def update_archive_item(
    state_dir: Path,
    key: str,
    *,
    visibility: str | None = None,
    work_status: str | None = None,
    related_node_id: str | None = None,
    clear_related_node: bool = False,
    repo: str | None = None,
    title: str | None = None,
) -> ArchiveItemMeta:
    """Atomically update `visibility`, `work_status`, or linkage metadata for `key`."""
    clean_key = (key or "").strip()
    if not clean_key or ":" not in clean_key:
        raise ValueError(f"Invalid archive key {key!r}; expected '<source>:<id>'.")
    vis = validate_visibility(visibility) if visibility is not None else None
    ws = validate_work_status(work_status) if work_status is not None else None

    fp = archive_state_file(state_dir)
    fp.parent.mkdir(parents=True, exist_ok=True)
    with file_lock(fp):
        st = load_archive_state(state_dir)
        prev = st.items.get(clean_key) or ArchiveItemMeta()
        next_rel = (
            None
            if clear_related_node
            else (related_node_id.strip() or None if related_node_id is not None else prev.related_node_id)
        )
        updated = ArchiveItemMeta(
            visibility=vis if vis is not None else prev.visibility,
            work_status=ws if ws is not None else prev.work_status,
            related_node_id=next_rel,
            repo=(repo.strip() or None) if repo is not None else prev.repo,
            title=(title.strip()[:160] or None) if title is not None else prev.title,
            updated_at=_iso_now(),
        )
        st.items[clean_key] = updated
        save_archive_state(state_dir, st)
        return updated


def bin_archive_item(state_dir: Path, key: str) -> ArchiveState:
    """Add `key` to `binned_ids` tombstone set without touching any external file."""
    clean_key = (key or "").strip()
    if not clean_key or ":" not in clean_key:
        raise ValueError(f"Invalid archive key {key!r}; expected '<source>:<id>'.")
    fp = archive_state_file(state_dir)
    fp.parent.mkdir(parents=True, exist_ok=True)
    with file_lock(fp):
        st = load_archive_state(state_dir)
        st.binned_ids.add(clean_key)
        save_archive_state(state_dir, st)
        return st


def unbin_archive_item(state_dir: Path, key: str) -> ArchiveState:
    """Remove `key` from `binned_ids` tombstone set, restoring its previous state."""
    clean_key = (key or "").strip()
    if not clean_key or ":" not in clean_key:
        raise ValueError(f"Invalid archive key {key!r}; expected '<source>:<id>'.")
    fp = archive_state_file(state_dir)
    fp.parent.mkdir(parents=True, exist_ok=True)
    with file_lock(fp):
        st = load_archive_state(state_dir)
        st.binned_ids.discard(clean_key)
        save_archive_state(state_dir, st)
        return st


def _tokenize(text: str) -> set[str]:
    if not text:
        return set()
    out: set[str] = set()
    for raw in _TOKEN_RE.findall(text.lower()):
        if raw not in _STOP_WORDS and len(raw) >= 2:
            out.add(raw)
        # Also index basename stem for file paths (`src/engine/workGraph.ts` -> `workgraph.ts`, `workgraph`)
        if "/" in raw or "." in raw:
            base = raw.rsplit("/", 1)[-1]
            if base and base not in _STOP_WORDS and len(base) >= 2:
                out.add(base)
            stem = base.rsplit(".", 1)[0]
            if stem and stem not in _STOP_WORDS and len(stem) >= 3:
                out.add(stem)
    return out


_STATUS_WEIGHTS: dict[WorkStatus, float] = {
    "open": 40.0,
    "paused": 30.0,
    "done": -35.0,
    "abandoned": -55.0,
}

_VISIBILITY_WEIGHTS: dict[Visibility, float] = {
    "active": 12.0,
    "shelved": 0.0,
}


def compute_context_relevance(
    *,
    entry_id: str,
    title: str = "",
    snippet: str = "",
    meta: ArchiveItemMeta,
    context: ArchiveContext | None,
) -> float:
    """Compute non-negative context relevance score (`0.0` when unrelated or no context provided)."""
    if context is None:
        return 0.0
    rel = 0.0
    haystack_low = f"{entry_id} {title} {snippet} {meta.repo or ''} {meta.title or ''}".lower()

    if context.node_id and meta.related_node_id and context.node_id == meta.related_node_id:
        rel += 55.0

    if context.repo:
        repo_low = context.repo.strip().lower()
        if repo_low:
            if (meta.repo and meta.repo.lower() == repo_low) or repo_low in haystack_low:
                rel += 20.0

    file_hits = 0
    for fp in context.files:
        clean_fp = fp.strip().lower()
        if not clean_fp:
            continue
        base = clean_fp.rsplit("/", 1)[-1]
        if clean_fp in haystack_low or (len(base) >= 4 and base in haystack_low):
            file_hits += 1
    if file_hits:
        rel += min(36.0, file_hits * 18.0)

    q_tokens = _tokenize(context.query)
    if q_tokens:
        item_tokens = _tokenize(haystack_low)
        overlap = len(q_tokens & item_tokens)
        if overlap:
            rel += min(45.0, overlap * 15.0)

    return round(rel, 2)


def score_and_classify_archive_item(
    *,
    entry_id: str,
    mtime: float,
    meta: ArchiveItemMeta,
    title: str = "",
    snippet: str = "",
    context: ArchiveContext | None = None,
    now: float | None = None,
) -> tuple[float, ArchiveTier, float]:
    """Shared ranking & anti-clutter tiering rule for RAT retrieval and WorkGraph UI.

    Returns `(total_score, tier, relevance_score)`.
    - Foreground: `active` + unfinished (`open` | `paused`).
    - Ghost badge: `shelved` + unfinished (`open` | `paused`) + relevant to current task/repo/node
      (or recent within 7 days when scoped to the same repo).
    - Deep background: `done` / `abandoned`, or old / unrelated `shelved` items.
    """
    ref_now = time.time() if now is None else now
    age_days = max(0.0, (ref_now - mtime) / 86400.0)
    # Smooth logarithmic recency decay: fresh items get +15, 7d old ~ +5, 30d+ old -> -10
    recency = round(15.0 - 7.5 * math.log1p(age_days), 2)

    relevance = compute_context_relevance(
        entry_id=entry_id,
        title=title,
        snippet=snippet,
        meta=meta,
        context=context,
    )
    total = round(
        _STATUS_WEIGHTS[meta.work_status]
        + _VISIBILITY_WEIGHTS[meta.visibility]
        + relevance
        + recency,
        2,
    )

    unfinished = meta.work_status in ("open", "paused")
    if meta.visibility == "active" and unfinished:
        tier: ArchiveTier = "foreground"
    elif meta.visibility == "shelved" and unfinished:
        has_ctx = bool(
            context and (context.query.strip() or context.repo.strip() or context.node_id.strip() or context.files)
        )
        is_relevant = (relevance >= 15.0) if has_ctx else (age_days <= 14.0)
        if meta.related_node_id:
            is_relevant = True if not (context and context.node_id) else (meta.related_node_id == context.node_id or relevance >= 15.0)
        tier = "ghost" if is_relevant else "deep_background"
    else:
        tier = "deep_background"

    return total, tier, relevance


def build_context(
    *,
    query: str = "",
    repo: str = "",
    node_id: str = "",
    files: Sequence[str] | None = None,
) -> ArchiveContext | None:
    clean_files = tuple(str(f).strip() for f in (files or ()) if str(f).strip())
    if not (query.strip() or repo.strip() or node_id.strip() or clean_files):
        return None
    return ArchiveContext(
        query=query.strip(),
        repo=repo.strip(),
        node_id=node_id.strip(),
        files=clean_files,
    )


def record_trashed(state_dir: Path, keys: Sequence[str], record: dict[str, str]) -> None:
    """Note under each of `keys` where Delete put the file (`record`: kind, from, to, at), for Unbin to find it."""
    clean = [k.strip() for k in keys if isinstance(k, str) and ":" in k and k.strip()]
    if not clean:
        return
    fp = archive_state_file(state_dir)
    fp.parent.mkdir(parents=True, exist_ok=True)
    with file_lock(fp):
        st = load_archive_state(state_dir)
        for k in clean:
            st.trashed[k] = {**record, "keys": "\n".join(dict.fromkeys(clean))}
        save_archive_state(state_dir, st)


def take_trashed(state_dir: Path, key: str) -> dict[str, str] | None:
    """The trash note of `key`, taken off it and off every key it was noted under; None when there is none."""
    clean_key = (key or "").strip()
    fp = archive_state_file(state_dir)
    if not clean_key or not fp.is_file():
        return None
    with file_lock(fp):
        st = load_archive_state(state_dir)
        rec = st.trashed.get(clean_key)
        if rec is None:
            return None
        for k in [clean_key, *rec.get("keys", "").split("\n")]:
            st.trashed.pop(k, None)
        save_archive_state(state_dir, st)
        return rec
