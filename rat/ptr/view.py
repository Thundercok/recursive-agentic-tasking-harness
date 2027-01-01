"""A /tree run's reports as a tree a person reads (RAT_PTR=1): every step's report with its patch, check log, answer
and trace, in aligned columns (kind, tokens, age, status), box-drawing branches, a one-line summary each and a
footer with the run's pointer numbers. Colour only on a terminal, and never with NO_COLOR or TERM=dumb."""
from __future__ import annotations

import json
import os
import shutil
import sys
import time
from dataclasses import dataclass
from pathlib import Path

from rat import style
from rat.ptr.contract import ChildReport, first_line, load_report
from rat.ptr.errors import PtrError
from rat.ptr.objects import ObjectStore
from rat.ptr.pointer import parse_pointer
from rat.ptr.resolve import resolve

_TONE = {"dim": style.C_MUTED, "faint": style.C_FAINT, "rule": style.C_RULE, "bold": style.BOLD + style.C_BRIGHT,
         "green": style.C_OK, "red": style.C_ERROR, "yellow": style.C_WARN, "cyan": style.C_ACCENT}
_MARK = {"done": ("✓", "green"), "failed": ("✗", "red"), "partial": ("◐", "yellow"), "cancelled": ("⊘", "yellow")}
NAME_MAX = 30


def use_color(stream=None) -> bool:
    stream = stream or sys.stdout
    return bool(getattr(stream, "isatty", lambda: False)()) and not os.environ.get("NO_COLOR") and \
        os.environ.get("TERM", "") != "dumb"


@dataclass
class _Row:
    branch: str                 # the box-drawing prefix
    name: str
    kind: str = ""
    tokens: int | None = None
    age: float | None = None    # seconds
    status: str = ""
    summary: str = ""
    tone: str = ""              # a colour for the whole name ("yellow" for a stale note)


def tokens_text(n: int | None) -> str:
    if n is None:
        return ""
    if n < 1000:
        return f"{n} tok"
    return f"{n / 1000:.1f}k tok" if n < 100_000 else f"{n // 1000}k tok"


def age_text(secs: float | None) -> str:
    if secs is None:
        return ""
    for limit, unit, size in ((60, "s", 1), (3600, "m", 60), (86400, "h", 3600)):
        if secs < limit:
            return "now" if unit == "s" and secs < 10 else f"{int(secs // size)}{unit}"
    return f"{int(secs // 86400)}d"


