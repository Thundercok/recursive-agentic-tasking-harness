"""Zero-token per-repository Project Map grouping git history & cross-tool chats by real subsystems.

Combines:
  - Repository top-level subsystems (`ecp/`, `android/`, `src/`, `server/`, `rat/`, `tests/`, `docs/`, etc.)
  - Recent git commits touching each subsystem (`git log --name-only`)
  - Chats across RAT sessions (`rat_state`), Claude Code (`~/.claude/projects`), and Antigravity transcripts
  - Optional cached AI subsystem briefs stored in `<state_dir>/project_maps/<slug>.json` (only written when requested)

Strictly read-only on repositories and external transcripts; zero LLM tokens for `build_project_map()`.
"""
from __future__ import annotations

import json
import os
import subprocess
import time
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Iterable

from rat.archive import _extract_light_title, _safe_redact, default_roots
from rat.board import (
    _RENAMED_REPOS,
    extra_session_dirs_for_repo,
    list_chats_in_session_dir,
    repo_member_dirs,
)
from rat.config import WakeupConfig, load_config
from rat.jsonio import atomic_write_json, read_json_dict
from rat.store import WakeupState, WorkspaceStore, project_slug

_IGNORE_DIRS = frozenset({
    ".git", ".venv", "venv", "node_modules", "__pycache__", ".pytest_cache",
    ".mypy_cache", ".ruff_cache", ".claude", ".gemini", ".superpowers",
    "dist", "dist-web", "build", "target", ".next", "archive", "weights",
    ".github",
})

_SUBSYSTEM_LABELS: dict[str, tuple[str, str]] = {
    "src": ("UI / Frontend", "Web UI, components, and client state"),
    "web": ("UI / Frontend", "Web interface"),
    "android": ("Android App", "Mobile app, Kotlin/Compose UI, and on-device ports"),
    "ios": ("iOS App", "Mobile app"),
    "ecp": ("Core Engine", "Core perception, local AI, and math primitives"),
    "rat": ("Core Harness", "Agent routing, turn flow, store, and CLI"),
    "server": ("Server / API", "HTTP API, SSE streams, and backend studio"),
    "scripts": ("Scripts / Bench", "Benchmarks, tooling, and automation scripts"),
    "tools": ("Tools", "Build scripts, launchers, and maintenance helpers"),
    "demo": ("Demo", "Interactive demos and prototypes"),
    "tests": ("Tests", "Unit and integration verification suites"),
    "docs": ("Docs", "Specs, architecture notes, and playbooks"),
}


@dataclass(frozen=True)
class SubsystemCommit:
    hash: str
    when: str
    subject: str


@dataclass(frozen=True)
class SubsystemChatRef:
    source: str  # "rat" | "claude" | "antigravity"
    id: str
    title: str
    updated_at: float
    archive_key: str = ""
    status: str = ""
    archived: bool = False


@dataclass
class SubsystemEntry:
    id: str
    label: str
    description: str
    file_count: int
    sample_files: list[str] = field(default_factory=list)
    commits: list[SubsystemCommit] = field(default_factory=list)
    chats: list[SubsystemChatRef] = field(default_factory=list)
    brief: str | None = None
    brief_updated_at: str | None = None


def _git_head(repo: Path) -> str:
    if not (repo / ".git").exists():
        return ""
    try:
        out = subprocess.run(
            ["git", "-C", str(repo), "rev-parse", "--short", "HEAD"],
            capture_output=True, text=True, timeout=3, check=False,
        )
        return out.stdout.strip() if out.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        return ""


def _git_dirty_count(repo: Path) -> int:
    if not (repo / ".git").exists():
        return 0
    try:
        out = subprocess.run(
            ["git", "-C", str(repo), "status", "--porcelain"],
            capture_output=True, text=True, timeout=4, check=False,
        )
        if out.returncode != 0:
            return 0
        return sum(1 for ln in out.stdout.splitlines() if ln.strip())
    except (OSError, subprocess.SubprocessError):
        return 0


