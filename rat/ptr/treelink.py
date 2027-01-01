"""The pointer side of one /tree run (RAT_PTR=1): each step gets a brief (its task, its files and its dependencies'
reports pinned by hash, the root it starts from) and leaves a report (summary, patch, check log, final answer,
trace, read-set); before a step is merged, a staleness check says whether what it read changed meanwhile. rat.tree
only calls in here. Nothing here may fail a step: every entry point warns and carries on."""
from __future__ import annotations

import functools
import json
import re
import subprocess
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path
from typing import TYPE_CHECKING, TypeVar

from rat.log import warn
from rat.ptr import settings
from rat.ptr.contract import (
    ChildBrief,
    ChildReport,
    OutputRef,
    ReadEntry,
    current_root,
    first_line,
    load_report,
    make_brief,
    pin_one,
    render_brief,
    save_brief,
    save_report,
)
from rat.ptr.errors import PtrError
from rat.ptr.events import log_event
from rat.ptr.hashing import short_id
from rat.ptr.objects import ObjectStore
from rat.ptr.session import (
    ChildSession,
    close_session,
    deref_spent,
    draft_moves,
    load_draft,
    open_session,
    read_entries,
)
from rat.ptr.staleness import StaleReport, check_report
from rat.ptr.summaries import summarize

if TYPE_CHECKING:
    from rat.graph import Node
    from rat.leaf_space import LeafSpace

T = TypeVar("T")
_NS_BAD = re.compile(r"[^a-z0-9._-]+")


def _safe(default: object = None) -> Callable[[Callable[..., T]], Callable[..., T]]:
    def wrap(fn: Callable[..., T]) -> Callable[..., T]:
        @functools.wraps(fn)
        def run(self: TreeLink, *args, **kwargs):
            try:
                return fn(self, *args, **kwargs)
            except Exception as exc:  # noqa: BLE001 - pointers are an aid; a step never fails for them
                warn("tree %s: pointers: %s failed: %s", self.tree_id, fn.__name__, exc)
                return default
        return run
    return wrap


def part(name: str) -> str:
    """A tree or node id as a ref name part."""
    return _NS_BAD.sub("-", name.lower()).strip("-.") or "x"