def _clip(text: str, n: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= n else (text[: max(n - 1, 0)] + "…" if n > 0 else "")


class _Walk:
    def __init__(self, store: ObjectStore, notes: dict[str, str]) -> None:
        self.store, self.notes = store, notes
        self.rows: list[_Row] = []
        self.oids: dict[str, int] = {}          # every object referenced, with its tokens
        self.reports: list[ChildReport] = []
        self.now = time.time()
        self.rebased: set[str] = set()          # namespaces that ran once more (events.jsonl)

    def _info(self, ptr: str) -> tuple[str, int | None, float | None]:
        try:
            r = resolve(self.store, ptr)
        except PtrError:
            return "?", None, None
        info = self.store.info(r.oid)
        self.oids[r.oid] = info.tokens
        return r.oid, info.tokens, self.now - info.created if info.created else None

    def report(self, ns: str, branch: str, kids_prefix: str, seen: set[str]) -> None:
        rep = load_report(self.store, ns)
        name = ns.rsplit("/", 1)[-1]
        if rep is None or ns in seen:
            self.rows.append(_Row(branch, name, status="", summary="(no report)"))
            return
        seen.add(ns)
        self.reports.append(rep)
        _, tokens, age = self._info(f"ptr://ref/{ns}/report")
        self.rows.append(_Row(branch, name, "report", tokens, age, rep.status, first_line(rep.summary)))
        items: list[tuple[str, object]] = []
        note = self.notes.get(name, "")
        if note and note != "fresh":
            items.append(("note", note))
        if ns in self.rebased:
            items.append(("rebased", ""))
        for out in rep.outputs:
            child = _report_ns(out.ptr)
            items.append(("report", child) if child else ("out", out))
        if rep.trace:
            items.append(("trace", rep.trace))
        for i, (what, item) in enumerate(items):
            last = i == len(items) - 1
            here, below = kids_prefix + ("└── " if last else "├── "), kids_prefix + ("    " if last else "│   ")
            if what == "report":
                self.report(str(item), here, below, seen)
            elif what == "note":
                verdict, _, paths = str(item).partition(": ")
                if verdict == "stale_relevant":
                    self.rows.append(_Row(here, "⚠ stale", tone="yellow", summary=f"{paths} changed after it read them"))
                else:
                    self.rows.append(_Row(here, "≈ moved on", tone="dim", summary=f"{paths} changed meanwhile; not read"))
            elif what == "rebased":
                self.rows.append(_Row(here, "↻ rebased", tone="cyan", summary="ran again: a file it read changed"))
            elif what == "trace":
                _, tok, age = self._info(str(item))
                self.rows.append(_Row(here, "trace", "trace", tok, age, summary=f"{name} trajectory"))
            else:
                _, tok, age = self._info(item.ptr)  # type: ignore[attr-defined]
                self.rows.append(_Row(here, item.kind, item.kind, tok, age, summary=item.title))  # type: ignore[attr-defined]


def _report_ns(ptr: str) -> str:
    try:
        p = parse_pointer(ptr)
    except PtrError:
        return ""
    return p.target[: -len("/report")] if p.scheme == "ref" and p.target.endswith("/report") else ""


def _paint(on: bool, text: str, *tones: str) -> str:
    codes = "".join(_TONE[t] for t in tones if t)
    return f"{codes}{text}{style.RESET}" if on and codes and text else text


def _line(row: _Row, name_w: int, width: int, color: bool) -> str:
    name = _clip(row.name, name_w - len(row.branch))
    mark, tone = _MARK.get(row.status, ("", ""))
    status = f"{mark} {row.status}" if row.status else ""
    cols = [row.kind.ljust(7), tokens_text(row.tokens).rjust(9), age_text(row.age).rjust(4), status.ljust(12)]
    fixed = name_w + 2 + sum(len(c) + 2 for c in cols)
    summary = _clip(row.summary, width - fixed)
    name_tone = row.tone or ("bold" if row.kind == "report" else "")
    if not row.kind and row.tone:  # a note: its text runs on from the name, in the note's colour
        text = _clip(row.summary, width - name_w - 2)
        pad = " " * (name_w - len(row.branch) - len(name))
        return (_paint(color, row.branch, "faint") + _paint(color, name, row.tone) + pad + "  "
                + _paint(color, text, row.tone if row.tone != "dim" else "dim")).rstrip()
    return "".join([
        _paint(color, row.branch, "faint"), _paint(color, name, name_tone), " " * (name_w - len(row.branch) - len(name)),
        "  ", _paint(color, cols[0], "cyan"), "  ", _paint(color, cols[1], "dim"), "  ", _paint(color, cols[2], "dim"),
        "  ", _paint(color, cols[3], tone), "  ", _paint(color, summary, "dim" if row.kind != "report" else ""),
    ]).rstrip()


def _counts(store: ObjectStore, prefix: str) -> dict[str, int]:
    counts: dict[str, int] = {}
    try:
        lines = (store.root / "events.jsonl").read_text(encoding="utf-8").splitlines()
    except OSError:
        return counts
    for line in lines:
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        if not str(ev.get("ns", "")).startswith(prefix):
            continue
        key = f"{ev['type']}:{ev.get('verdict') or ev.get('outcome') or ''}"
        counts[key] = counts.get(key, 0) + 1
    return counts


def _rebased(store: ObjectStore, prefix: str) -> set[str]:
    try:
        lines = (store.root / "events.jsonl").read_text(encoding="utf-8").splitlines()
    except OSError:
        return set()
    return {ev["ns"] for ev in map(json.loads, (ln for ln in lines if '"rebase"' in ln))
            if ev.get("type") == "rebase" and str(ev.get("ns", "")).startswith(prefix)}


def _footer(walk: _Walk, store: ObjectStore, prefix: str, width: int, color: bool) -> list[str]:
    reps = walk.reports
    by = {k: sum(1 for r in reps if r.summary_by == k) for k in ("agent", "model", "fallback")}
    deref = sum(r.deref_tokens for r in reps if r.outputs and not any(_report_ns(o.ptr) for o in r.outputs))
    c = _counts(store, prefix)
    fresh, irrelevant, relevant = (c.get(f"stale:{v}", 0) for v in ("fresh", "stale_irrelevant", "stale_relevant"))
    rebases = sum(v for k, v in c.items() if k.startswith("rebase:"))
    parts = [f"{len(reps)} reports", f"{len(walk.oids)} objects", f"{tokens_text(sum(walk.oids.values()))} referenced",
             f"deref {deref:,} tok"]
    second = [f"summaries {by['agent']} agent · {by['model']} model · {by['fallback']} fallback",
              f"merge checks {fresh} fresh · {irrelevant} elsewhere · {relevant} stale", f"{rebases} rebase"
              + ("s" if rebases != 1 else "")]
    rule = _paint(color, "─" * min(width, 100), "rule")
    return [rule, _paint(color, "  " + " · ".join(parts), ""), _paint(color, "  " + " · ".join(second), "dim")]


def report_tree(workdir: Path, tree_id: str, *, notes: dict[str, str] | None = None, color: bool | None = None,
                width: int | None = None, status: str = "") -> list[str]:
    """The lines of a /tree run's report tree; a single line when it has none."""
    from rat.ptr.treelink import part

    color = use_color() if color is None else color
    width = width or max(72, min(shutil.get_terminal_size((110, 24)).columns, 160))
    prefix = f"tree/{part(tree_id)}/"
    with ObjectStore.for_workdir(workdir) as store:
        if load_report(store, prefix + "root") is None:
            return [f"no pointer report for tree {tree_id} (RAT_PTR=1 records one)"]
        walk = _Walk(store, notes or {})
        walk.rebased = _rebased(store, prefix)
        walk.report(prefix + "root", "", "", set())
        name_w = min(max(len(r.branch) + len(r.name) for r in walk.rows), NAME_MAX)
        head = f"◆ pointers · tree {tree_id}" + (f" · {status}" if status else "") + f" · ptr://ref/{prefix}root/report"
        lines = [_paint(color, _clip(head, width), "bold")]
        lines += [_line(r, name_w, width, color) for r in walk.rows]
        return lines + _footer(walk, store, prefix, width, color)
