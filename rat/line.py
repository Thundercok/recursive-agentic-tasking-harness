"""The line: five process steps (Do -> Rules -> Check -> Prove -> You) across every repo RAT knows. Read-only.

`GET /api/rat/line` serves `line()` as it is. The field names match `src/engine/line.ts` (`LineData`, `LineProject`,
`LineCounts`, `LineJob`). Git worktrees are grouped under their main repository root, and archived chats active in
the last 24 hours stay visible so quick archiving does not leave the line empty.
"""
from __future__ import annotations

import json
import re
import time
from collections.abc import Callable, Iterable
from dataclasses import replace
from functools import cache, partial
from pathlib import Path

from rat import app_chats, claude_log
from rat.app_chats import APPS
from rat.ask import list_line, parse_ask
from rat.board import (
    INBOX_DIR,
    _RENAMED_REPOS,
    _live_nodes,
    _load_chat_turns,
    bad_end,
    board,
    extra_session_dirs_for_repo,
    find_project,
    job_copies,
    group_projects_by_repo,
    known_projects,
    last_flow_in_session_dir,
    list_chats_in_session_dir,
    main_repo_root,
    own_roots,
    project_bases,
    projects_folder,
    repos_in,
    resolve_moved_repo,
)
from rat.chat_index import Card, cards
from rat.children import SETTLED, by_agent, name_of
from rat.coupling import WINDOW_HOURS, epoch
from rat.home_chat import PROJECTS, PROJECTS_TITLE, home_id, is_home
from rat.lanes import canonical
from rat.log import warn
from rat.store import ChatMeta, WakeupState, WorkspaceStore, last_answered, newest_key, read_scope
from rat.subchat import load_links
from rat.turn_spec import live_turns

ARCHIVED_WINDOW_SECONDS = WINDOW_HOURS * 3600
MAX_JOBS_PER_REPO = 40

# Working steps collapse into Do; add_test belongs to Prove; ask and finished turns belong to You.
_WORK_NODES = frozenset({"do", "continue", "stronger", "fix", "go_on"})
_LINE_STEP = {
    "do": "do",
    "continue": "do",
    "stronger": "do",
    "fix": "do",
    "go_on": "do",
    "rules": "rules",
    "check": "check",
    "prove": "prove",
    "add_test": "prove",
    "ask": "you",
}


def empty_counts() -> dict[str, int]:
    return {
        "turns": 0,
        "limit": 0,
        "stopped": 0,
        "toRules": 0,
        "toCheck": 0,
        "red": 0,
        "toProve": 0,
        "noProof": 0,
        "proven": 0,
    }


def count_flows(store: WorkspaceStore, project_dirs: Iterable[Path], extra_session_dirs: Iterable[Path] = ()) -> dict[str, int]:
    """Count turns and step transitions across `flows.log` for every directory belonging to one repo."""
    counts = empty_counts()
    seen_files: set[Path] = set()
    flow_files = [*(store.flow_file(p) for p in project_dirs), *((s / "flows.log") for s in extra_session_dirs)]
    for fp in flow_files:
        if fp in seen_files or not fp.is_file():
            continue
        seen_files.add(fp)
        try:
            raw_lines = fp.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for raw in raw_lines:
            if not raw.strip():
                continue
            try:
                row = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(row, dict):
                continue
            path = row.get("path")
            if not isinstance(path, list) or not path:
                continue
            nodes = [str(s.get("node") or "") for s in path if isinstance(s, dict) and s.get("node")]
            if not nodes:
                continue
            counts["turns"] += 1
            for prev, nxt in zip(nodes, nodes[1:]):
                if nxt == "continue":
                    counts["limit"] += 1
                if prev in _WORK_NODES and nxt == "rules":
                    counts["toRules"] += 1
                if prev == "rules" and nxt == "check":
                    counts["toCheck"] += 1
                if prev in ("rules", "check") and nxt == "fix":
                    counts["red"] += 1
                if prev == "check" and nxt == "prove":
                    counts["toProve"] += 1
            end = str(row.get("end") or "")
            if end == "stopped" and nodes[-1] in _WORK_NODES:
                counts["stopped"] += 1
            elif end == "passed":
                counts["noProof"] += 1
            elif end == "proven":
                counts["proven"] += 1
    return counts


