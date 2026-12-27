"""The board: a project's open chats, where each one is in its turn, and which of them touch the same code. Read-only.

`GET /api/rat/board` serves `board()` as it is. The field names are the web app's `BoardSession` and `SessionCoupling`
(`src/engine/workspaceBoard.ts`): that file owns the shape, this one follows it.
"""
from __future__ import annotations

import json
import subprocess
import time
from collections.abc import Iterable
from functools import lru_cache
from pathlib import Path

from rat.ask import parse_ask
from rat.coupling import WINDOW_HOURS, couplings, epoch, imports_of, recent_edits
from rat.lanes import canonical
from rat.order import offers_order
from rat.store import ChatMeta, WakeupState, WorkspaceStore
from rat.turn_spec import TurnSpec, live_turns

MAX_SESSIONS = 40
# The board shows seven steps. A capped run that goes on, or a stronger model taking over, is still the agent at work;
# a test written because the proof asked for one belongs to the proof.
_STEPS = {n: n for n in ("do", "rules", "check", "fix", "prove", "ask", "go_on")} | {
    "continue": "do", "stronger": "do", "add_test": "prove"}


def _steps(nodes: list[str]) -> list[str]:
    out: list[str] = []
    for n in nodes:
        step = _STEPS.get(n)
        if step and (not out or out[-1] != step):
            out.append(step)
    return out


