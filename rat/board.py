"""The board: a project's open chats, where each one is in its turn, and which of them touch the same code. Read-only.

`GET /api/rat/board` serves `board()` as it is. The field names are the web app's `BoardSession` and `SessionCoupling`
(`src/engine/workspaceBoard.ts`): that file owns the shape, this one follows it.
"""
from __future__ import annotations

import json
import subprocess
import time
from collections.abc import Iterable
from functools import cache, lru_cache, partial
from pathlib import Path

from rat.ask import list_line, parse_ask
from rat.config import WakeupConfig
from rat.coupling import WINDOW_HOURS, couplings, epoch, imports_of, recent_edits
from rat.home_chat import PROJECTS
from rat.lanes import canonical
from rat.order import offers_order
from rat.store import ChatMeta, WakeupState, WorkspaceStore, last_answered, newest_key, read_scope, resolved_str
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


def _load_chat_turns(store, chat_dir: Path, raw_sdir: Path | None, chat_id: str, limit: int = 1):
    """A chat's newest turns, from its archived session folder when it has one."""
    if raw_sdir is not None:
        return load_turns_in_session_dir(raw_sdir, chat_id, limit=limit)
    return store.load_turns(chat_dir, chat_id=chat_id, limit=limit)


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
    return Path(_git_main_root(resolved_str(project)))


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
            rp = Path(resolved_str(p))
        except OSError:
            continue
        if rp not in seen:
            seen.add(rp)
            out.append(rp)
    return out


def project_bases(cfg: WakeupConfig, known: Iterable[Path], fallback: Path | None = None) -> list[Path]:
    """The folders whose repositories are the user's projects: those of RAT_PROJECTS_DIR, else the ones that hold a
    project RAT knows and are called Github, and the one RAT itself was put in, unless that is the home folder."""
    if roots := own_roots(cfg):
        return roots
    bases = [root.parent for p in known if p.is_dir() and (root := main_repo_root(p)).parent.name == "Github"]
    if fallback is not None and (home := main_repo_root(fallback).parent) not in (Path.home().resolve(), Path(home.anchor)):
        bases.append(home)
    return list(dict.fromkeys(bases))


def projects_folder(cfg: WakeupConfig, known: Iterable[Path], fallback: Path | None = None) -> Path | None:
    """The folder the chat called Projects works in; None when the projects do not lie together in one."""
    return next((b.resolve() for b in project_bases(cfg, known, fallback) if b.is_dir()), None)


def own_roots(cfg: WakeupConfig) -> list[Path]:
    """The project folders the user set; none when they are RAT's defaults, or not there."""
    if cfg.project_roots == WakeupConfig().project_roots:
        return []
    return [r.resolve() for r in cfg.project_roots if r.is_dir()]


def repos_in(base: Path) -> list[Path]:
    return [c for c in sorted(base.iterdir()) if c.is_dir() and not c.name.startswith(".") and (c / ".git").exists()] if base.is_dir() else []


def add_project(store: WorkspaceStore, folder: str) -> str:
    """Add the folder a person typed to the projects RAT knows; returns the name the web app calls it by."""
    text = folder.strip().strip("'\"")
    try:
        path = Path(text).expanduser()
    except RuntimeError:  # "~bob/code" for a user this machine does not have
        raise ValueError(f"There is no folder at {text}.") from None
    if not text or not path.is_absolute():
        raise ValueError("Give the whole path of the folder, such as ~/code/my-app.")
    if not path.is_dir():
        raise ValueError(f"There is no folder at {path}.")
    if path.resolve() in (Path.home().resolve(), Path(path.anchor)):
        raise ValueError("That is your whole home folder or disk. Pick the folder of one project.")
    store.record_project_visit(path, store.load_state())
    return main_repo_root(path).name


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


JOB_COPIES = ".rat_worktrees"


def job_copies(root: Path) -> list[Path]:
    """Copies of a repository in which chats opened from Projects work now (rat.across): <root>/.rat_worktrees/<request>/<name>."""
    return [p.resolve() for p in sorted((root / JOB_COPIES).glob(f"*/{root.name}")) if (p / ".git").is_file()]


