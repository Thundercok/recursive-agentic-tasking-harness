"""The pointer tools as plain functions: plain data in, a ToolResult out. They never print, read stdin or exit; the only
I/O is the store, git and (ask) the model call the context provides. The registry over them is rat.ptr.api."""
from __future__ import annotations

import difflib
import functools
import hashlib
import re
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import Any, Callable

from rat.ptr import settings
from rat.ptr.cards import card_for, card_of, render_card
from rat.ptr.errors import PtrError
from rat.ptr.hashing import short_id
from rat.ptr.objects import ObjectStore
from rat.ptr.pointer import format_pointer
from rat.ptr.resolve import Resolved, as_pointer, resolve
from rat.tokens import estimate_tokens

Asker = Callable[[str, str], str]  # (model, prompt) -> answer
ASK_PROMPT_V1 = ("Answer the question using only the content below. If the content does not say, answer "
                 "\"not in the content\". Be brief.\n\nQuestion: {question}\n\n<content{note}>\n{content}\n</content>\n")
SUMMARY_Q_V1 = "In one line of at most 15 words: what is this?"
ASK_CONTENT_CHARS = 12_000
ASK_TIMEOUT = 120.0
PEEK_CHARS = 2_200
LINE_CHARS = 160
DIFF_CHARS = 16_000
MORE = "\n… more: python -m rat.ptr deref {ptr} --cursor {cursor}"


@dataclass(frozen=True)
class ToolContext:
    workdir: Path
    store: ObjectStore
    agent: str = "cli"                      # created_by / reflog "by"
    write_ns: tuple[str, ...] = ()          # allowed ref prefixes; () = no restriction
    asker: Asker | None = None              # None: the local Ollama summary model
    cloud_asker: Asker | None = None        # used only with RAT_PTR_ASK_CLOUD=1 and no local model
    cloud_model: str = "agy-cheap"
    session: Any = None                     # rat.ptr.session.ChildSession: logs reads, enforces the deref budget


@dataclass
class ToolResult:
    ok: bool
    text: str                               # what the agent sees
    ptr: str | None = None                  # canonical pinned pointer of what was read or written
    oid: str | None = None
    tokens: int = 0
    next: str | None = None                 # continuation cursor (deref)
    read: list[str] = field(default_factory=list)  # oids read: the Phase 2 read-set is the union of these
    detail: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return asdict(self)


def failure(exc: PtrError) -> ToolResult:
    return ToolResult(False, f"ERROR {exc.code}: {exc.message}", detail={**exc.detail, "code": exc.code,
                                                                          "error": exc.to_dict()})


def _guarded(fn: Callable[..., ToolResult]) -> Callable[..., ToolResult]:
    @functools.wraps(fn)
    def run(*args, **kwargs) -> ToolResult:
        try:
            return fn(*args, **kwargs)
        except PtrError as exc:
            return failure(exc)
    return run


def _read(r: Resolved) -> list[str]:
    return list(dict.fromkeys((r.oid, r.base_oid)))


def _text(r: Resolved) -> str:
    return r.data.decode("utf-8", "replace")


@_guarded
def deref(ctx: ToolContext, ptr: str, max_tokens: int = 4000, cursor: str | None = None) -> ToolResult:
    """Up to max_tokens of what ptr holds, cut on line boundaries; next is the cursor of the rest. A tree lists cards."""
    r = resolve(ctx.store, ptr, workdir=ctx.workdir)
    if r.kind == "tree":
        rows = [f"{name}  {render_card(card_for(ctx.store, f'{r.source}/{name}', workdir=ctx.workdir))}"
                for name, _kind, _oid in ctx.store.tree_entries(r.oid)]
        text = "\n".join(rows) or "(empty tree)"
        return ToolResult(True, text, r.source, r.oid, estimate_tokens(text), read=_read(r))
    lines = _text(r).splitlines(keepends=True)
    start = 0
    if cursor:
        cur_oid, _, line = cursor.rpartition(":")
        if cur_oid != short_id(r.oid) or not line.isdigit():
            raise PtrError("BAD_PTR", f"cursor {cursor} is not for {r.source}")
        start = int(line)
    end, used, budget = start, 0, max(1, max_tokens) * 4
    while end < len(lines) and (end == start or used + len(lines[end]) <= budget):
        used += len(lines[end])
        end += 1
    chunk = "".join(lines[start:end])
    nxt = f"{short_id(r.oid)}:{end}" if end < len(lines) else None
    text = chunk + (MORE.format(ptr=r.source, cursor=nxt) if nxt else "")
    return ToolResult(True, text, r.source, r.oid, estimate_tokens(chunk), nxt, _read(r), {"lines": [start + 1, end]})