def _format_wait(minutes: int) -> str:
    if minutes < 60:
        return f"waiting {minutes}m"
    hours = minutes // 60
    rem = minutes % 60
    return f"waiting {hours}h" if rem == 0 else f"waiting {hours}h {rem}m"


def _format_elapsed(minutes: int) -> str:
    if minutes < 1:
        return "<1m"
    if minutes < 60:
        return f"{minutes}m"
    return f"{minutes // 60}h"


def _step_for_live_nodes(nodes: list[str]) -> str:
    for node in reversed(nodes):
        mapped = _LINE_STEP.get(node)
        if mapped:
            return mapped
    return "do"


def _clean_title(c: ChatMeta) -> str:
    """The chat's title, or its last real line when the title is only a paste marker."""
    title = (c.title or "").strip()
    if title and not title.lower().startswith(("[pasted", "<pasted")):
        return title
    last = next(
        (ln.strip() for ln in (c.last_line or "").splitlines()
         if ln.strip() and not ln.strip().lower().startswith(("[pasted", "<pasted"))),
        "",
    )
    return (last or c.chat_id[:8])[:72] or c.chat_id[:8]


def _finished_note(c: ChatMeta, flow: dict, minutes: int) -> str:
    end = str(flow.get("end") or "")
    if bad := bad_end(c, flow):
        return bad
    if "proven" in ((flow.get("order") or {}).get("proof"), end):
        return "proven"
    if end == "passed":
        return "green, no proof"
    if end == "stopped":
        return "stopped"
    return _format_elapsed(minutes)


def _add_family(job: dict, links: dict[str, dict], above_links: Callable[[Path], dict[str, dict]]) -> None:
    """Which chat opened this one, and what a chat that is not working now waits for (rat.children)."""
    link = links.get(job["id"]) or {}
    if link.get("above"):  # opened from Projects, where it is written how it stands
        link = above_links(Path(link["above"])).get(job["id"]) or {}
    elif link.get("parent"):
        job["openedBy"] = str(link["parent"])
    if job["state"] != "finished":
        return
    kids = [k for k in links.values() if by_agent(k) and k["parent"] == job["id"] and not k.get("told")]
    ended = sum(k["status"] in SETTLED for k in kids)
    if ended < len(kids):
        job.update(state="queued", step="do", note=f"{ended} of {len(kids)} smaller chats done")
    elif by_agent(link) and link["status"] == "running":  # by a web turn, which `live_turns` does not list
        job.update(state="running", step="do", note="now")
    elif by_agent(link) and link["status"] == "waiting":
        job.update(state="queued", step="do", note="waits its turn", summary=name_of(link["task"]))
    elif by_agent(link) and link["status"] in ("skipped", "cancelled"):
        job["note"] = link["status"]


def _merge_chats(
    store: WorkspaceStore, main_root: Path, member_dirs: list[Path], extra_sdirs: list[Path], cutoff: float,
) -> dict[str, tuple[ChatMeta, Path, bool, Path | None]]:
    """Active and archived chats of the main repo, its worktrees and moved session folders; the newest copy wins."""
    by_id: dict[str, tuple[ChatMeta, Path, bool, Path | None]] = {}

    def keep(c: ChatMeta, chat_dir: Path, archived: bool, sdir: Path | None) -> None:
        prev, new = by_id.get(c.chat_id), (c, chat_dir, archived, sdir)
        if prev is not None and newest_key(c) <= newest_key(prev[0]):
            prev, new = new, prev
        by_id[c.chat_id] = new
        if prev is not None and c.chat_id == "default":  # every folder had one: another chat, not an older copy
            home = prev[3] or store._project_dir(prev[1])
            uid = f"default@{home.name}"
            by_id[uid] = (replace(prev[0], chat_id=uid), prev[1], True, home)

    for p in member_dirs:
        for c in store.list_chats(p, include_archived=False):
            keep(c, p, False, None)
        for c in store.list_archived_chats(p):
            if epoch(c.updated_at) >= cutoff:
                keep(c, p, True, None)
    for sdir in extra_sdirs:
        for c, is_arch in list_chats_in_session_dir(store, sdir):
            keep(c, main_root, is_arch, sdir)
    return by_id