def repo_member_dirs(project: Path, state: WakeupState) -> tuple[Path, list[Path]]:
    """Return `(main_root, member_dirs)` for `project`, merging any known worktrees of the same repo."""
    resolved = project.resolve()
    root = main_repo_root(resolved)
    members: list[Path] = []
    for candidate in (root, resolved, *job_copies(root), *known_projects(state)):
        if candidate not in members and main_repo_root(candidate) == root:
            members.append(candidate)
    return root, members


_RENAMED_REPOS = {
    "aio-messenger-cli": "discrete-messenger",
    "rat-harness": "recursive-agentic-tasking-harness",
    "recursive-agentic-tasking": "recursive-agentic-tasking-harness",
    "structured-multi-step-reasoning": "tool-lm",
    "multi-step-structured-reasoning": "tool-lm",
}


def resolve_moved_repo(p: Path) -> Path:
    """If `p` was renamed or moved into `_archive` under the same parent, return its current folder."""
    if p.is_dir():
        return p
    alias = _RENAMED_REPOS.get(p.name)
    if alias and (p.parent / alias).is_dir():
        return (p.parent / alias).resolve()
    archived_copy = p.parent / "_archive" / p.name
    if archived_copy.is_dir():
        return archived_copy.resolve()
    return p


def names_of_repo(main_root: Path) -> set[str]:
    """Every name this repository has had, lower case: a rename leaves a link behind, or stands in `_RENAMED_REPOS`."""
    names = {main_root.name.lower()}
    if main_root.parent.is_dir():
        names |= {p.name.lower() for p in main_root.parent.iterdir() if p.is_symlink() and p.resolve() == main_root}
    while older := {was.lower() for was, now in _RENAMED_REPOS.items() if now.lower() in names} - names:
        names |= older
    return names


def extra_session_dirs_for_repo(store: WorkspaceStore, main_root: Path, member_dirs: list[Path]) -> list[Path]:
    """Session slug folders in `store.cfg.sessions_dir` belonging to `main_root` (including pre-move/rename slugs)."""
    sroot = store.cfg.sessions_dir
    if not sroot.is_dir():
        return []
    wanted_names = names_of_repo(main_root)
    known_pdirs = {store._project_dir(m) for m in member_dirs}
    out: list[Path] = []
    for sdir in sorted(sroot.iterdir()):
        if not sdir.is_dir() or sdir in known_pdirs:
            continue
        prefix, sep, tail = sdir.name.rpartition("_")
        if sep and len(tail) == 8 and prefix.lower() in wanted_names:
            if any(f for f in sdir.glob("*.jsonl") if not f.name.endswith(".inbox.jsonl")):
                out.append(sdir)
    return out


def load_turns_in_session_dir(sdir: Path, cid: str, limit: int = 0):
    """Load `SessionTurn` records directly from `sdir/<cid>.jsonl` without hashing a live workspace path."""
    from rat.store import _parse_turns, jsonl_lines, tail_lines

    fp = sdir / f"{cid}.jsonl"
    if not fp.is_file():
        return []
    if limit > 0:
        want = limit
        while True:
            lines, whole = tail_lines(fp, want)
            turns = _parse_turns(lines)
            if len(turns) >= limit or whole:
                return turns[-limit:]
            want *= 2
    return _parse_turns(jsonl_lines(fp.read_text(encoding="utf-8", errors="ignore")))


def last_flow_in_session_dir(sdir: Path, cid: str) -> dict | None:
    """Return the latest `flows.log` entry for `cid` inside `sdir`, if any."""
    fp = sdir / "flows.log"
    if not fp.is_file():
        return None
    try:
        for raw in reversed(fp.read_text(encoding="utf-8", errors="replace").splitlines()):
            if not raw.strip():
                continue
            try:
                row = json.loads(raw)
            except ValueError:
                continue
            if isinstance(row, dict) and row.get("chat") in (cid,) or (isinstance(row, dict) and row.get("chat_id") == cid):
                return row
    except OSError:
        pass
    return None


def bad_end(c: ChatMeta, flow: dict) -> str:
    """"failed", "stopped" when its cap cut the last run off (nothing was wrong with it), or ""."""
    path = flow.get("path") or []
    if c.capped:
        return "stopped"
    if c.failed and path and path[-1].get("fact") == "capped":  # saved before turns kept `capped`
        return "" if c.last_line else "stopped"
    return "failed" if c.failed or (flow.get("end") == "failed" and not c.refused) else ""