class TreeLink:
    def __init__(self, tree_id: str, workdir: Path, events: Path) -> None:
        self.tree_id, self.workdir, self.events = tree_id, Path(workdir), events
        self.briefs: dict[str, ChildBrief] = {}
        self.sessions: dict[str, ChildSession] = {}
        self.drafts: dict[str, int] = {}              # draft writes before this attempt: an older one is not its own
        self.check_logs: dict[str, str] = {}          # a step's last check output, pinned, for its retry
        self.extra: dict[str, list[tuple[str, str]]] = {}  # rebase inputs
        self.root_check: str | None = None          # the project check's last output

    def ns(self, node_id: str) -> str:
        return f"tree/{part(self.tree_id)}/{part(node_id)}"

    @contextmanager
    def _store(self) -> Iterator[ObjectStore]:
        with ObjectStore.for_workdir(self.workdir) as store:  # a connection per use: steps run on several threads
            yield store

    # ── before the call ──────────────────────────────────────────────────────

    def _inputs(self, store: ObjectStore, leaf: Node, deps: list[str], root: str) -> list[tuple[str, str]]:
        raw = [(f"ptr://repo/{f}@wt", "a file of this step") for f in leaf.files]
        raw += [(f"ptr://ref/{self.ns(d)}/report", "done before you") for d in deps]
        if leaf.id in self.check_logs:
            raw.append((self.check_logs[leaf.id], "your last check output"))
        raw += self.extra.pop(leaf.id, [])
        kept = []
        for text, why in raw:  # a file the step will create, a folder, a dependency without a report: not an input
            try:
                pin_one(store, text, workdir=self.workdir, repo_root=root)
            except PtrError:
                continue
            kept.append((text, why))
        return kept

    @_safe("")
    def brief(self, leaf: Node, space: LeafSpace | None, deps: list[str], parent: str = "") -> str:
        """Make and save the step's brief; the text to append to its prompt."""
        ns = self.ns(leaf.id)
        root = f"git-tree:{space.base_tree}" if space is not None else current_root(self.workdir)
        with self._store() as store:
            note = "rebase: files you read changed" if any(w == "your previous attempt" for _, w in
                                                            self.extra.get(leaf.id, [])) else ""
            b = make_brief(store, ns=ns, path="tree", parent=self.ns(parent) if parent else f"tree/{part(self.tree_id)}",
                           task=leaf.goal, inputs=self._inputs(store, leaf, deps, root), workdir=self.workdir,
                           check=leaf.check, repo_root=root)
            b = replace(b, note=note)
            leaf.brief = save_brief(store, b, expected_old=store.ref_get(f"{ns}/brief"))
            self.drafts[leaf.id] = draft_moves(store, ns)
            log_event(store, "brief_saved", ns=ns, inputs=len(b.inputs), repo_root=root)
            self.briefs[leaf.id] = b
            return render_brief(store, b, workdir=self.workdir)

    @contextmanager
    def session(self, leaf: Node, space: LeafSpace | None) -> Iterator[None]:
        """The step's folder is bound to its namespace while its agent runs."""
        brief = self.briefs.get(leaf.id)
        s = None
        if brief is not None:
            try:
                with self._store() as store:
                    s = open_session(store, brief, space.path if space is not None else self.workdir)
            except (OSError, PtrError) as exc:
                warn("tree %s: pointers: no session for %s: %s", self.tree_id, leaf.id, exc)
        try:
            yield
        finally:
            if s is not None:
                self.sessions[leaf.id] = s
                try:
                    with self._store() as store:
                        close_session(store, s)
                except OSError as exc:
                    warn("tree %s: pointers: session of %s not closed: %s", self.tree_id, leaf.id, exc)

    # ── after the call ───────────────────────────────────────────────────────

    def _trace(self, leaf: Node, prompt: str, answer: str, check: str | None) -> str:
        rows = []
        try:
            for line in self.events.read_text(encoding="utf-8").splitlines():
                ev = json.loads(line)
                if ev.get("node") == leaf.id:
                    rows.append({"event": ev})
        except (OSError, ValueError):
            pass
        rows += [{"prompt": prompt}, {"answer": answer}] + ([{"check": check}] if check is not None else [])
        return "\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n"

    def _declared(self, store: ObjectStore, leaf: Node, space: LeafSpace | None, root: str) -> list[ReadEntry]:
        out = []
        for f in leaf.files:
            try:
                out.append(ReadEntry(pin_one(store, f"ptr://repo/{f}@wt", workdir=self.workdir, repo_root=root).oid,
                                     "declared", f))
            except PtrError:
                continue
        base = space.path if space is not None else self.workdir
        for f in leaf.changed_files:
            fp = base / f
            if fp.is_file():
                out.append(ReadEntry(store.put_blob(fp.read_bytes(), "code", created_by=self.ns(leaf.id)), "changed", f))
        return out

    @_safe()
    def collect(self, leaf: Node, space: LeafSpace | None, ok: bool, cancelled: bool, prompt: str,
                answer: str, change: str, check: str | None) -> ChildReport | None:
        """The step's report: the agent's draft if it wrote one this attempt, its patch, check log, answer, trace."""
        ns, brief = self.ns(leaf.id), self.briefs.get(leaf.id)
        s = self.sessions.pop(leaf.id, None)
        with self._store() as store:
            outs: list[OutputRef] = []
            if change:
                oid = store.put_blob(change, "patch", title=leaf.diff_stat or "patch", created_by=ns)
                outs.append(OutputRef(f"ptr://blob/{short_id(oid)}", "patch", leaf.diff_stat or "patch"))
            if check is not None:
                title = f"check: {first_line(check[::-1][:400][::-1].splitlines()[-1] if check.strip() else 'no output')}"
                oid = store.put_blob(check or "(no output)", "log", title=title[:80], created_by=ns)
                self.check_logs[leaf.id] = f"ptr://blob/{short_id(oid)}"
                outs.append(OutputRef(self.check_logs[leaf.id], "log", title[:80]))
            text_oid = ""
            if answer.strip():
                text_oid = store.put_blob(answer, "text", title=first_line(answer)[:80], created_by=ns)
                outs.append(OutputRef(f"ptr://blob/{short_id(text_oid)}", "text", first_line(answer)[:80]))
            draft = load_draft(store, ns) if draft_moves(store, ns) > self.drafts.get(leaf.id, 0) else None
            for o in (draft or {}).get("outputs", []):
                outs.append(OutputRef(**o))
            trace = store.put_blob(self._trace(leaf, prompt, answer, check), "trace", title=f"{leaf.id} trajectory",
                                   created_by=ns)
            root = brief.repo_root if brief else ""
            reads = (read_entries(s) if s else []) + self._declared(store, leaf, space, root)
            if draft and draft.get("summary"):
                summary, by = draft["summary"], "agent"
            else:
                sm = summarize(store, text_oid or trace, max_words=150)
                summary, by = sm.text or leaf.result or "(nothing to say)", sm.by
            status = "done" if ok else "cancelled" if cancelled else "failed"
            report = ChildReport(ns, status, summary, by, tuple(outs), f"ptr://blob/{short_id(trace)}", tuple(reads),
                                 root, current_root(space.path) if space is not None and ok else "",
                                 deref_spent(s) if s else 0, leaf.tokens, leaf.cost_usd)
            leaf.report = save_report(store, report)
            log_event(store, "report_saved", ns=ns, status=status, summary_by=by, outputs=len(outs),
                      read_deref=sum(1 for e in reads if e.source == "deref"),
                      read_declared=sum(1 for e in reads if e.source != "deref"), deref_tokens=report.deref_tokens)
            return report

    @_safe()
    def gate(self, leaf: Node, report: ChildReport | None) -> StaleReport | None:
        """Before a step is merged: did what it read or changed change in the folder since its space was made?"""
        if report is None or not report.base_root:
            return None
        with self._store() as store:
            sr = check_report(store, report, self.workdir, own_changes=leaf.changed_files,
                              new_root=current_root(self.workdir))
            leaf.stale = sr.line()
            log_event(store, "stale", ns=report.ns, moment="merge", verdict=sr.verdict,
                      relevant_count=len(sr.relevant))
            return sr

    @_safe(False)
    def prepare_rebase(self, leaf: Node, sr: StaleReport) -> bool:
        """The next brief of this step carries a diff of what changed and its previous report."""
        paths = [p for p in sr.relevant if not p.startswith("ref:")]
        old, new = sr.old_root.removeprefix("git-tree:"), sr.new_root.removeprefix("git-tree:")
        diff = subprocess.run(["git", "diff", "--no-ext-diff", "--no-color", "--no-renames", "--relative", old, new,
                               "--", *paths], cwd=self.workdir, capture_output=True, check=False).stdout
        with self._store() as store:
            oid = store.put_blob(diff or b"(no text diff)", "patch", title=f"changed after you read it: {', '.join(paths[:3])}"[:80],
                                 created_by="harness")
        self.extra[leaf.id] = [(f"ptr://blob/{short_id(oid)}", "changed after you read it")]
        if leaf.report:
            self.extra[leaf.id].append((leaf.report, "your previous attempt"))
        return True

    @_safe()
    def rebased(self, leaf: Node, outcome: str) -> None:
        with self._store() as store:
            log_event(store, "rebase", ns=self.ns(leaf.id), outcome=outcome)

    # ── groups and the root ──────────────────────────────────────────────────

    def _join(self, store: ObjectStore, ns: str, kids: list[Node], status: str, extra: list[OutputRef]) -> str:
        reports = [(k, load_report(store, self.ns(k.id))) for k in kids]
        reports = [(k, r) for k, r in reports if r is not None and k.report]
        outs = [OutputRef(k.report, "json", first_line(r.summary)[:80]) for k, r in reports] + extra
        entries = [(part(k.id), "blob", store.ref_get(f"{self.ns(k.id)}/report") or "") for k, _ in reports]
        trace = store.put_tree([e for e in entries if e[2]], title=f"{ns} reports", created_by="harness")
        text = "\n\n".join(f"{k.id}: {r.summary}" for k, r in reports) or "no step reported"
        sm = summarize(store, store.put_blob(text, "text", title=f"{ns} children", created_by="harness"))
        reads = tuple({e.oid: e for _, r in reports for e in r.read_set}.values())
        report = ChildReport(ns, status, sm.text, sm.by, tuple(outs), f"ptr://tree/{short_id(trace)}", reads,
                             reports[0][1].base_root if reports else "", "",
                             sum(r.deref_tokens for _, r in reports), sum(k.tokens for k in kids),
                             sum(k.cost_usd for k in kids))
        ptr = save_report(store, report)
        log_event(store, "report_saved", ns=ns, status=status, summary_by=sm.by, outputs=len(outs),
                  read_deref=sum(1 for e in reads if e.source == "deref"),
                  read_declared=sum(1 for e in reads if e.source != "deref"), deref_tokens=report.deref_tokens,
                  joined=True)  # its numbers are its children's: not counted twice
        return ptr

    @_safe()
    def group(self, g: Node, kids: list[Node]) -> None:
        with self._store() as store:
            g.report = self._join(store, self.ns(g.id), kids, "done" if g.status == "done" else "failed", [])

    @_safe()
    def root(self, root: Node, top: list[Node], status: str) -> None:
        """The tree's one report, ref tree/<id>/root/report: its top-level steps' reports and the project check."""
        with self._store() as store:
            extra = []
            if self.root_check is not None:
                oid = store.put_blob(self.root_check or "(no output)", "log", title="project check", created_by="harness")
                extra.append(OutputRef(f"ptr://blob/{short_id(oid)}", "log", "project check"))
            mapped = {"done": "done", "unverified": "done", "cancelled": "cancelled", "paused": "partial"}
            root.report = self._join(store, self.ns("root"), top, mapped.get(status, "failed"), extra)


def link_for(tree_id: str, workdir: Path, events: Path) -> TreeLink | None:
    """A link when RAT_PTR=1; None otherwise (and the tree runs exactly as before)."""
    return TreeLink(tree_id, workdir, events) if settings.enabled() else None