def _transcript_key(store: WorkspaceStore, chat_dir: Path, raw_sdir: Path | None, cid: str) -> str:
    """The archive key of the chat's log ("rat_state:sessions/<folder>_<hash>/<chat>.jsonl"), by which the Desk's
    Delete moves it to the trash; "" when it has none yet."""
    own = "default" if cid.startswith("default@") else cid  # an older folder's own "default" chat
    try:
        sdir = raw_sdir if raw_sdir is not None else store._project_dir(chat_dir)
        fp = sdir / f"{re.sub(r'[^A-Za-z0-9._-]+', '_', own) or 'default'}.jsonl"
        if not fp.is_file():
            return ""
        return f"rat_state:{fp.relative_to(store.cfg.state_dir).as_posix()}"
    except (OSError, ValueError):
        return ""


def _app_transcript_keys(c: Card) -> list[str]:
    """The archive keys of an app chat's transcripts ("claude:<folder>/<session>.jsonl",
    "antigravity:<conversation>/.system_generated/logs/transcript.jsonl"), the newest first: what Delete moves to the
    Trash."""
    root = claude_log.claude_home() / "projects" if c.source == "claude" else app_chats.antigravity_home() / "brain"
    keys = []
    for t in c.transcripts:
        try:
            keys.append(f"{c.source}:{Path(t).relative_to(root).as_posix()}")
        except ValueError:
            continue
    return list(dict.fromkeys(keys))


def _app_jobs(cards: list[Card], project: str, now: float) -> list[dict]:
    """The chats of the other apps. They can be read here, not answered, like RAT's archived chats; one may be at work."""
    out = []
    for c in cards:
        minutes = max(0, round((now - c.updated) / 60))
        job = {
            "id": c.id, "title": c.title, "project": project, "agent": APPS[c.source],
            "step": "do" if c.working else "you", "state": "running" if c.working else "finished",
            "note": _format_elapsed(minutes), "summary": list_line(c.last or c.title), "minutes": minutes, "archived": True,
            "source": c.source, "files": list(c.recent or c.files if c.working else c.files[:12]),
        }
        if keys := _app_transcript_keys(c):
            job["transcriptKey"] = keys[0]
            if keys[1:]:
                job["transcriptAlsoKeys"] = keys[1:]
        out.append(job)
    return out