def list_chats_in_session_dir(store: WorkspaceStore, sdir: Path) -> list[tuple[ChatMeta, bool]]:
    """Read `(ChatMeta, is_archived)` directly from a `sessions/<slug>` folder (even when original path moved)."""
    from datetime import datetime, timezone
    from rat.ask import reply_preview
    from rat.pastes import headline, is_paste_label
    from rat.store import _parse_turns

    if not sdir.is_dir():
        return []
    af = sdir / "_archived.json"
    arch_set: set[str] = set()
    if af.is_file():
        try:
            d = json.loads(af.read_text(encoding="utf-8"))
            if isinstance(d, list):
                arch_set = {str(x) for x in d}
        except (OSError, ValueError):
            pass
    titles: dict[str, str] = {}
    for tname in ("_chats.json", "_titles.json"):
        tf = sdir / tname
        if tf.is_file():
            try:
                d = json.loads(tf.read_text(encoding="utf-8"))
                if isinstance(d, dict):
                    titles.update({str(k): str(v) for k, v in d.items()})
            except (OSError, ValueError):
                pass
    out: list[tuple[ChatMeta, bool]] = []
    for fp in sdir.glob("*.jsonl"):
        if fp.name.endswith(".inbox.jsonl"):
            continue
        cid = fp.stem
        try:
            st = fp.stat()
        except OSError:
            continue
        last = load_turns_in_session_dir(sdir, cid, limit=1)
        title = titles.get(cid, "")
        title = "" if is_paste_label(title) else title
        if not title and last:
            first: list = []
            try:
                with fp.open("r", encoding="utf-8", errors="ignore") as fh:
                    for ln in fh:
                        parsed = _parse_turns([ln])
                        if parsed:
                            first = parsed
                            break
            except OSError:
                pass
            title = (headline(first[0].prompt) or cid)[:52] if first else cid
        title = title or cid
        updated = (
            last[-1].timestamp
            if last
            else datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(timespec="seconds")
        )
        try:
            with fp.open("rb") as fh:
                count = sum(1 for ln in fh if ln.strip())
        except OSError:
            count = len(last)
        refused = bool(last) and last[-1].refused
        if refused:
            last = last_answered(lambda n, d=sdir, c=cid: load_turns_in_session_dir(d, c, limit=n))
        line_txt, asks = reply_preview(last[-1].response) if last else ("", False)
        meta = ChatMeta(
            cid,
            title,
            updated,
            count,
            last[-1].agent if last else "",
            last[-1].model if last else "",
            line_txt,
            asks,
            bool(last) and last[-1].failed,
            refused,
            bool(last) and last[-1].capped,
        )
        out.append((meta, cid in arch_set))
    out.sort(key=lambda pair: pair[0].updated_at, reverse=True)
    return out


# Chats that belong to no project. The web app calls the project by this folder's name
INBOX_DIR = Path.home() / "github" / "_inbox"


@read_scope()
def find_project(
    state: WakeupState,
    wanted: str = "",
    fallback: Path | None = None,
    *,
    allow_archived_slugs: bool = False,
    store: WorkspaceStore | None = None,
) -> Path | None:
    """The project `wanted` names, by folder name or path, among those RAT knows; without a name, the last one used."""
    known = [resolve_moved_repo(Path(p)) if allow_archived_slugs else Path(p)
             for p in dict.fromkeys([state.last_project, *(state.recent_projects or [])]) if p]
    if fallback is not None:
        known.append(fallback.resolve())
    if allow_archived_slugs:
        for base in project_bases(store.cfg if store is not None else WakeupConfig(), known, fallback):
            archived = base / "_archive"
            folders = [c for c in sorted(archived.iterdir()) if c.is_dir() and not c.name.startswith(".")] if archived.is_dir() else []
            known.extend(c for c in [*repos_in(base), *folders] if c not in known)
    if wanted:
        raw_name = wanted.strip()
        if raw_name == INBOX_DIR.name:
            return INBOX_DIR.resolve()  # also before its first chat, when there is no folder yet
        if raw_name == PROJECTS:
            return projects_folder(store.cfg if store is not None else WakeupConfig(), known, fallback)
        canon_name = _RENAMED_REPOS.get(raw_name, raw_name) if allow_archived_slugs else raw_name
        names = {raw_name.lower(), canon_name.lower()}
        # Exact path match first
        for p in known:
            if str(p).lower() in names and p.is_dir():
                return p
        # Main repo root match preferred over nested worktree paths
        for p in known:
            root = main_repo_root(p)
            if (root.name.lower() in names or str(root).lower() in names) and root.is_dir():
                return root
        matched = [
            p for p in known
            if p.name.lower() in names or str(p).lower() in names or main_repo_root(p).name.lower() in names
        ]
        live = next((p for p in matched if p.is_dir()), None)
        if live is not None:
            return live
        if allow_archived_slugs and matched and store is not None:
            for p in matched:
                if store._project_dir(p).is_dir():
                    return p
        if allow_archived_slugs and store is not None and store.cfg.sessions_dir.is_dir():
            for sdir in sorted(store.cfg.sessions_dir.iterdir()):
                prefix, sep, tail = sdir.name.rpartition("_")
                if sep and len(tail) == 8 and (prefix.lower() in names or _RENAMED_REPOS.get(prefix, prefix).lower() in names):
                    return Path(f"/archived-session/{canon_name}")
        return None
    return next((main_repo_root(p) if main_repo_root(p).is_dir() else p for p in known if p.is_dir()), None)


