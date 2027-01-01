"""The parent/child contract on pointers: a brief (the task, its inputs pinned by hash and the repo root it starts
from) and a report (summary, output pointers, trace, read-set). Pure apart from store and git reads; the text forms
are byte-stable for the same data (a later prompt-cache segment)."""
from __future__ import annotations

import json
import re
from collections.abc import Sequence
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Any, Literal

from rat.ptr import settings
from rat.ptr.cards import card_for, render_card
from rat.ptr.errors import PtrError
from rat.ptr.hashing import short_id
from rat.ptr.objects import ObjectStore
from rat.ptr.pointer import format_pointer, parse_pointer
from rat.ptr.resolve import resolve
from rat.tokens import estimate_tokens

ChildPath = Literal["tree", "chat"]
ReportStatus = Literal["done", "failed", "partial", "cancelled"]
PTR_IN_TEXT = re.compile(r"ptr://[^\s\"'<>`]+")
SUMMARY_WORDS = 150
CARD_TOKENS = 350
CARD_OUTPUTS = 6
REPORT_HINT = 'When you finish: python -m rat.ptr report --summary "<≤150 words>" [--output <ptr> …]'


@dataclass(frozen=True)
class PinnedInput:
    ptr: str              # canonical and pinned: blob/<oid>, ref/<name>@<oid>, repo/<path>@<tree-or-commit sha>
    oid: str              # the hash resolved at pin time (for a repo pointer, the file blob's oid)
    why: str = ""         # one line, shown in the card


@dataclass(frozen=True)
class DerefBudget:
    deref_tokens: int = 40_000   # RAT_PTR_DEREF_BUDGET


@dataclass(frozen=True)
class ChildBrief:
    ns: str                      # ref namespace of this child, e.g. "tree/ab12cd/leaf-3"
    path: ChildPath
    parent: str                  # parent ns ("" for a top-level tree or the user's chat)
    task: str
    inputs: tuple[PinnedInput, ...]
    repo_root: str               # "git-tree:<sha>" or "" outside git
    check: str = ""
    budget: DerefBudget = DerefBudget()
    write_ns: tuple[str, ...] = ()   # defaults to (ns + "/",)
    note: str = ""               # shown in the header, e.g. "re-pinned: 2 inputs changed since planned"


@dataclass(frozen=True)
class OutputRef:
    ptr: str
    kind: str
    title: str = ""


@dataclass(frozen=True)
class ReadEntry:
    oid: str
    source: Literal["deref", "declared", "changed"]
    path: str = ""               # repo path when known (staleness works by path)
    tokens: int = 0


@dataclass(frozen=True)
class ChildReport:
    ns: str
    status: ReportStatus
    summary: str
    summary_by: Literal["agent", "model", "fallback"]
    outputs: tuple[OutputRef, ...]
    trace: str
    read_set: tuple[ReadEntry, ...]
    base_root: str
    end_root: str
    deref_tokens: int = 0
    tokens: int = 0
    cost_usd: float = 0.0


def current_root(workdir: Path) -> str:
    """"git-tree:" + the folder's snapshot tree (uncommitted work included); "" outside git."""
    from rat.worktree import snapshot_tree

    sha = snapshot_tree(Path(workdir))
    return f"git-tree:{sha}" if sha else ""


# ── pinning ──────────────────────────────────────────────────────────────────

def root_sha(repo_root: str) -> str:
    return repo_root.removeprefix("git-tree:")


def pin_one(store: ObjectStore, text: str, *, workdir: Path, repo_root: str) -> PinnedInput:
    """One pointer in its pinned form; NOT_FOUND (a missing ref or file) means the brief is not made."""
    p = parse_pointer(text)
    if p.scheme == "ref" and not p.at:
        oid = store.ref_get(p.target)
        if oid is None:
            raise PtrError("NOT_FOUND", f"no ref {p.target}")
        p = replace(p, at=short_id(oid))
    elif p.scheme == "repo" and p.at == "wt":
        sha = root_sha(repo_root)
        if not sha:  # outside git: pin the bytes as they are now
            r = resolve(store, p, workdir=workdir)
            p = replace(p, scheme="blob", target=short_id(r.base_oid), at=None)
        else:
            p = replace(p, at=sha[:12])
    r = resolve(store, p, workdir=workdir)
    return PinnedInput(format_pointer(p), r.oid)


