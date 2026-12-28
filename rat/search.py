"""/search: Cross-chat & ledger full-text BM25 search across active & archived chats."""
from __future__ import annotations

import math
import re
import unicodedata
from collections import Counter
from dataclasses import dataclass, replace
from pathlib import Path

from rat.archive import _safe_redact
from rat.app_chats import APPS, chats_of
from rat.pastes import collapse

MAX_PER_APP_CHAT = 2
# \w, not [A-Za-z0-9_]: the ASCII class cut "đăng nhập" into "ng" and "nh", so Vietnamese queries found
# nothing or matched unrelated turns.
_TOKEN_RE = re.compile(r"\w{2,}")


@dataclass(frozen=True)
class SearchHit:
    project_dir: Path
    chat_id: str
    chat_title: str
    archived: bool
    source_kind: str  # "title" | "turn" | "ledger:constraint" | "ledger:decision" | "ledger:task" | "ledger:fact" | "brainstorm" | a key of APPS
    turn_index: int | None
    score: float
    snippet: str
    quote_text: str


@dataclass(frozen=True)
class _Doc:
    project_dir: Path
    chat_id: str
    chat_title: str
    archived: bool
    source_kind: str
    turn_index: int | None
    search_text: str
    snippet: str
    quote_text: str


def _tokenize(text: str) -> list[str]:
    # NFC: the same word typed with combining accents (macOS, some IMEs) must match the precomposed one.
    return [m.group(0).lower() for m in _TOKEN_RE.finditer(unicodedata.normalize("NFC", text or ""))]


def _make_snippet(text: str, query_terms: list[str], width: int = 120) -> str:
    flat = " ".join(collapse(text).split())
    if len(flat) <= width:
        return flat
    low = flat.lower()
    pos = -1
    for term in query_terms:
        idx = low.find(term.lower())
        if idx >= 0:
            pos = idx
            break
    if pos < 0:
        return flat[: width - 1] + "…"
    start = max(0, pos - 30)
    end = min(len(flat), start + width)
    piece = flat[start:end]
    if start > 0:
        piece = "…" + piece
    if end < len(flat):
        piece = piece + "…"
    return piece


def _collect_project_docs(store, project_dir: Path) -> list[_Doc]:
    docs: list[_Doc] = []
    proj = project_dir.resolve()
    archived_ids = {c.chat_id for c in store.list_archived_chats(proj)}
    chats = store.list_chats(proj, include_archived=True)
    for c in chats:
        is_arch = c.chat_id in archived_ids
        turns = store.load_turns(proj, chat_id=c.chat_id, limit=0)
        # The title is one doc of its own: inside every turn's text, a word of the title listed every turn of
        # that chat, each with a snippet that did not hold the word.
        docs.append(
            _Doc(
                project_dir=proj,
                chat_id=c.chat_id,
                chat_title=c.title,
                archived=is_arch,
                source_kind="title",
                turn_index=None,
                search_text=c.title,
                snippet=c.title,
                quote_text=f"[chat · {c.title}]",
            )
        )
        for idx, t in enumerate(turns, 1):
            combined = f"{t.prompt}\n{t.response}"
            if not combined.strip():
                continue
            qtxt = f"[from {c.title} · turn {idx} ({t.agent})]\nUser: {collapse(t.prompt).strip()[:240]}\nAnswer: {t.response.strip()[:500]}"
            docs.append(
                _Doc(
                    project_dir=proj,
                    chat_id=c.chat_id,
                    chat_title=c.title,
                    archived=is_arch,
                    source_kind="turn",
                    turn_index=idx,
                    search_text=combined,
                    snippet=f"{t.prompt.strip()} — {t.response.strip()}",
                    quote_text=qtxt,
                )
            )
        st = store.get_session_state(proj, chat_id=c.chat_id)
        for kind_lbl, mapping in (
            ("ledger:constraint", st.constraints),
            ("ledger:decision", st.decisions),
            ("ledger:task", st.open_tasks),
            ("ledger:task", st.completed_tasks),
            ("ledger:fact", st.facts),
        ):
            for k, v in mapping.items():
                sk = "brainstorm" if (kind_lbl == "ledger:decision" and k.startswith("brainstorm:")) else kind_lbl
                body = f"{k}: {v}" if k.lower() != v.lower() else v
                docs.append(
                    _Doc(
                        project_dir=proj,
                        chat_id=c.chat_id,
                        chat_title=c.title,
                        archived=is_arch,
                        source_kind=sk,
                        turn_index=None,
                        search_text=f"{k} {v}",
                        snippet=body,
                        quote_text=f"[{sk} · {c.title}] {body}",
                    )
                )
    for chat in chats_of(proj):
        for idx, x in enumerate(chat.turns, 1):
            docs.append(
                _Doc(
                    project_dir=proj,
                    chat_id=chat.chat_id,
                    chat_title=chat.title,
                    archived=False,
                    source_kind=chat.source,
                    turn_index=idx,
                    search_text=f"{chat.title}\n{x.prompt}\n{x.said}",
                    snippet=f"{x.prompt} — {x.said}",
                    quote_text=f"[from {APPS[chat.source]}: {chat.title} · turn {idx}]\nUser: {x.prompt[:240]}\nAnswer: {x.answer[:500]}",
                )
            )
    return docs