def _clip(line: str) -> str:
    line = line.rstrip("\n")
    return line if len(line) <= LINE_CHARS else line[:LINE_CHARS] + "…"


def _capped(lines: list[str], cap: int) -> list[str]:
    out, used = [], 0
    for line in lines:
        line = _clip(line)
        if used + len(line) > cap:
            out.append("…")
            break
        out.append(line)
        used += len(line) + 1
    return out


@_guarded
def peek(ctx: ToolContext, ptr: str, head: int = 20, tail: int = 10) -> ToolResult:
    """The card plus the first and last lines; never more than about 600 tokens."""
    r = resolve(ctx.store, ptr, workdir=ctx.workdir)
    card = render_card(card_of(ctx.store, r))
    lines = [] if r.kind == "tree" else _text(r).splitlines()
    if len(lines) <= head + tail:
        shown = _capped(lines, PEEK_CHARS)
    else:
        middle = [f"… {len(lines) - head - tail:,} lines …"]
        shown = _capped(lines[:head], PEEK_CHARS * 2 // 3) + middle + (_capped(lines[-tail:], PEEK_CHARS // 3)
                                                                       if tail else [])
    text = card + ("\n" + "\n".join(shown) if shown else "")
    return ToolResult(True, text, r.source, r.oid, estimate_tokens(text), read=_read(r))


def _matcher(pattern: str, regex: bool, ignore_case: bool) -> Callable[[str], bool]:
    if regex:
        try:
            rx = re.compile(pattern, re.IGNORECASE if ignore_case else 0)
        except re.error as exc:
            raise PtrError("BAD_INPUT", f"bad regex: {exc}") from exc
        return lambda line: rx.search(line) is not None
    if ignore_case:
        low = pattern.lower()
        return lambda line: low in line.lower()
    return lambda line: pattern in line


def _grep_targets(ctx: ToolContext, r: Resolved) -> list[tuple[str, str, bytes]]:
    if r.kind != "tree":
        return [("", r.oid, r.data)]
    out: list[tuple[str, str, bytes]] = []
    stack = [("", r.oid)]
    while stack:
        prefix, tree = stack.pop()
        for name, kind, oid in ctx.store.tree_entries(tree):
            path = f"{prefix}{name}"
            if kind == "tree":
                stack.append((path + "/", oid))
            elif kind != "bytes":
                out.append((path, oid, ctx.store.get(oid)))
    return sorted(out)


@_guarded
def grep(ctx: ToolContext, ptr: str, pattern: str, regex: bool = False, ignore_case: bool = False,
         max_hits: int = 50, context: int = 0) -> ToolResult:
    """path:line:text hits in a blob, repo file or tree (recursive); plain substring by default."""
    r = resolve(ctx.store, ptr, workdir=ctx.workdir)
    match = _matcher(pattern, regex, ignore_case)
    rows: list[str] = []
    hits, cut, read = 0, False, _read(r)
    for label, oid, data in _grep_targets(ctx, r):
        read.append(oid)
        lines = data.decode("utf-8", "replace").splitlines()
        shown: set[int] = set()
        for i, line in enumerate(lines):
            if not match(line):
                continue
            if hits >= max_hits:
                cut = True
                break
            hits += 1
            for j in range(max(0, i - context), min(len(lines), i + context + 1)):
                if j not in shown:
                    shown.add(j)
                    sep = ":" if j == i else "-"
                    rows.append(f"{label}{sep if label else ''}{j + 1}{sep}{_clip(lines[j])}")
        if cut:
            break
    text = "\n".join(rows) or "(no matches)"
    if cut:
        text += f"\n(first {max_hits} hits; more were cut)"
    return ToolResult(True, text, r.source, r.oid, estimate_tokens(text), read=list(dict.fromkeys(read)),
                      detail={"hits": hits, "cut": cut})


def _default_model() -> str:
    from rat import local_models
    from rat.config import load_config

    return local_models.summary_model(load_config().local_model)


def _local_asker(model: str, prompt: str) -> str:
    from rat import local_models

    return local_models.local_text(model, prompt, role="ptr_ask", timeout=ASK_TIMEOUT)