def _clean(text: str) -> str:
    return text.rstrip(".,;:)]}")


def pin_inputs(store: ObjectStore, raw: Sequence[tuple[str, str]], *, workdir: Path,
               repo_root: str) -> tuple[PinnedInput, ...]:
    """In order; inputs naming the same object collapse into the first, with their whys joined."""
    out: dict[str, PinnedInput] = {}
    for text, why in raw:
        pin = pin_one(store, text, workdir=workdir, repo_root=repo_root)
        if pin.oid in out:
            old = out[pin.oid]
            whys = [w for w in (old.why, why) if w]
            out[pin.oid] = replace(old, why="; ".join(dict.fromkeys(whys)))
        else:
            out[pin.oid] = replace(pin, why=" ".join(why.split()))
    return tuple(out.values())


def pin_task_text(store: ObjectStore, task: str, *, workdir: Path, repo_root: str) -> str:
    """The task with every pointer in it rewritten to its pinned form."""
    def one(m: re.Match) -> str:
        text = _clean(m.group(0))
        return pin_one(store, text, workdir=workdir, repo_root=repo_root).ptr + m.group(0)[len(text):]
    return PTR_IN_TEXT.sub(one, task)


def make_brief(store: ObjectStore, *, ns: str, path: ChildPath, parent: str, task: str,
               inputs: Sequence[tuple[str, str]], workdir: Path, check: str = "",
               budget: DerefBudget | None = None, repo_root: str | None = None) -> ChildBrief:
    """repo_root None: the folder now (uncommitted work included)."""
    if repo_root is None:
        repo_root = current_root(workdir)
    task = pin_task_text(store, task, workdir=workdir, repo_root=repo_root)
    pinned = pin_inputs(store, inputs, workdir=workdir, repo_root=repo_root)
    return ChildBrief(ns, path, parent, task, pinned, repo_root, check,
                      budget or DerefBudget(settings.deref_budget()), (ns + "/",))


# ── storing ──────────────────────────────────────────────────────────────────

def _save(store: ObjectStore, name: str, obj: object, title: str, by: str, expected_old: str | None) -> str:
    data = json.dumps(asdict(obj), ensure_ascii=False, sort_keys=True, indent=1)  # type: ignore[call-overload]
    oid = store.put_blob(data, "json", title=title, created_by=by)
    if store.ref_get(name) != oid:
        store.ref_set(name, oid, expected_old, by=by)
    return f"ptr://ref/{name}@{short_id(oid)}"


def save_brief(store: ObjectStore, brief: ChildBrief, *, expected_old: str | None = None,
               by: str = "harness") -> str:
    """A json blob under <ns>/brief, compare-and-set; returns the pinned pointer."""
    return _save(store, f"{brief.ns}/brief", brief, f"brief {brief.ns}", by, expected_old)


def brief_from_dict(d: dict) -> ChildBrief:
    return ChildBrief(**{**d, "inputs": tuple(PinnedInput(**i) for i in d["inputs"]),
                         "budget": DerefBudget(**d["budget"]), "write_ns": tuple(d["write_ns"])})


def report_from_dict(d: dict) -> ChildReport:
    return ChildReport(**{**d, "outputs": tuple(OutputRef(**o) for o in d["outputs"]),
                          "read_set": tuple(ReadEntry(**e) for e in d["read_set"])})


def _load(store: ObjectStore, name: str) -> dict | None:
    oid = store.ref_get(name)
    return None if oid is None else json.loads(store.get(oid))


def load_brief(store: ObjectStore, ns: str) -> ChildBrief:
    d = _load(store, f"{ns}/brief")
    if d is None:
        raise PtrError("NOT_FOUND", f"no brief for {ns}")
    return brief_from_dict(d)