def search_history(
    store,
    project_dir: Path,
    query: str,
    *,
    all_projects: bool = False,
    limit: int = 12,
) -> list[SearchHit]:
    """Run BM25 + exact-phrase ranked search across chats, archived chats, brainstorms, and ledgers."""
    q = query.strip()
    q_terms = _tokenize(q)
    if not q or not q_terms:
        return []

    roots: list[Path] = [project_dir.resolve()]
    if all_projects:
        for p in store.discover_projects():
            rp = p.resolve()
            if rp not in roots:
                roots.append(rp)

    docs: list[_Doc] = []
    for root in roots:
        if root.is_dir():
            docs.extend(_collect_project_docs(store, root))
    if not docs:
        return []

    tokenized_docs = [_tokenize(d.search_text) for d in docs]
    n_docs = len(docs)
    avgdl = sum(len(toks) for toks in tokenized_docs) / max(1, n_docs)

    df: Counter[str] = Counter()
    for toks in tokenized_docs:
        for t in set(toks):
            df[t] += 1

    k1 = 1.5
    b = 0.75
    q_low = q.lower()
    hits: list[SearchHit] = []
    for d, toks in zip(docs, tokenized_docs):
        tf = Counter(toks)
        dl = len(toks) or 1
        bm25 = 0.0
        for term in q_terms:
            freq = tf.get(term, 0)
            if freq == 0:
                # Soft prefix bonus for partial identifier matches
                pref = sum(1 for tok in tf if tok.startswith(term) and len(term) >= 3)
                if pref:
                    bm25 += 0.25
                continue
            n_q = df.get(term, 0)
            idf = math.log(1.0 + (n_docs - n_q + 0.5) / (n_q + 0.5))
            denom = freq + k1 * (1.0 - b + b * (dl / max(1.0, avgdl)))
            bm25 += idf * ((freq * (k1 + 1.0)) / denom)

        if bm25 <= 0.0:
            continue
        if q_low in d.search_text.lower():
            bm25 += 2.0
        if d.source_kind in ("brainstorm", "ledger:decision", "ledger:constraint"):
            bm25 *= 1.15

        hits.append(
            SearchHit(
                project_dir=d.project_dir,
                chat_id=d.chat_id,
                chat_title=d.chat_title,
                archived=d.archived,
                source_kind=d.source_kind,
                turn_index=d.turn_index,
                score=round(bm25, 2),
                snippet=_make_snippet(d.snippet, q_terms),
                quote_text=d.quote_text,
            )
        )

    with_text = {(h.project_dir, h.chat_id) for h in hits if h.source_kind != "title"}
    hits = [h for h in hits if h.source_kind != "title" or (h.project_dir, h.chat_id) not in with_text]
    hits.sort(key=lambda h: h.score, reverse=True)
    shown: Counter[tuple[Path, str]] = Counter()  # these chats run to a hundred messages: one would fill the list
    kept: list[SearchHit] = []
    for h in hits:
        if h.source_kind in APPS:
            shown[(h.project_dir, h.chat_id)] += 1
            if shown[(h.project_dir, h.chat_id)] > MAX_PER_APP_CHAT:
                continue
        kept.append(h)
    return [
        replace(h, snippet=_safe_redact(h.snippet), quote_text=_safe_redact(h.quote_text)) if h.source_kind in APPS else h
        for h in kept[: max(1, limit)]
    ]