def _pick_asker(ctx: ToolContext, model: str) -> tuple[Asker, str]:
    """(asker, the model that will answer): the context's, else local Ollama, else the opt-in cloud one."""
    if ctx.asker is not None:
        return ctx.asker, model
    from rat import local_models

    ready, why = local_models.model_ready(model)
    if ready:
        return _local_asker, model
    if settings.ask_cloud() and ctx.cloud_asker is not None:
        return ctx.cloud_asker, ctx.cloud_model
    raise PtrError("NO_MODEL", f"no local model ready ({why}); set RAT_PTR_ASK_CLOUD=1 to allow a cloud model",
                   {"model": model})


def _ask(ctx: ToolContext, r: Resolved, question: str, model: str | None) -> tuple[str, str, bool, str]:
    """(answer, answer oid, cached, model that answered)."""
    name = model or _default_model()
    params = {"q_sha": hashlib.sha256(question.encode()).hexdigest()}
    candidates = [name] + ([ctx.cloud_model] if settings.ask_cloud() and ctx.asker is None else [])
    for m in candidates:
        hit = ctx.store.derived_get("ask", 1, m, params, [r.oid])
        if hit:
            return ctx.store.get(hit).decode("utf-8", "replace").strip(), hit, True, m
    call, used = _pick_asker(ctx, name)
    content = _text(r)
    note = "" if len(content) <= ASK_CONTENT_CHARS else f" clipped to its first {ASK_CONTENT_CHARS:,} characters"
    answer = (call(used, ASK_PROMPT_V1.format(question=question, note=note, content=content[:ASK_CONTENT_CHARS]))
              or "").strip()
    if not answer:
        raise PtrError("NO_MODEL", f"{used} gave no answer (busy, stopped or timed out)", {"model": used})
    out = ctx.store.put_blob(answer, "text", created_by=f"ask:{used}")
    ctx.store.derived_put("ask", 1, used, params, [r.oid], out)
    return answer, out, False, used


@_guarded
def ask(ctx: ToolContext, ptr: str, question: str, model: str | None = None) -> ToolResult:
    """A short answer about what ptr holds, from a cheap model; cached per (object, question, model)."""
    r = resolve(ctx.store, ptr, workdir=ctx.workdir)
    answer, out, cached, used = _ask(ctx, r, question, model)
    text = answer + ("\n(cached)" if cached else "")
    return ToolResult(True, text, r.source, out, estimate_tokens(answer), read=_read(r),
                      detail={"cached": cached, "model": used})


@_guarded
def summary(ctx: ToolContext, ptr: str, model: str | None = None) -> ToolResult:
    """The fixed summary question; its answer becomes the card summary of the object."""
    r = resolve(ctx.store, ptr, workdir=ctx.workdir)
    answer, out, cached, used = _ask(ctx, r, SUMMARY_Q_V1, model)
    ctx.store.derived_put("summary", 1, used, {}, [r.oid], out)
    text = answer + ("\n(cached)" if cached else "")
    return ToolResult(True, text, r.source, out, estimate_tokens(answer), read=_read(r),
                      detail={"cached": cached, "model": used})


def _changed(ctx: ToolContext, ptr: str) -> ToolResult:
    p = as_pointer(ptr)
    if p.scheme == "ref" and p.at:
        old, new = ctx.store.resolve_prefix(p.at), ctx.store.ref_get(p.target)
        now = f"ptr://ref/{p.target}"
    elif p.scheme == "repo" and p.at and p.at != "wt":
        old = resolve(ctx.store, p, workdir=ctx.workdir).oid
        now = format_pointer(replace(p, at="wt"))
        new = resolve(ctx.store, now, workdir=ctx.workdir).oid
    elif p.scheme in ("blob", "tree"):
        old = new = resolve(ctx.store, p, workdir=ctx.workdir).oid  # content-addressed: never changes
        now = ptr
    else:
        raise PtrError("BAD_PTR", "--changed needs a pinned pointer: ref/<name>@<oid>, repo/<path>@<sha>, blob or tree")
    status = "fresh" if old == new else "stale"
    text = f"{status}: {ptr} -> {now} ({short_id(old)} -> {short_id(new) if new else 'none'})"
    return ToolResult(True, text, ptr, new, read=[o for o in (old, new) if o],
                      detail={"status": status, "old_oid": old, "new_oid": new})