def _project_line(
    store: WorkspaceStore,
    state: WakeupState,
    main_root: Path,
    member_dirs: list[Path],
    all_running: list,
    now: float,
    *,
    include_all_archived: bool = False,
    name: str = "",
) -> dict:
    name = name or main_root.name
    member_strs = {str(p) for p in member_dirs}
    cutoff = 0.0 if include_all_archived else (now - ARCHIVED_WINDOW_SECONDS)

    extra_sdirs = extra_session_dirs_for_repo(store, main_root, member_dirs) if include_all_archived else []
    by_id = _merge_chats(store, main_root, member_dirs, extra_sdirs, cutoff)

    max_jobs = len(by_id) if include_all_archived else MAX_JOBS_PER_REPO  # a graph of everything leaves nothing out
    newest = sorted(by_id.values(), key=lambda item: newest_key(item[0]), reverse=True)
    home = next((item for item in newest if is_home(item[0].chat_id)), None)  # by any name: the repo may have been renamed
    ordered = [item for item in newest if item is not home][:max_jobs]

    running = {
        s.chat_id: s
        for s in all_running
        if main_repo_root(Path(s.project_dir)) == main_root
    }
    builder_id = next(
        (cid for cid, s in running.items() if s.config.get("mode") == "build" and not s.use_worktree),
        next(iter(running), ""),
    )
    builder_title = ""
    if builder_id:
        if builder_id in by_id:
            builder_title = by_id[builder_id][0].title or builder_id[:8]
        else:
            builder_title = (running[builder_id].prompt.strip().splitlines() or [builder_id[:8]])[0][:60]

    queued_ids = dict.fromkeys(
        str(q.get("chat_id") or "")
        for q in state.queued_messages or []
        if str(q.get("project") or "") in member_strs
        or (q.get("project") and main_repo_root(Path(str(q.get("project")))) == main_root)
    )
    queued_set = {cid for cid in queued_ids if cid and cid not in running}

    # Active turns must stay visible even when the repository has many newer chats.
    included = {item[0].chat_id for item in ordered}
    ordered.extend(item for item in newest if item is not home
                   and item[0].chat_id in (running.keys() | queued_set)
                   and item[0].chat_id not in included)
    jobs: list[dict] = []
    links_of = cache(partial(load_links, store))
    for c, chat_dir, is_arch, raw_sdir in [*ordered, *([home] if home else [])]:
        cid = c.chat_id
        is_arch = is_arch and (home is None or c is not home[0])
        flow = (last_flow_in_session_dir(raw_sdir, cid) if raw_sdir is not None else store.last_flow(chat_dir, cid)) or {}
        title = _clean_title(c)
        agent = " · ".join(x for x in (canonical(c.last_agent) if c.last_agent else "", c.last_model) if x) or "rat"
        minutes = max(0, round((now - epoch(c.updated_at)) / 60)) if c.updated_at else 0
        question = ""
        if cid in running:
            spec = running[cid]
            if spec.config.get("agent"):
                agent = " · ".join(str(x) for x in (spec.config.get("agent"), spec.config.get("model")) if x)
            step, kind, note = _step_for_live_nodes(_live_nodes(running[cid])), "running", _format_elapsed(minutes)
        elif cid in queued_set:
            step, kind, note = "do", "queued", f"waits for {builder_title}" if builder_title else "queued"
        elif c.asks and not is_arch:
            step, kind, note = "you", "needs_you", _format_wait(minutes)
            last = last_answered(partial(_load_chat_turns, store, chat_dir, raw_sdir, cid))
            ask = parse_ask(last[-1].response)[1] if last else None
            question = ask.question if ask is not None else ""
        else:
            step, kind, note = "you", "finished", _finished_note(c, flow, minutes)
        job: dict = {
            "id": cid,
            "title": title,
            "project": name,
            "agent": agent,
            "step": step,
            "state": kind,
            "note": note,
            "summary": list_line((c.last_line or "").strip() or title),
            "minutes": minutes,
        }
        if question:
            job["question"] = question
        if key := _transcript_key(store, chat_dir, raw_sdir, cid):
            job["transcriptKey"] = key
        if raw_sdir is None:
            _add_family(job, links_of(chat_dir), links_of)
            from rat.agents import activity_for, get as agent_of

            ident = agent_of(store, chat_dir, cid)
            prompt = running[cid].prompt if cid in running else ""
            task = str((links_of(chat_dir).get(cid) or {}).get("task") or "")
            activity = activity_for(store, chat_dir, cid, state=job["state"], question=question,
                                    summary=str(job.get("summary") or ""), prompt=prompt, task=task)
            job["agentId"] = ident["id"]
            job["agentName"] = ident["name"]
            job["agentRole"] = ident["role"]
            job["agentActivity"] = activity
        if is_arch:
            job["archived"] = True
        jobs.append(job)

    title = PROJECTS_TITLE if name == PROJECTS else name
    own = {**jobs.pop(), "title": title} if home else {
        "id": home_id(name), "title": title, "project": name, "agent": "rat", "step": "you", "state": "finished",
        "note": "", "summary": "", "minutes": 0, "empty": True}
    if name != INBOX_DIR.name:
        from rat.agents import activity_for, get as agent_of

        ident = agent_of(store, main_root, own["id"])
        display = PROJECTS_TITLE if name == PROJECTS else ident["name"]
        activity = activity_for(store, main_root, own["id"], state=str(own.get("state") or ""),
                                question=str(own.get("question") or ""), summary=str(own.get("summary") or ""))
        own.update(agentId=ident["id"], agentName=display, agentRole=ident["role"], agentActivity=activity)
    out = {"project": name, "counts": count_flows(store, member_dirs, extra_sdirs), "jobs": jobs}
    return out if name == INBOX_DIR.name else {**out, "home": own}  # the Inbox is no project: its chats stand alone


