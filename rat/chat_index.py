"""Every chat the user had in Claude Code and Antigravity, each under the repository it belongs to, for the graphs.

A graph that shows only RAT's own chats is a part of the work. The apps' transcripts are large, so what a graph needs of
each is kept in the state folder and read again only when the transcript changed. Read-only on the apps' files."""
from __future__ import annotations

import time
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from rat import app_chats, claude_log
from rat.archive import _safe_redact
from rat.board import _RENAMED_REPOS, main_repo_root, resolve_moved_repo
from rat.jsonio import atomic_write_json, read_json_dict

FILE = "app_chats.json"  # {transcript: {"stamp": [mtime, size, listed title], "chat": _record() or None}}
READ_SECONDS = 4.0  # the first time there are gigabytes to read: what is left comes with the next call
OTHER = "Other chats"  # a chat in no repository
MAX_FILES = 40
_WORKTREES = (".claude", ".rat_worktrees", ".agent_p_worktrees")


@dataclass(frozen=True)
class Card:
    source: str  # a key of app_chats.APPS
    id: str  # "claude:<session>" or "antigravity:<conversation>"
    title: str
    updated: float
    turns: int
    last: str  # the end of the last answer, one line
    repo: str  # its folder's name
    files: tuple[str, ...]  # named from the repo's top


@lru_cache(maxsize=1024)
def _repo_of(path: str) -> str:
    """The repository that holds this file or folder, as it is called now; "" when there is none. A worktree counts as
    its repository, and a repository that is gone keeps its name."""
    p = Path(path)
    for n, part in enumerate(p.parts):
        if part in _WORKTREES and n > 1:
            p = Path(*p.parts[:n])
            break
    for folder in (p, *p.parents):
        if (folder / ".git").exists():
            return main_repo_root(folder).name
        if folder.name in _RENAMED_REPOS or (folder.parent / "_archive" / folder.name).is_dir():
            return main_repo_root(resolve_moved_repo(folder)).name if resolve_moved_repo(folder).is_dir() else _RENAMED_REPOS.get(folder.name, folder.name)
    github = next((n for n, part in enumerate(p.parts) if part.lower() == "github"), 0)
    inside = p.parts[github + 1:] if github else ()
    return inside[0] if inside and not (len(inside) == 1 and p.is_file()) else ""  # a note beside the repositories is in none


def _inside(path: str, repo: str) -> str:
    """The file's name from the top of `repo`; "" when it lies elsewhere."""
    if _repo_of(path) != repo:
        return ""
    parts = Path(path).parts
    for n, part in enumerate(parts):
        if part in _WORKTREES and n + 3 < len(parts):
            return "/".join(parts[n + (3 if part == ".claude" else 2):])
    for n in range(len(parts) - 1, 0, -1):
        folder = Path(*parts[:n])
        if (folder / ".git").exists() or folder.parent.name.lower() == "github":
            return "/".join(parts[n:])
    return ""


def _record(chat: app_chats.AppChat, full_id: str) -> dict:
    """What is kept of a transcript. Not its repository: that can be renamed without the transcript changing."""
    last = next((" ".join(t.answer.replace("**", "").split()) for t in reversed(chat.turns) if t.answer.strip()), "")
    return {"source": chat.source, "id": f"{chat.source}:{full_id}", "title": _safe_redact(chat.title), "updated": chat.updated,
            "turns": len(chat.turns), "last": _safe_redact(last[:200]), "folder": chat.folder,
            "wrote": [f for f in chat.files if "/.gemini/antigravity/" not in f][:MAX_FILES]}


def _card(kept: dict) -> Card:
    folder, wrote = kept["folder"], kept["wrote"]
    repo = _repo_of(folder) if folder else ""
    homes = Counter(r for f in wrote if (r := _repo_of(f)))
    if repo not in homes:  # opened above the repositories, or in one to work on another: it belongs where it changed most
        repo = homes.most_common(1)[0][0] if homes else repo or OTHER
    return Card(kept["source"], kept["id"], kept["title"], kept["updated"], kept["turns"], kept["last"], repo,
                tuple(dict.fromkeys(name for f in wrote if (name := _inside(f, repo)))))


def _transcripts() -> Iterable[tuple[str, Path, str, list[str]]]:
    projects = claude_log.claude_home() / "projects"
    for fp in projects.glob("*/*.jsonl") if projects.is_dir() else ():
        yield "claude", fp, "", []
    listed = app_chats.antigravity_titles()
    for fp in (app_chats.antigravity_home() / "brain").glob("*/.system_generated/logs/transcript.jsonl"):
        title, folders = listed.get(fp.parents[2].name, ("", []))
        yield "antigravity", fp, title, folders


def cards(state_dir: Path, seconds: float = READ_SECONDS) -> list[Card]:
    """Every chat, newest first. Reads new transcripts for at most `seconds`; the rest are there on a later call."""
    kept, out, new = read_json_dict(state_dir / FILE), [], {}
    until, changed = time.monotonic() + seconds, False
    for source, fp, title, folders in _transcripts():
        try:
            st = fp.stat()
        except OSError:
            continue
        key, stamp = str(fp), [st.st_mtime, st.st_size, title]
        entry = kept.get(key)
        if not isinstance(entry, dict) or entry.get("stamp") != stamp:
            if time.monotonic() > until:
                if isinstance(entry, dict):
                    new[key] = entry  # an older reading is better than none
            else:
                changed = True
                new[key] = {"stamp": stamp, "chat": _read(source, fp, title, folders)}
        else:
            new[key] = entry
        try:
            chat = new[key]["chat"] if key in new else None
            if chat:
                out.append(_card(chat))
        except (KeyError, TypeError):
            new.pop(key, None)  # kept by another version: read again next time
            changed = True
    if changed or len(new) != len(kept):
        try:
            state_dir.mkdir(parents=True, exist_ok=True)
            atomic_write_json(state_dir / FILE, new)
        except OSError:
            pass  # read again next time
    newest: dict[str, Card] = {}  # a chat that moved to a worktree has a transcript in both folders
    for card in sorted(out, key=lambda c: c.updated, reverse=True):
        newest.setdefault(card.id, card)
    return list(newest.values())


def _read(source: str, fp: Path, title: str, folders: list[str]) -> dict | None:
    try:
        if source == "claude":
            chat, full_id = app_chats.read_claude(fp), fp.stem
        else:
            chat, full_id = app_chats.read_antigravity(fp, title, folders), fp.parents[2].name
    except OSError:
        return None
    return _record(chat, full_id) if chat is not None else None


def cards_of(state_dir: Path, repo: str) -> list[Card]:
    return [c for c in cards(state_dir) if c.repo.lower() == repo.lower()]


def messages(card_id: str) -> list[dict]:
    """One chat's exchanges, as the Web Desk shows a chat."""
    source, _, full_id = card_id.partition(":")
    found = [t for t in _transcripts() if t[0] == source and full_id == (t[1].stem if source == "claude" else t[1].parents[2].name)]
    for kind, fp, title, folders in sorted(found, key=lambda t: t[1].stat().st_mtime, reverse=True):
        chat = app_chats.read_claude(fp) if kind == "claude" else app_chats.read_antigravity(fp, title, folders)
        out: list[dict] = []
        for n, t in enumerate(chat.turns if chat is not None else ()):
            out.append({"id": f"{card_id}-u-{n}", "role": "user", "content": _safe_redact(t.prompt[:12000])})
            if t.said:
                out.append({"id": f"{card_id}-a-{n}", "role": "assistant", "content": _safe_redact(t.said[:16000]),
                            "agent": app_chats.APPS[source]})
        return out
    return []
