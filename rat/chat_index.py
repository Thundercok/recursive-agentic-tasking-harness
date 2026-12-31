"""Every chat the user had in Claude Code and Antigravity, each under the repository it belongs to, for the graphs.

A graph that shows only RAT's own chats is a part of the work. The apps' transcripts are large, so what a graph needs of
each is kept in the state folder and read again only when the transcript changed. Read-only on the apps' files."""
from __future__ import annotations

import glob
import json
import os
import time
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path

from rat import app_chats, claude_log
from rat.archive import _safe_redact
from rat.board import _RENAMED_REPOS, main_repo_root, resolve_moved_repo
from rat.jsonio import atomic_write_json, read_json_dict

FILE = "app_chats.json"  # {transcript: {"stamp": [mtime, size, listed title], "chat": _record() or None}}
STARTED = "started.json"
READ_SECONDS = 4.0  # the first time there are gigabytes to read: what is left comes with the next call
OTHER = "Other chats"  # a chat in no repository
MAX_FILES = 40
QUIET_SECONDS = 15 * 60  # in 2,700 steps of real turns two were silent for longer than 10 minutes
TAIL_BYTES = 256_000
RECENT_SECONDS = 3600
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
    folder: str = ""  # where it was opened
    working: bool = False  # its last turn has not ended
    recent: tuple[str, ...] = ()  # of its files, those written in its last hour, the latest first
    transcripts: tuple[str, ...] = ()  # its transcript files, the newest first (a chat that moved to a worktree has two)


@lru_cache(maxsize=4096)
def _home(folder: str) -> tuple[str, str]:
    """The repository that holds this folder, as it is called now, and its top folder; ("", "") when there is none.
    A worktree counts as its repository, and a repository that is gone keeps its name."""
    p = Path(folder)
    if p.parent.name in _WORKTREES[1:] or (p.parent.name == "worktrees" and p.parent.parent.name == _WORKTREES[0]):
        above = p.parent.parent if p.parent.name in _WORKTREES else p.parent.parent.parent
        return _home(str(above))[0], folder
    if (p / ".git").exists():
        return main_repo_root(p).name, folder
    if p.name in _RENAMED_REPOS or (p.parent / "_archive" / p.name).is_dir():
        now = resolve_moved_repo(p)
        return (main_repo_root(now).name if now.is_dir() else _RENAMED_REPOS.get(p.name, p.name)), folder
    if p.parent.name.lower() == "github":
        return p.name, folder
    return ("", "") if p.parent == p else _home(str(p.parent))


def _record(chat: app_chats.AppChat, full_id: str) -> dict:
    """What is kept of a transcript. Not its repository: that can be renamed without the transcript changing."""
    last = next((" ".join(t.answer.replace("**", "").split()) for t in reversed(chat.turns) if t.answer.strip()), "")
    return {"source": chat.source, "id": f"{chat.source}:{full_id}", "title": _safe_redact(chat.title), "updated": chat.updated,
            "turns": len(chat.turns), "last": _safe_redact(last[:200]), "folder": chat.folder,
            "wrote": [f for f in chat.files if "/.gemini/antigravity/" not in f][:MAX_FILES],
            "recent": [f for f, at in sorted(chat.wrote, key=lambda w: w[1], reverse=True)
                       if chat.updated - at < RECENT_SECONDS and "/.gemini/antigravity/" not in f][:MAX_FILES]}


def _card(kept: dict) -> Card:
    folder, wrote = kept["folder"], kept["wrote"]
    repo = _home(folder)[0] if folder else ""
    homes = Counter(r for f in wrote if (r := _home(os.path.dirname(f))[0]))
    if repo not in homes:  # opened above the repositories, or in one to work on another: it belongs where it changed most
        repo = homes.most_common(1)[0][0] if homes else repo or OTHER

    def named(paths: list[str]) -> tuple[str, ...]:
        return tuple(dict.fromkeys(f[len(top) + 1:] for f in paths for name, top in [_home(os.path.dirname(f))] if name == repo))

    return Card(kept["source"], kept["id"], kept["title"], kept["updated"], kept["turns"], kept["last"], repo,
                named(wrote), folder, recent=named(kept.get("recent") or []))


def started_at(state_dir: Path) -> float:
    """When the user started again with empty projects (tools/start_fresh.py): older chats of the other apps are left out."""
    since = read_json_dict(state_dir / STARTED).get("since")
    return float(since) if isinstance(since, (int, float)) else 0.0


def start_fresh_at(state_dir: Path, since: float) -> None:
    atomic_write_json(state_dir / STARTED, {"since": since})


def _transcripts() -> Iterable[tuple[str, Path, str, list[str]]]:
    projects = claude_log.claude_home() / "projects"
    for fp in projects.glob("*/*.jsonl") if projects.is_dir() else ():
        yield "claude", fp, "", []
    listed = app_chats.antigravity_titles()
    for fp in (app_chats.antigravity_home() / "brain").glob("*/.system_generated/logs/transcript.jsonl"):
        title, folders = listed.get(fp.parents[2].name, ("", []))
        yield "antigravity", fp, title, folders


