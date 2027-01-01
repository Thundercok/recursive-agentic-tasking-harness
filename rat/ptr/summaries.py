"""The derived summary cache: a summary is keyed to the exact bytes, the model that wrote it and the prompt, so it
never goes silently stale and one sibling's summary improves every other sibling's cards. Local model first; the
cloud only with RAT_PTR_ASK_CLOUD=1 and a cloud asker in the context. Without a model, a deterministic fallback is
stored under model "fallback", never under a model name, so a later model run still happens."""
from __future__ import annotations

import hashlib
import time
from dataclasses import dataclass
from typing import Literal

from rat.log import warn
from rat.ptr import settings
from rat.ptr.events import log_event
from rat.ptr.hashing import short_id
from rat.ptr.objects import ObjectStore
from rat.ptr.tools import ASK_CONTENT_CHARS, Asker, ToolContext, _default_model

SUMMARY_FN = "summary"
SUMMARY_VERSION = 1
SUMMARY_PROMPT_V1 = ("Summarize for a coding agent in at most {n} words: what it is, key facts, file paths.\n\n"
                     "<content>\n{content}\n</content>\n")
FALLBACK = "fallback"


@dataclass(frozen=True)
class Summary:
    oid: str
    text: str
    model: str
    cached: bool
    by: Literal["model", "fallback"]


def summary_params(max_words: int) -> dict:
    return {"max_words": max_words, "prompt": hashlib.sha256(SUMMARY_PROMPT_V1.encode()).hexdigest()[:12]}


def fallback_summary(text: str, max_words: int = 150) -> str:
    """The first non-empty lines, up to max_words words."""
    words: list[str] = []
    for line in text.splitlines():
        words += line.split()
        if len(words) >= max_words:
            break
    return " ".join(words[:max_words])


def _asker(ctx: ToolContext, timeout_s: float) -> tuple[Asker, str] | None:
    model = _default_model()
    if ctx.asker is not None:
        return ctx.asker, model
    from rat import local_models

    if local_models.model_ready(model)[0]:
        return (lambda m, p: local_models.local_text(m, p, role="ptr_summary", timeout=timeout_s)), model
    if settings.ask_cloud() and ctx.cloud_asker is not None:
        return ctx.cloud_asker, ctx.cloud_model
    return None


def _model_answer(store: ObjectStore, oid: str, max_words: int, ctx: ToolContext, timeout_s: float) -> tuple[str, str]:
    picked = _asker(ctx, timeout_s)
    if picked is None:
        return "", ""
    asker, model = picked
    content = store.get(oid).decode("utf-8", "replace")[:ASK_CONTENT_CHARS]
    try:
        text = asker(model, SUMMARY_PROMPT_V1.format(n=max_words, content=content))
    except Exception as exc:  # noqa: BLE001 - a timeout or a down model: the fallback stands in
        warn("pointers: no summary from %s: %s", model, exc)
        return "", model
    return " ".join((text or "").split()[:max_words]), model


def summarize(store: ObjectStore, oid: str, *, max_words: int = 150, ctx: ToolContext | None = None,
              timeout_s: float = 20.0) -> Summary:
    """A cached model summary of oid, else a new one, else the fallback."""
    start = time.monotonic()
    params = summary_params(max_words)
    rows = [(m, out) for m, p, out in store.derived_all(SUMMARY_FN, SUMMARY_VERSION, oid) if p == params]
    by_model = [r for r in rows if r[0] != FALLBACK]
    if by_model:
        model, out = by_model[0]
        result = Summary(oid, store.get(out).decode("utf-8", "replace"), model, True, "model")
    else:
        text, model = _model_answer(store, oid, max_words, ctx or ToolContext(store.root, store), timeout_s)
        if text:
            out = store.put_blob(text, "text", title=text[:80], created_by=f"summary:{model}")
            store.derived_put(SUMMARY_FN, SUMMARY_VERSION, model, params, [oid], out)
            result = Summary(oid, text, model, False, "model")
        elif rows:
            result = Summary(oid, store.get(rows[0][1]).decode("utf-8", "replace"), FALLBACK, True, "fallback")
        else:
            text = fallback_summary(store.get(oid).decode("utf-8", "replace"), max_words)
            out = store.put_blob(text or "(empty)", "text", title=text[:80], created_by="summary:fallback")
            store.derived_put(SUMMARY_FN, SUMMARY_VERSION, FALLBACK, params, [oid], out)
            result = Summary(oid, text, FALLBACK, False, "fallback")
    log_event(store, "summary", oid=short_id(oid), cached=result.cached, by=result.by, model=result.model,
              ms=round((time.monotonic() - start) * 1000))
    return result