def save_report(store: ObjectStore, report: ChildReport, *, by: str = "harness") -> str:
    """The final report under <ns>/report (the harness writes it; a rerun replaces it)."""
    name = f"{report.ns}/report"
    return _save(store, name, report, f"{report.ns}: {first_line(report.summary)}"[:80], by, store.ref_get(name))


def load_report(store: ObjectStore, ns: str) -> ChildReport | None:
    d = _load(store, f"{ns}/report")
    return None if d is None else report_from_dict(d)


# ── text ─────────────────────────────────────────────────────────────────────

def first_line(text: str) -> str:
    return next((ln.strip() for ln in text.splitlines() if ln.strip()), "")


def clip_words(text: str, n: int = SUMMARY_WORDS) -> str:
    words = text.split()
    return " ".join(words) if len(words) <= n else " ".join(words[:n]) + " …"


def _card(store: ObjectStore, ptr: str, workdir: Path | None) -> str:
    try:
        return render_card(card_for(store, ptr, workdir=workdir))
    except PtrError as exc:
        return f"[{ptr} · {exc.code.lower()}]"


def render_brief(store: ObjectStore, brief: ChildBrief, *, workdir: Path | None = None) -> str:
    """The fixed text block a child sees: header, pinned input cards, how to report."""
    root = f"git-tree:{root_sha(brief.repo_root)[:12]}" if brief.repo_root else "no git root"
    head = f"[BRIEF {brief.ns} · root {root} · deref budget {brief.budget.deref_tokens:,} tok"
    lines = [head + (f" · {brief.note}]" if brief.note else "]")]
    if brief.inputs:
        lines.append("Inputs (pinned; read them with python -m rat.ptr deref <ptr>):")
        for inp in brief.inputs:
            lines.append(f"- {_card(store, inp.ptr, workdir)}" + (f"  why: {inp.why}" if inp.why else ""))
    lines += [REPORT_HINT, "[/BRIEF]"]
    return "\n".join(lines)


def _output_card(store: ObjectStore, out: OutputRef) -> str:
    try:
        card = card_for(store, out.ptr)
        tokens = f"{card.tokens:,} tok"
    except PtrError:
        tokens = "?"
    title = " ".join((out.title or "").replace('"', "'").split())[:60]
    return f"[{out.ptr} · {out.kind} · {tokens}" + (f' · "{title}"]' if title else "]")


def render_report_card(store: ObjectStore, report: ChildReport, *, freshness: Any = None,
                       report_ptr: str = "") -> str:
    """About 350 tokens at most: the summary (≤150 words), up to 6 output cards, the trace, the read-set size."""
    name = report.ns.rsplit("/", 1)[-1]
    flag = ""
    if freshness is not None:
        paths = ", ".join(freshness.relevant[:5])
        flag = {"fresh": " · fresh", "stale_irrelevant": f" · ⚠ changed after it read: {paths or 'other files'} (not used)",
                "stale_relevant": f" · ⚠ stale: {paths} changed after it read them"}[freshness.verdict]
    outs = [_output_card(store, o) for o in report.outputs[:CARD_OUTPUTS]]
    if len(report.outputs) > CARD_OUTPUTS:
        more = f"+{len(report.outputs) - CARD_OUTPUTS} more"
        outs.append(f"{more} in {report_ptr}" if report_ptr else more)
    deref = sum(1 for e in report.read_set if e.source == "deref")
    lines = [f"[CHILD REPORT · {report.status} · {name} ({report.ns}){flag}]", clip_words(report.summary)]
    if outs:
        lines.append("outputs: " + " ".join(outs))
    if report.trace:
        lines.append(f"trace: {_output_card(store, OutputRef(report.trace, 'trace', f'{name} trajectory'))}")
    lines.append(f"read: {len(report.read_set)} objects ({deref} deref, {len(report.read_set) - deref} declared)"
                 f" · deref {report.deref_tokens:,} tok")
    lines.append("[/CHILD REPORT]")
    text = "\n".join(lines)
    while estimate_tokens(text) > CARD_TOKENS and len(lines[1].split()) > 20:  # long pointers: shorten the summary
        lines[1] = clip_words(lines[1], len(lines[1].split()) * 3 // 4)
        text = "\n".join(lines)
    return text