def _live_nodes(spec: TurnSpec) -> list[str]:
    """Raw graph node names emitted so far for a running turn."""
    nodes = ["do"]
    try:
        with open(spec.events_path, encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                if '"node": "' in line:  # most lines are the agent's text
                    try:
                        nodes.append(str(json.loads(line).get("node") or ""))
                    except (ValueError, AttributeError):
                        continue  # still being written
    except OSError:
        pass
    return nodes


def _live_steps(spec: TurnSpec) -> list[str]:
    """The steps a running turn went through so far, the current one last."""
    return _steps(_live_nodes(spec))


@lru_cache(maxsize=256)
def _git_main_root(resolved_str: str) -> str:
    resolved = Path(resolved_str)
    if not resolved.is_dir():
        return resolved_str
    # Fast path: main repo has a `.git` directory directly inside it (worktrees have a `.git` file).
    if (resolved / ".git").is_dir():
        return resolved_str
    try:
        out = subprocess.run(
            ["git", "-C", resolved_str, "rev-parse", "--git-common-dir"],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
        if out.returncode == 0:
            raw = out.stdout.strip()
            if raw:
                common = Path(raw) if Path(raw).is_absolute() else (resolved / raw)
                common = common.resolve()
                if common.name == ".git" and common.parent.is_dir():
                    return str(common.parent.resolve())
    except (OSError, subprocess.SubprocessError):
        pass
    return resolved_str


def main_repo_root(project: Path) -> Path:
    """Resolve a git worktree (or subfolder) to its main repo root; fall back to `project.resolve()`."""
    return Path(_git_main_root(str(project.resolve())))


def known_projects(state: WakeupState, fallback: Path | None = None,
                   extra: Iterable[Path] = ()) -> list[Path]:
    """All known project folders from RAT state, plus optional fallback and extras, deduplicated."""
    raw = [Path(p) for p in dict.fromkeys([state.last_project, *(state.recent_projects or [])]) if p]
    raw.extend(extra)
    if fallback is not None:
        raw.append(fallback)
    out: list[Path] = []
    seen: set[Path] = set()
    for p in raw:
        try:
            rp = p.resolve()
        except OSError:
            continue
        if rp not in seen:
            seen.add(rp)
            out.append(rp)
    return out


def group_projects_by_repo(paths: Iterable[Path]) -> dict[Path, list[Path]]:
    """Group project folders (including git worktrees) under their main repository root."""
    groups: dict[Path, list[Path]] = {}
    for p in paths:
        try:
            rp = p.resolve()
        except OSError:
            continue
        root = main_repo_root(rp)
        members = groups.setdefault(root, [])
        if root not in members and root.is_dir():
            members.append(root)
        if rp not in members:
            members.append(rp)
    return groups


def repo_member_dirs(project: Path, state: WakeupState) -> tuple[Path, list[Path]]:
    """Return `(main_root, member_dirs)` for `project`, merging any known worktrees of the same repo."""
    resolved = project.resolve()
    root = main_repo_root(resolved)
    members: list[Path] = []
    for candidate in (root, resolved, *known_projects(state)):
        if candidate not in members and main_repo_root(candidate) == root:
            members.append(candidate)
    return root, members


def find_project(state: WakeupState, wanted: str = "", fallback: Path | None = None) -> Path | None:
    """The project `wanted` names, by folder name or path, among those RAT knows; without a name, the last one used."""
    known = [Path(p) for p in dict.fromkeys([state.last_project, *(state.recent_projects or [])]) if p]
    if fallback is not None:
        known.append(fallback.resolve())
    if wanted:
        name = wanted.strip().lower()
        known = [p for p in known if name in (p.name.lower(), str(p).lower(), main_repo_root(p).name.lower(), str(main_repo_root(p)).lower())]
    return next((p for p in known if p.is_dir()), None)


def board(store: WorkspaceStore, project: Path, state: WakeupState | None = None, now: float | None = None) -> dict:
    state = state or store.load_state()
    now = now or time.time()
    main_root, member_dirs = repo_member_dirs(project, state)
    member_strs = {str(p) for p in member_dirs}

    # Merge chats across the main repo and any linked git worktrees (newest update wins per chat_id).
    by_id: dict[str, tuple[ChatMeta, Path]] = {}
    for p in member_dirs:
        for c in store.list_chats(p):
            prev = by_id.get(c.chat_id)
            if prev is None or epoch(c.updated_at) > epoch(prev[0].updated_at):
                by_id[c.chat_id] = (c, p)
    ordered_chats = sorted(by_id.values(), key=lambda pair: epoch(pair[0].updated_at), reverse=True)[:MAX_SESSIONS]
    shown = {c.chat_id for c, _ in ordered_chats}

    running = {
        s.chat_id: s
        for s in live_turns(
            store.cfg.state_dir / "turns",
            lambda s: main_repo_root(Path(s.project_dir)) == main_root,
        )
    }
    builder = next((cid for cid, s in running.items() if s.config.get("mode") == "build" and not s.use_worktree), "")
    queued = dict.fromkeys(
        str(q.get("chat_id") or "")
        for q in state.queued_messages or []
        if str(q.get("project") or "") in member_strs
        or (q.get("project") and main_repo_root(Path(str(q.get("project")))) == main_root)
    )
    rank = {cid: n for n, cid in enumerate((c for c in queued if c not in running), 1)}

    all_edits = []
    for p in member_dirs:
        all_edits.extend(recent_edits(store, p, now=now))
    edits = sorted((e for e in all_edits if e.chat_id in shown), key=lambda e: e.at, reverse=True)
    touched: dict[str, list[str]] = {}
    for e in edits:  # the newest first
        touched[e.chat_id] = list(dict.fromkeys([*touched.get(e.chat_id, []), *e.files]))

    sessions = []
    for c, chat_dir in ordered_chats:
        cid = c.chat_id
        flow = store.last_flow(chat_dir, cid) or {}
        ask = None
        if cid in running:
            status, steps = "running", _live_steps(running[cid])
        else:
            steps = _steps([str(s.get("node") or "") for s in flow.get("path") or []])
            if c.asks:
                last = store.load_turns(chat_dir, chat_id=cid, limit=1)
                ask = parse_ask(last[-1].response)[1] if last else None
            if cid in rank:
                status = "queued"
            elif c.asks:
                status = "needs_you"
            elif c.failed or flow.get("end") == "failed":
                status = "failed"
            else:
                status = "proven" if "proven" in ((flow.get("order") or {}).get("proof"), flow.get("end")) else "done"
        files = touched.get(cid, [])
        row = {
            "id": cid,
            "title": c.title or cid[:8],
            "agent": " · ".join(x for x in (canonical(c.last_agent) if c.last_agent else "", c.last_model) if x),
            "status": status,
            "loopPath": steps,
            "touchedFiles": files,
            "importedFiles": sorted({i for f in files for i in imports_of(main_root, f)} - set(files)),
            "settled": c.last_line,
            "updatedAtMinutesAgo": max(0, round((now - epoch(c.updated_at)) / 60)) if c.updated_at else 0,
        }
        if status == "running":
            row["activeNode"] = steps[-1]
        elif status == "queued":
            row["queueRank"] = rank[cid]
            if builder:
                row["queuedBehindId"] = builder
        elif status == "needs_you" and ask is not None:
            row["needsYouQuestion"] = ask.question
            row["offersGoOnOrder"] = offers_order(ask)
        sessions.append(row)
    return {
        "available": True,
        "project": main_root.name,
        "windowHours": WINDOW_HOURS,
        "sessions": sessions,
        "couplings": [{"fromId": x.by, "toId": x.to, "kind": x.kind, "sharedFiles": list(x.files)}
                      for x in couplings(main_root, edits)],
    }