def last_touched(repo: Path) -> int:
    """When somebody last committed or switched branch in a repository; 0 when that cannot be read. Not the index: looking
    at a repository rewrites it."""
    times = []
    for name in ("HEAD", "logs/HEAD"):
        try:
            times.append((repo / ".git" / name).stat().st_mtime)
        except OSError:
            continue
    return int(max(times, default=0))


@read_scope()
def line(
    store: WorkspaceStore,
    state: WakeupState | None = None,
    now: float | None = None,
    fallback: Path | None = None,
    *,
    include_all_archived: bool = False,
) -> dict:
    """Build the full `LineData` payload across all repos RAT knows, grouped by main repo root."""
    state = state or store.load_state()
    now = now or time.time()
    all_running = list(live_turns(store.cfg.state_dir / "turns"))
    extra_dirs = [Path(s.project_dir) for s in all_running if s.project_dir]
    extra_dirs.extend(
        Path(str(q.get("project")))
        for q in (state.queued_messages or [])
        if q.get("project")
    )
    roots = own_roots(store.cfg)
    if fallback is not None and roots and main_repo_root(fallback).parent not in roots:
        fallback = None  # RAT's own folder is not a project of somebody who keeps theirs elsewhere
    raw_paths = known_projects(state, fallback=fallback, extra=extra_dirs)
    if include_all_archived:
        resolved_paths: list[Path] = []
        seen_resolved: set[Path] = set()
        for p in raw_paths:
            rp = resolve_moved_repo(p)
            if rp not in seen_resolved:
                seen_resolved.add(rp)
                resolved_paths.append(rp)
        bases = project_bases(store.cfg, resolved_paths, fallback)
        for base in bases:
            for child in repos_in(base):
                rc = child.resolve()
                if rc not in seen_resolved:
                    seen_resolved.add(rc)
                    resolved_paths.append(rc)
        above = projects_folder(store.cfg, resolved_paths, fallback)
        groups = group_projects_by_repo(p for p in resolved_paths if p != above)
        known_repo_names = {root.name.lower() for root in groups}
        if above is not None:  # a turn there leaves its folder among the sessions, as a project does
            known_repo_names.add(above.name.lower())
        # Also include any session slug folder in sessions_dir that fell off recent_projects or whose repo moved/archived.
        if store.cfg.sessions_dir.is_dir():
            for sdir in sorted(store.cfg.sessions_dir.iterdir()):
                if not sdir.is_dir():
                    continue
                prefix, sep, tail = sdir.name.rpartition("_")
                if not (sep and len(tail) == 8):
                    continue
                if not any(f for f in sdir.glob("*.jsonl") if not f.name.endswith(".inbox.jsonl")):
                    continue
                canon = _RENAMED_REPOS.get(prefix, prefix)
                if canon.lower() in known_repo_names:
                    continue
                # Skip worktree slug names if they already belong to a known repo's member_dirs
                if any(store._project_dir(m) == sdir for members in groups.values() for m in members):
                    continue
                found_disk: Path | None = None
                for base in bases:
                    for cand in (base / canon, base / "_archive" / canon):
                        if cand.is_dir():
                            found_disk = cand.resolve()
                            break
                    if found_disk is not None:
                        break
                vroot = found_disk if found_disk is not None else Path(f"/archived-session/{canon}")
                groups.setdefault(vroot, [vroot])
                known_repo_names.add(canon.lower())
    else:
        above = None
        groups = group_projects_by_repo(raw_paths)
    fallback_root = main_repo_root(fallback) if fallback is not None else None

    by_repo: dict[str, list[Card]] = {}
    if include_all_archived:
        for card in cards(store.cfg.state_dir):
            opened_above = above is not None and bool(card.folder) and Path(card.folder).resolve() == above
            by_repo.setdefault(PROJECTS.lower() if opened_above else card.repo.lower(), []).append(card)
    over_all = by_repo.pop(PROJECTS.lower(), [])

    # Picked by the user, or worked in through RAT; the others were only found on the disk
    own = {main_repo_root(p) for p in known_projects(state, extra=extra_dirs)}

    def has_sessions(root: Path, members: list[Path]) -> bool:
        return any(any(store._project_dir(p).glob("*.jsonl")) for p in {root, *members})

    projects: list[dict] = []
    seen_names: set[str] = set()
    for main_root, member_dirs in groups.items():
        if main_root.name.lower() in seen_names:
            continue
        member_dirs += [p for p in job_copies(main_root) if p not in member_dirs]
        has_dir = main_root.is_dir() or any(p.is_dir() for p in member_dirs)
        has_saved_sessions = include_all_archived and (
            any(store._project_dir(p).is_dir() for p in member_dirs)
            or bool(extra_session_dirs_for_repo(store, main_root, member_dirs))
        )
        if not has_dir and not has_saved_sessions:
            continue
        proj = _project_line(
            store, state, main_root, member_dirs, all_running, now,
            include_all_archived=include_all_archived,
        )
        proj["jobs"] += _app_jobs(by_repo.get(main_root.name.lower(), []), main_root.name, now)
        proj["chosen"] = bool(own & {main_root, *member_dirs}) or proj["counts"]["turns"] > 0 or has_sessions(main_root, member_dirs)
        proj["path"], proj["touched"] = str(main_root), last_touched(main_root)
        if proj["counts"]["turns"] > 0 or proj["jobs"] or not proj.get("home", {}).get("empty", True) or main_root == fallback_root or (
            include_all_archived and has_dir and (main_root / ".git").exists()
        ):
            projects.append(proj)
            seen_names.add(main_root.name.lower())

    for name, left in by_repo.items():  # repositories that RAT never worked in, or that are gone
        if name not in seen_names:
            projects.append({"project": left[0].repo, "chosen": False, "counts": empty_counts(), "jobs": _app_jobs(left, left[0].repo, now)})

    if above is not None:
        proj = _project_line(store, state, above, [above], all_running, now, include_all_archived=True, name=PROJECTS)
        proj["jobs"] += _app_jobs(over_all, PROJECTS, now)
        # Somebody who has picked no project yet is asked for one first
        chosen = bool(proj["jobs"]) or not proj["home"].get("empty") or any(p["chosen"] for p in projects)
        projects.append({**proj, "chosen": chosen, "path": str(above), "touched": 0})

    return {
        "available": True,
        "projects": projects,
    }