def _git_recent_commits(repo: Path, limit: int = 24) -> list[tuple[SubsystemCommit, list[str]]]:
    if not (repo / ".git").exists():
        return []
    try:
        out = subprocess.run(
            [
                "git", "-C", str(repo), "log", f"-n{limit}",
                "--name-only", "--pretty=format:__C__|%h|%cr|%s",
            ],
            capture_output=True, text=True, timeout=5, check=False,
        )
        if out.returncode != 0:
            return []
    except (OSError, subprocess.SubprocessError):
        return []
    parsed: list[tuple[SubsystemCommit, list[str]]] = []
    cur: SubsystemCommit | None = None
    files: list[str] = []
    for raw in out.stdout.splitlines():
        if raw.startswith("__C__|"):
            if cur is not None:
                parsed.append((cur, files))
            parts = raw.split("|", 3)
            cur = SubsystemCommit(
                hash=parts[1] if len(parts) > 1 else "",
                when=parts[2] if len(parts) > 2 else "",
                subject=(parts[3] if len(parts) > 3 else "")[:140],
            )
            files = []
        elif raw.strip() and cur is not None:
            files.append(raw.strip())
    if cur is not None:
        parsed.append((cur, files))
    return parsed


def _count_files(directory: Path, cap: int = 250) -> tuple[int, list[str]]:
    count = 0
    samples: list[str] = []
    for root, dirs, files in os.walk(directory):
        dirs[:] = [d for d in sorted(dirs) if d not in _IGNORE_DIRS and not d.startswith(".")]
        for fname in sorted(files):
            if fname.startswith(".") or fname.endswith((".pyc", ".pyo", ".DS_Store")):
                continue
            count += 1
            if len(samples) < 5:
                try:
                    samples.append(Path(root, fname).relative_to(directory.parent).as_posix())
                except ValueError:
                    samples.append(fname)
            if count >= cap:
                return count, samples
    return count, samples


def _match_subsystem(text: str, subsystem_ids: Iterable[str]) -> list[str]:
    low = text.lower()
    hits: list[str] = []
    for sid in subsystem_ids:
        sl = sid.lower()
        if f"{sl}/" in low or f"/{sl}" in low:
            hits.append(sid)
            continue
        label_words = _SUBSYSTEM_LABELS.get(sl, (sl, ""))[0].lower().split()
        if any(len(w) >= 3 and w not in ("app", "api") and w in low for w in label_words):
            hits.append(sid)
        elif sl in ("ui", "src") and ("ui" in low.split() or "frontend" in low):
            hits.append(sid)
        elif sl == "android" and ("kotlin" in low or "compose" in low or "android" in low):
            hits.append(sid)
        elif sl == "tests" and ("test" in low or "pytest" in low or "unittest" in low):
            hits.append(sid)
    return hits


def _project_brief_file(state_dir: Path, repo: Path) -> Path:
    return Path(state_dir) / "project_maps" / f"{project_slug(repo)}.json"


def load_cached_briefs(state_dir: Path, repo: Path) -> dict:
    fp = _project_brief_file(state_dir, repo)
    if not fp.is_file():
        return {"head": "", "briefs": {}, "groups": [], "groupsUpdatedAt": ""}
    data = read_json_dict(fp)
    briefs = data.get("briefs")
    groups = data.get("groups")
    return {
        "head": str(data.get("head") or ""),
        "briefs": briefs if isinstance(briefs, dict) else {},
        "groups": groups if isinstance(groups, list) else [],
        "groupsUpdatedAt": str(data.get("groupsUpdatedAt") or ""),
    }


def save_cached_brief(state_dir: Path, repo: Path, subsystem_id: str, brief: str, head: str) -> dict:
    fp = _project_brief_file(state_dir, repo)
    fp.parent.mkdir(parents=True, exist_ok=True)
    cur = load_cached_briefs(state_dir, repo)
    briefs = dict(cur.get("briefs") or {})
    now_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    briefs[subsystem_id] = {"text": brief.strip()[:1200], "updatedAt": now_iso, "head": head}
    payload = {
        "head": head,
        "briefs": briefs,
        "groups": cur.get("groups") or [],
        "groupsUpdatedAt": cur.get("groupsUpdatedAt") or "",
    }
    atomic_write_json(fp, payload)
    return briefs[subsystem_id]


def save_cached_groups(state_dir: Path, repo: Path, groups: list[dict], head: str) -> dict:
    fp = _project_brief_file(state_dir, repo)
    fp.parent.mkdir(parents=True, exist_ok=True)
    cur = load_cached_briefs(state_dir, repo)
    now_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    payload = {
        "head": head,
        "briefs": cur.get("briefs") or {},
        "groups": groups[:8],
        "groupsUpdatedAt": now_iso,
    }
    atomic_write_json(fp, payload)
    return {"groups": payload["groups"], "groupsUpdatedAt": now_iso}


