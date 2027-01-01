"""Cards: how a pointer appears in a prompt. Never a bare id, never a model call, the same bytes every time.

    [ptr://blob/sha256:9f2c1a0b3d4e#L10-40 · code · 1,240 tok · "leaf_prompt: builds a /tree step prompt" · by tree-leaf]
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from rat.ptr.objects import ObjectStore
from rat.ptr.pointer import Pointer
from rat.ptr.resolve import Resolved, resolve

SUMMARY_CHARS = 80


@dataclass(frozen=True)
class Card:
    ptr: str
    kind: str
    tokens: int
    summary: str
    created_by: str
    taint: str = ""


def _first_line(data: bytes) -> str:
    for line in data.decode("utf-8", "replace").splitlines():
        if line.strip():
            return line.strip()[:SUMMARY_CHARS]
    return ""


def summary_of(store: ObjectStore, r: Resolved) -> str:
    """meta.title, else a cached summary (derived fn "summary", a model's before the fallback), else the first non-empty line, clipped."""
    for oid in dict.fromkeys((r.oid, r.base_oid)):
        title = store.info(oid).title
        if title:
            return title[:SUMMARY_CHARS]
    for oid in dict.fromkeys((r.oid, r.base_oid)):
        rows = store.derived_all("summary", 1, oid)  # a model's summary before the fallback, newest first
        rows.sort(key=lambda row: row[0] == "fallback")
        if rows:
            return _first_line(store.get(rows[0][2]))
    if r.kind == "tree":
        return f"{len(store.tree_entries(r.oid))} entries"
    if r.kind == "bytes":
        return f"{len(r.data):,} bytes"
    return _first_line(r.data)


def card_of(store: ObjectStore, r: Resolved) -> Card:
    view, base = store.info(r.oid), store.info(r.base_oid)
    return Card(r.source, r.kind, view.tokens, summary_of(store, r), base.created_by, base.taint or view.taint)


def card_for(store: ObjectStore, ptr: Pointer | str, *, workdir: Path | None = None) -> Card:
    return card_of(store, resolve(store, ptr, workdir=workdir))


def render_card(card: Card) -> str:
    summary = " ".join(card.summary.replace('"', "'").split())
    parts = [card.ptr, card.kind, f"{card.tokens:,} tok", f'"{summary}"']
    if card.created_by:
        parts.append(f"by {card.created_by}")
    if card.taint:
        parts.append("untrusted")
    return "[" + " · ".join(parts) + "]"