# What a Desk route answers when its request names no project: `find_project` without a name means the last
# project used (or the server's own folder, the RAT checkout), which is never what a Desk request meant.
NO_PROJECT = "No project given: name the project (its folder name or path)."


def desk_folder(store: WorkspaceStore, state: WakeupState, project: str) -> Path:
    """The folder of the project a Desk or API request names. ValueError when it names none, or one RAT does not know:
    never the last project used or the server's own folder (the RAT checkout)."""
    if not project.strip():
        raise ValueError(NO_PROJECT)
    found = find_project(state, project.strip(), None, allow_archived_slugs=True, store=store)
    if found is None or not found.is_dir():
        raise ValueError(f"RAT does not know a folder for {project.strip()!r}.")
    return found


def desk_chat(store: WorkspaceStore, state: WakeupState, project: str, chat_id: str = "") -> tuple[Path | None, str]:
    """The folder and chat the Web Desk has open: `project` as the Desk names it and `chat_id`, or that folder's active
    chat when no chat is given. (None, "") without a project RAT knows: the server's own folder (`Path(".")`, the RAT
    checkout) is not the user's chat, and reading it showed the health and skills of an unrelated chat."""
    if not project:
        return None, ""
    found = find_project(state, project, None, allow_archived_slugs=True, store=store)
    if found is None or not found.is_dir():
        return None, ""
    cid = chat_id if chat_id and ":" not in chat_id and "/" not in chat_id else store.get_active_chat(found, state)
    return found, cid