@read_scope()
def line_with_boards(store: WorkspaceStore, state: WakeupState, fallback: Path, *, archived: bool, boards: int) -> dict:
    """`line()` plus the boards of its first repos, for the web app's first screen. Asked one by one, eleven programs
    started one after the other for it; here they share one start and what the store has already read."""
    out = line(store, state, fallback=fallback, include_all_archived=archived)
    out["boards"] = []
    over_all = [p for p in out["projects"] if p["project"] == PROJECTS and not p["home"].get("empty")]
    for project in [*[p for p in out["projects"] if p["project"] != PROJECTS][:boards], *(over_all if boards else [])]:
        try:
            found = find_project(state, project["project"], fallback, allow_archived_slugs=archived, store=store if archived else None)
            if found is not None:
                b = board(store, found, state, include_archived=archived)
                # A chat on the line already carries its reply line as the job's summary: the Desk reads that one.
                on_line = {j["id"] for j in [*project["jobs"], *([project["home"]] if "home" in project else [])]}
                b["sessions"] = [{k: v for k, v in s.items() if k != "settled"} if s.get("id") in on_line else s
                                 for s in b.get("sessions", [])]
                out["boards"].append({**b, "project": project["project"]})
        except Exception as exc:  # one broken repo must not hide the others
            warn("line: no board for %s: %s", project["project"], exc)
    return out