def _extract_touched_dirs_from_chat(sdir: Path, cid: str, limit: int = 8) -> list[str]:
    """Read `+++ b/<path>` headers from recent turns of `cid` in `sdir` (0 tokens, fast)."""
    from rat.store import _parse_turns, tail_lines

    fp = sdir / f"{cid}.jsonl"
    if not fp.is_file():
        return []
    try:
        lines, _ = tail_lines(fp, limit)
    except OSError:
        return []
    dirs: list[str] = []
    seen: set[str] = set()
    for t in _parse_turns(lines):
        for ln in (t.diff or "").splitlines():
            if ln.startswith("+++ b/"):
                rel = ln[6:].strip()
                parts = Path(rel).parts
                if parts and parts[0] not in seen:
                    seen.add(parts[0])
                    dirs.append(parts[0])
    return dirs


def _collect_rat_chats(
    store: WorkspaceStore,
    state: WakeupState,
    main_root: Path,
    members: list[Path],
) -> list[tuple[SubsystemChatRef, str, list[str]]]:
    out: list[tuple[SubsystemChatRef, str, list[str]]] = []
    seen: set[str] = set()
    sdirs: list[tuple[Path, Path | None]] = []
    for m in members:
        pdir = store._project_dir(m)
        if pdir.is_dir():
            sdirs.append((pdir, m))
    for ex in extra_session_dirs_for_repo(store, main_root, members):
        sdirs.append((ex, None))

    for sdir, _mdir in sdirs:
        for meta, is_arch in list_chats_in_session_dir(store, sdir):
            if meta.chat_id in seen:
                continue
            seen.add(meta.chat_id)
            rel_key = f"rat_state:sessions/{sdir.name}/{meta.chat_id}.jsonl"
            ts = 0.0
            if meta.updated_at:
                try:
                    from rat.coupling import epoch
                    ts = epoch(meta.updated_at)
                except Exception:
                    ts = 0.0
            title = (meta.title or meta.last_line or meta.chat_id).strip()
            if title.lower().startswith(("[pasted", "<pasted")):
                title = (meta.last_line or meta.chat_id).strip()
            match_blob = f"{title} {meta.last_line or ''}"
            touched_dirs = _extract_touched_dirs_from_chat(sdir, meta.chat_id)
            status = "needs_you" if (meta.asks and not is_arch) else ("failed" if meta.failed else "done")
            out.append((
                SubsystemChatRef(
                    source="rat",
                    id=meta.chat_id,
                    title=_safe_redact(title[:80]),
                    updated_at=ts,
                    archive_key=rel_key,
                    status=status,
                    archived=is_arch,
                ),
                match_blob,
                touched_dirs,
            ))
    return out


def _collect_claude_chats(claude_root: Path, repo_name: str, limit: int = 20) -> list[tuple[SubsystemChatRef, str, list[str]]]:
    if not claude_root.is_dir():
        return []
    wanted_names = {repo_name.lower()}
    for old_name, new_name in _RENAMED_REPOS.items():
        if new_name.lower() == repo_name.lower():
            wanted_names.add(old_name.lower())

    files: list[tuple[float, Path]] = []
    for proj_dir in claude_root.iterdir():
        if not proj_dir.is_dir():
            continue
        pname = proj_dir.name.lower()
        if not any(f"-{w}" in pname or pname.endswith(w) for w in wanted_names):
            continue
        for fp in proj_dir.glob("*.jsonl"):
            if fp.is_file():
                try:
                    files.append((fp.stat().st_mtime, fp))
                except OSError:
                    continue
    files.sort(key=lambda t: t[0], reverse=True)
    out: list[tuple[SubsystemChatRef, str, list[str]]] = []
    for mtime, fp in files[:limit]:
        rel = fp.relative_to(claude_root).as_posix()
        title = _extract_light_title("claude", rel, fp)
        out.append((
            SubsystemChatRef(
                source="claude",
                id=fp.stem,
                title=title[:80],
                updated_at=mtime,
                archive_key=f"claude:{rel}",
            ),
            f"{rel} {title}",
            [],
        ))
    return out