@read_scope()
def board(
    store: WorkspaceStore,
    project: Path,
    state: WakeupState | None = None,
    now: float | None = None,
    *,
    include_archived: bool = False,
) -> dict:
    state = state or store.load_state()
    now = now or time.time()
    main_root, member_dirs = repo_member_dirs(project, state)
    member_strs = {str(p) for p in member_dirs}

    # Merge chats across the main repo and any linked git worktrees (plus archived & renamed slug dirs when requested).
    by_id: dict[str, tuple[ChatMeta, Path, bool, Path | None]] = {}
    for p in member_dirs:
        arch_ids = set(store._load_archived(p)) if include_archived else set()
        for c in store.list_chats(p, include_archived=include_archived):
            is_arch = c.chat_id in arch_ids
            prev = by_id.get(c.chat_id)
            if prev is None or epoch(c.updated_at) > epoch(prev[0].updated_at):
                by_id[c.chat_id] = (c, p, is_arch, None)
    if include_archived:
        for sdir in extra_session_dirs_for_repo(store, main_root, member_dirs):
            for c, is_arch in list_chats_in_session_dir(store, sdir):
                prev = by_id.get(c.chat_id)
                if prev is None or epoch(c.updated_at) > epoch(prev[0].updated_at):
                    by_id[c.chat_id] = (c, main_root, is_arch, sdir)
    cap = 80 if include_archived else MAX_SESSIONS
    ordered_chats = sorted(by_id.values(), key=lambda item: newest_key(item[0]), reverse=True)[:cap]
    shown = {item[0].chat_id for item in ordered_chats}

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

    imports = cache(partial(imports_of, main_root))  # chats of one repo touch the same files
    all_edits = []
    for p in member_dirs:
        all_edits.extend(recent_edits(store, p, now=now))
    edits = sorted((e for e in all_edits if e.chat_id in shown), key=lambda e: e.at, reverse=True)
    touched: dict[str, list[str]] = {}
    for e in edits:  # the newest first
        touched[e.chat_id] = list(dict.fromkeys([*touched.get(e.chat_id, []), *e.files]))

    sessions = []
    for c, chat_dir, is_arch, raw_sdir in ordered_chats:
        cid = c.chat_id
        flow = (last_flow_in_session_dir(raw_sdir, cid) if raw_sdir is not None else store.last_flow(chat_dir, cid)) or {}
        ask = None
        if cid in running:
            status, steps = "running", _live_steps(running[cid])
        else:
            steps = _steps([str(s.get("node") or "") for s in flow.get("path") or []])
            if c.asks and not is_arch:
                last = last_answered(partial(_load_chat_turns, store, chat_dir, raw_sdir, cid))
                ask = parse_ask(last[-1].response)[1] if last else None
            if cid in rank:
                status = "queued"
            elif c.asks and not is_arch:
                status = "needs_you"
            elif bad := bad_end(c, flow):
                status = bad
            else:
                status = "proven" if "proven" in ((flow.get("order") or {}).get("proof"), flow.get("end")) else "done"
        files = touched.get(cid, [])
        if not files and include_archived:
            # Recover touched files from saved turn diffs on archived chats
            seen_f: list[str] = []
            for t in _load_chat_turns(store, chat_dir, raw_sdir, cid, 6):
                for ln in (t.diff or "").splitlines():
                    if ln.startswith("+++ b/"):
                        fp_rel = ln[6:].strip()
                        if fp_rel and fp_rel not in seen_f:
                            seen_f.append(fp_rel)
            files = seen_f[:12]
        raw_title = (c.title or "").strip()
        if not raw_title or raw_title.lower().startswith(("[pasted", "<pasted")):
            first_ts = _load_chat_turns(store, chat_dir, raw_sdir, cid, 0) if raw_sdir is not None else ([store.first_turn(chat_dir, cid)] if store.first_turn(chat_dir, cid) else [])
            ft = first_ts[0] if first_ts else None
            def _clean_line(text: str) -> str:
                for ln in (text or "").splitlines():
                    s = ln.strip()
                    if s and not s.lower().startswith(("[pasted", "<pasted", "</pasted")):
                        return s
                return ""
            raw_title = (
                _clean_line(ask.question if ask is not None else "")
                or _clean_line(c.last_line)
                or _clean_line(ft.prompt if ft is not None else "")
                or cid[:8]
            )[:72].strip()
        row = {
            "id": cid,
            "title": raw_title or cid[:8],
            "agent": " · ".join(x for x in (canonical(c.last_agent) if c.last_agent else "", c.last_model) if x),
            "status": status,
            "loopPath": steps,
            "touchedFiles": files,
            "importedFiles": sorted({i for f in files for i in imports(f)} - set(files)) if main_root.is_dir() else [],
            "settled": list_line(c.last_line) if c.last_line else c.last_line,
            "updatedAtMinutesAgo": max(0, round((now - epoch(c.updated_at)) / 60)) if c.updated_at else 0,
        }
        if is_arch:
            row["archived"] = True
        if status == "running":
            row["activeNode"] = steps[-1]
        elif status == "queued":
            row["queueRank"] = rank[cid]
            if builder:
                row["queuedBehindId"] = builder
        elif status == "needs_you" and ask is not None:
            row["needsYouQuestion"] = ask.question
            row["needsYouOptions"] = list(ask.options)
            row["needsYouRecommended"] = ask.recommended
            row["offersGoOnOrder"] = offers_order(ask)
        sessions.append(row)
    return {
        "available": True,
        "project": main_root.name,
        "windowHours": WINDOW_HOURS,
        "sessions": sessions,
        "couplings": [{"fromId": x.by, "toId": x.to, "kind": x.kind, "sharedFiles": list(x.files)}
                      for x in couplings(main_root, edits, imports)],
    }