def _turn_ended(source: str, row: dict) -> bool | None:
    """Whether this row of a transcript ends a turn; None when it says nothing about that."""
    if source == "antigravity":
        if row.get("type") == "PLANNER_RESPONSE":
            return not row.get("tool_calls")
        return False if row.get("type") else None
    message = row.get("message")
    if row.get("type") not in ("user", "assistant") or row.get("isSidechain") or row.get("isMeta") or not isinstance(message, dict):
        return None
    if row["type"] == "assistant":
        if "stop_reason" in message:
            return message["stop_reason"] in ("end_turn", "stop_sequence", "refusal")
        return not any(isinstance(b, dict) and b.get("type") == "tool_use" for b in message.get("content") or [])
    content = message.get("content")
    texts = [content] if isinstance(content, str) else [b.get("text") for b in content or [] if isinstance(b, dict)]
    said = next((t.lstrip() for t in texts if isinstance(t, str) and t.strip()), "")
    if said.startswith(("<command-", "<local-command")):  # /model and the like: no turn begins
        return None
    return said.startswith("[Request interrupted")


def at_work(source: str, transcript: Path, updated: float, now: float) -> bool:
    """The chat's last turn is under way. The time alone cannot say it: a chat at work is silent for minutes while a
    command runs, and one that has just ended was written to a moment ago."""
    if now - updated > QUIET_SECONDS:
        return False
    try:
        with open(transcript, "rb") as fh:
            fh.seek(max(0, os.fstat(fh.fileno()).st_size - TAIL_BYTES))
            lines = fh.read().splitlines()
    except OSError:
        return False
    for line in reversed(lines):
        try:
            row = json.loads(line)
        except ValueError:
            continue  # half a line: being written, or cut by the tail
        ended = _turn_ended(source, row) if isinstance(row, dict) else None
        if ended is not None:
            return not ended
    return True  # one long result fills the tail


def cards(state_dir: Path, seconds: float = READ_SECONDS) -> list[Card]:
    """Every chat, newest first. Reads new transcripts for at most `seconds`; the rest are there on a later call."""
    kept, out, new = read_json_dict(state_dir / FILE), [], {}
    until, changed, since = time.monotonic() + seconds, False, started_at(state_dir)
    for source, fp, title, folders in _transcripts():
        try:
            st = fp.stat()
        except OSError:
            continue
        if st.st_mtime < since:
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
                out.append(replace(_card(chat), working=at_work(source, fp, st.st_mtime, time.time()), transcripts=(key,)))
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
        have = newest.setdefault(card.id, card)
        if have is not card:
            newest[card.id] = replace(have, transcripts=have.transcripts + card.transcripts)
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


PAGE = 40  # turns the Desk reads of a chat at a time, as rat.desk_chat.PAGE


def _transcripts_of(source: str, full_id: str) -> list[Path]:
    """The transcripts `messages` would find for this chat, without listing every transcript there is."""
    if not full_id or full_id in (".", "..") or "/" in full_id or "\\" in full_id:
        return []
    if source == "claude":
        projects = claude_log.claude_home() / "projects"
        return list(projects.glob(f"*/{glob.escape(full_id)}.jsonl")) if projects.is_dir() else []
    if source == "antigravity":
        fp = app_chats.antigravity_home() / "brain" / full_id / ".system_generated" / "logs" / "transcript.jsonl"
        return [fp] if fp.is_file() else []
    return []


def messages_page(card_id: str, before: int | None = None, size: int = PAGE) -> dict:
    """One page of a chat's exchanges, as `messages` gives them all: the `size` turns before place `before` (the last
    ones when None), with the whole chat's turn count and the place of the page's first turn, as the Desk pages a RAT
    chat. Ids are each turn's place in the whole chat. A Claude Code transcript is read only as far as the page needs
    (app_chats.claude_turn_page); an Antigravity one is read whole."""
    source, _, full_id = card_id.partition(":")
    found = []
    for fp in _transcripts_of(source, full_id):
        try:
            found.append((fp.stat().st_mtime, fp))
        except OSError:
            continue
    for _, fp in sorted(found, key=lambda t: t[0], reverse=True):
        try:
            if source == "claude":
                got = app_chats.claude_turn_page(fp, before, size)
            else:
                chat = app_chats.read_antigravity(fp, "", [])
                every = list(enumerate(chat.turns)) if chat is not None else []
                end = len(every) if before is None else max(0, min(before, len(every)))
                got = (len(every), max(0, end - size), every[max(0, end - size):end]) if every else None
        except OSError:
            got = None
        total, first, turns = got if got is not None else (0, 0, [])
        out: list[dict] = []
        for n, t in turns:
            out.append({"id": f"{card_id}-u-{n}", "role": "user", "content": _safe_redact(t.prompt[:12000])})
            if t.said:
                out.append({"id": f"{card_id}-a-{n}", "role": "assistant", "content": _safe_redact(t.said[:16000]),
                            "agent": app_chats.APPS[source]})
        return {"messages": out, "turnCount": total, "firstTurn": first}
    return {"messages": [], "turnCount": 0, "firstTurn": 0}