def build_project_map(
    repo: Path,
    *,
    cfg: WakeupConfig | None = None,
    store: WorkspaceStore | None = None,
    state: WakeupState | None = None,
    claude_root: Path | None = None,
) -> dict:
    """Build a 0-token subsystem map of `repo` combining git commits and RAT/Claude chats."""
    resolved = repo.resolve()
    eff_cfg = cfg or load_config()
    eff_store = store or WorkspaceStore(eff_cfg)
    eff_state = state or eff_store.load_state()
    main_root, members = repo_member_dirs(resolved, eff_state)
    root = main_root if main_root.is_dir() else resolved

    if not root.is_dir():
        return {"available": False, "reason": f"Repository not found: {repo}", "subsystems": []}

    subsystems_by_id: dict[str, SubsystemEntry] = {}
    for child in sorted(root.iterdir()):
        if not child.is_dir() or child.name in _IGNORE_DIRS or child.name.startswith("."):
            continue
        fcount, samples = _count_files(child)
        if fcount == 0:
            continue
        label, desc = _SUBSYSTEM_LABELS.get(
            child.name.lower(),
            (child.name.replace("-", " ").replace("_", " ").title(), f"Files under {child.name}/"),
        )
        subsystems_by_id[child.name] = SubsystemEntry(
            id=child.name,
            label=label,
            description=desc,
            file_count=fcount,
            sample_files=samples,
        )

    # Sort known core/ui/server/tests/docs first, then by file count
    priority = {"rat": 0, "ecp": 0, "src": 1, "android": 1, "web": 1, "server": 2, "scripts": 3, "tools": 3, "demo": 4, "tests": 5, "docs": 6}
    ordered_ids = sorted(
        subsystems_by_id.keys(),
        key=lambda sid: (priority.get(sid.lower(), 10), -subsystems_by_id[sid].file_count, sid.lower()),
    )

    # Attach recent git commits to every subsystem they touched
    raw_commits = _git_recent_commits(root, limit=30)
    for commit, changed_files in raw_commits:
        touched_subs = {Path(f).parts[0] for f in changed_files if Path(f).parts and Path(f).parts[0] in subsystems_by_id}
        for sid in touched_subs:
            sub = subsystems_by_id[sid]
            if len(sub.commits) < 4:
                sub.commits.append(commit)

    # Collect RAT + Claude Code chats and assign them via real diff touched dirs first, then title/text keywords
    eff_claude = claude_root if claude_root is not None else default_roots(root).claude
    all_chats: list[tuple[SubsystemChatRef, str, list[str]]] = [
        *_collect_rat_chats(eff_store, eff_state, root, members),
        *_collect_claude_chats(eff_claude, root.name, limit=25),
    ]
    all_chats.sort(key=lambda pair: pair[0].updated_at, reverse=True)

    unmatched: list[SubsystemChatRef] = []
    seen_in_sub: dict[str, set[str]] = defaultdict(set)
    for chat_ref, blob, touched_dirs in all_chats:
        matched_subs = [d for d in touched_dirs if d in subsystems_by_id]
        if not matched_subs:
            matched_subs = _match_subsystem(blob, ordered_ids)
        if not matched_subs:
            if len(unmatched) < 16:
                unmatched.append(chat_ref)
            continue
        for sid in matched_subs[:2]:
            if chat_ref.archive_key not in seen_in_sub[sid] and len(subsystems_by_id[sid].chats) < 12:
                seen_in_sub[sid].add(chat_ref.archive_key)
                subsystems_by_id[sid].chats.append(chat_ref)

    head = _git_head(root)
    cache_doc = load_cached_briefs(eff_cfg.state_dir, root)
    cached = cache_doc.get("briefs", {})
    sub_list: list[dict] = []
    for sid in ordered_ids:
        sub = subsystems_by_id[sid]
        binfo = cached.get(sid)
        if isinstance(binfo, dict) and isinstance(binfo.get("text"), str):
            sub.brief = binfo["text"]
            sub.brief_updated_at = str(binfo.get("updatedAt") or "")
        sub_list.append({
            "id": sub.id,
            "label": sub.label,
            "description": sub.description,
            "fileCount": sub.file_count,
            "sampleFiles": sub.sample_files,
            "commits": [asdict(c) for c in sub.commits],
            "chats": [asdict(c) for c in sub.chats],
            "brief": sub.brief,
            "briefUpdatedAt": sub.brief_updated_at,
        })

    return {
        "available": True,
        "project": root.name,
        "path": str(root),
        "head": head,
        "dirtyFiles": _git_dirty_count(root),
        "checkCmd": eff_store.get_check_cmd(root),
        "totalChats": len(all_chats),
        "recentCommits": [asdict(c) for c, _ in raw_commits[:6]],
        "subsystems": sub_list,
        "unassignedChats": [asdict(c) for c in unmatched],
        "smartGroups": cache_doc.get("groups") or [],
        "smartGroupsUpdatedAt": cache_doc.get("groupsUpdatedAt") or None,
    }