@_guarded
def diff(ctx: ToolContext, a: str, b: str | None = None, changed: bool = False) -> ToolResult:
    """A unified diff of two pointers, entry changes of two trees, or (changed) fresh/stale of one pinned pointer."""
    if changed:
        return _changed(ctx, a)
    if not b:
        raise PtrError("BAD_PTR", "diff needs two pointers, or one with changed")
    ra, rb = resolve(ctx.store, a, workdir=ctx.workdir), resolve(ctx.store, b, workdir=ctx.workdir)
    if ra.kind == "tree" and rb.kind == "tree":
        ea = {n: o for n, _k, o in ctx.store.tree_entries(ra.oid)}
        eb = {n: o for n, _k, o in ctx.store.tree_entries(rb.oid)}
        rows = [f"- {n}" for n in sorted(ea.keys() - eb.keys())] + [f"+ {n}" for n in sorted(eb.keys() - ea.keys())]
        rows += [f"~ {n}" for n in sorted(ea.keys() & eb.keys()) if ea[n] != eb[n]]
    else:
        rows = [ln.rstrip("\n") for ln in difflib.unified_diff(
            _text(ra).splitlines(keepends=True), _text(rb).splitlines(keepends=True), ra.source, rb.source, n=3)]
    text = "\n".join(rows) or "(no difference)"
    if len(text) > DIFF_CHARS:
        text = text[:DIFF_CHARS] + "\n… (diff cut at about 4,000 tokens)"
    return ToolResult(True, text, None, None, estimate_tokens(text), read=_read(ra) + _read(rb),
                      detail={"same": ra.oid == rb.oid})


def _oid_of(ctx: ToolContext, value: str) -> str:
    if value.startswith("ptr://"):
        return resolve(ctx.store, value, workdir=ctx.workdir).oid
    return ctx.store.resolve_prefix(value)


@_guarded
def set_ref(ctx: ToolContext, name: str, new: str, expected_old: str | None) -> ToolResult:
    """Compare-and-set a ref to an object; expected_old None or "-" means the ref must not exist yet."""
    if ctx.write_ns and not any(name.startswith(p) for p in ctx.write_ns):
        raise PtrError("DENIED", f"ref {name} is outside this writer's namespace ({', '.join(ctx.write_ns)})")
    oid = _oid_of(ctx, new)
    old = None if expected_old in (None, "", "-") else _oid_of(ctx, expected_old)
    ctx.store.ref_set(name, oid, old, by=ctx.agent)
    ptr = f"ptr://ref/{name}@{short_id(oid)}"
    return ToolResult(True, f"ref {name} -> {short_id(oid)}", ptr, oid, detail={"old": old})


@_guarded
def put(ctx: ToolContext, data: str | bytes, kind: str, title: str = "", taint: str = "", ref: str | None = None,
        expected_old: str | None = None) -> ToolResult:
    """Store data as a blob of kind and return its card; with ref, also compare-and-set that ref to it."""
    raw = data.encode("utf-8", "surrogateescape") if isinstance(data, str) else data  # the CLI's stdin bytes
    oid = ctx.store.put_blob(raw, kind, title=title, created_by=ctx.agent, taint=taint)
    card = card_for(ctx.store, f"ptr://blob/{oid}", workdir=ctx.workdir)
    result = ToolResult(True, render_card(card), card.ptr, oid, card.tokens)
    if ref:
        moved = set_ref(ctx, ref, oid, expected_old)
        if not moved.ok:
            return replace(moved, ptr=card.ptr, oid=oid)
        result.text += f"\n{moved.text}"
        result.detail["ref"] = moved.ptr
    return result


@_guarded
def card(ctx: ToolContext, ptr: str) -> ToolResult:
    c = card_for(ctx.store, ptr, workdir=ctx.workdir)
    return ToolResult(True, render_card(c), c.ptr, tokens=c.tokens)


@_guarded
def ref_show(ctx: ToolContext, name: str, log: bool = False) -> ToolResult:
    current = ctx.store.ref_get(name)
    if current is None:
        raise PtrError("NOT_FOUND", f"no ref {name}")
    text = render_card(card_for(ctx.store, f"ptr://ref/{name}", workdir=ctx.workdir))
    entries = ctx.store.reflog(name) if log else []
    text += "".join(f"\n{e['by'] or '?'}: {short_id(e['old']) if e['old'] else 'none'} -> {short_id(e['new'])}"
                    for e in entries)
    return ToolResult(True, text, f"ptr://ref/{name}@{short_id(current)}", current, detail={"reflog": entries})
