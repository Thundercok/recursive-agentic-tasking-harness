"""The chats a person had in Claude Code (`~/.claude/projects`) and Antigravity (`~/.gemini/antigravity`), per project,
for /search and /recall.

Read-only. Runs that RAT started are left out: those are RAT's own chats."""
from __future__ import annotations

import json
import re
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import unquote, urlsplit

from rat import claude_log
from rat.archive import _safe_redact
from rat.board import _RENAMED_REPOS, main_repo_root, resolve_moved_repo

_NOISE = re.compile(r"<system-reminder>.*?</system-reminder>", re.DOTALL)
_SUMMARY = "This session is being continued from a previous conversation"
_REQUEST = re.compile(r"<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>", re.DOTALL)
APPS = {"claude": "Claude Code", "antigravity": "Antigravity"}
RECALL_TURNS, RECALL_CHARS = 6, 8000


@dataclass(frozen=True)
class Exchange:
    prompt: str
    answer: str  # the last thing said before the next prompt
    said: str    # everything said, for the search


@dataclass(frozen=True)
class AppChat:
    source: str  # a key of APPS
    chat_id: str
    title: str
    updated: float
    turns: tuple[Exchange, ...]


def _folders(project: Path) -> list[Path]:
    """The transcript folders of this repository, its worktrees and the names it had before."""
    root = main_repo_root(project)
    old = [root.with_name(was) for was, now in _RENAMED_REPOS.items() if now == root.name]
    names = {re.sub(r"[^A-Za-z0-9]", "-", str(p)) for p in (root, project.resolve(), *old)}
    projects = claude_log.claude_home() / "projects"
    if not projects.is_dir():
        return []
    # A worktree lies in a hidden folder of the repository: "/.claude" is written "--claude".
    return [d for d in projects.iterdir() if d.name in names or any(d.name.startswith(f"{n}--") for n in names)]


def _read_claude(transcript: Path) -> AppChat | None:
    title, asked = "", ""
    said: list[str] = []
    turns: list[Exchange] = []

    def close() -> None:
        if asked:
            turns.append(Exchange(asked, said[-1] if said else "", "\n".join(said)))

    with open(transcript, "rb") as fh:  # bytes: decoding every line took most of the time
        for line in fh:
            if not asked and b'"turnOrigin":"sdk"' in line:
                return None  # started by a program, such as RAT
            if not (b'"turnOrigin":"human"' in line or (asked and b'"type":"assistant"' in line and b'"type":"text"' in line)
                    or b'"customTitle":' in line[:300]):
                continue  # tool results and records of the requests are most of the file
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if not isinstance(row, dict) or row.get("isSidechain"):
                continue
            if row.get("type") == "custom-title":
                title = str(row.get("customTitle") or "").strip()
            elif row.get("type") == "user":
                text = _NOISE.sub("", claude_log.typed_text(row) or "").strip()
                if text and not text.startswith(_SUMMARY):
                    close()
                    asked, said = text, []
            elif row.get("type") == "assistant" and isinstance(row.get("message"), dict):
                said += [str(b.get("text")) for b in row["message"].get("content") or []
                         if isinstance(b, dict) and b.get("type") == "text" and b.get("text")]
    close()
    if not turns:
        return None
    return AppChat("claude", transcript.stem[:8], title or " ".join(turns[0].prompt.split())[:60], transcript.stat().st_mtime, tuple(turns))


def _claude_chats(project: Path) -> list[AppChat]:
    out: list[AppChat] = []
    for folder in _folders(project):
        for transcript in folder.glob("*.jsonl"):
            try:
                chat = _read_claude(transcript)
            except OSError:
                continue
            if chat is not None:
                out.append(chat)
    return out


def antigravity_home() -> Path:
    return Path.home() / ".gemini" / "antigravity"


def _antigravity_titles(project: Path) -> dict[str, str]:
    """Conversation id -> title, for the conversations whose workspace is this repository or a worktree in it."""
    root = main_repo_root(project)
    database = antigravity_home() / "conversation_summaries.db"
    if not database.is_file():
        return {}
    out: dict[str, str] = {}
    try:
        db = sqlite3.connect(f"{database.resolve().as_uri()}?mode=ro", uri=True, timeout=1)
        try:
            rows = db.execute("select conversation_id, title, preview, workspace_uris from conversation_summaries").fetchall()
        finally:
            db.close()
    except sqlite3.Error:
        return {}
    for cid, title, preview, workspaces in rows:
        try:
            uris = json.loads(workspaces or "[]")
        except ValueError:
            continue
        for uri in uris if isinstance(uris, list) else []:
            folder = resolve_moved_repo(Path(unquote(urlsplit(str(uri)).path))).resolve()  # a renamed repo is often a link
            if folder == root or root in folder.parents:
                out[str(cid)] = str(title or preview or "").strip()
    return out


def _antigravity_chats(project: Path) -> list[AppChat]:
    out: list[AppChat] = []
    for cid, title in _antigravity_titles(project).items():
        transcript = antigravity_home() / "brain" / cid / ".system_generated" / "logs" / "transcript.jsonl"
        turns: list[tuple[str, list[str]]] = []
        try:
            updated = transcript.stat().st_mtime
            lines = transcript.read_text(encoding="utf-8", errors="replace").split("\n")
        except OSError:
            continue  # listed, but its transcript is gone
        for line in lines:
            try:
                row = json.loads(line)
            except ValueError:
                continue
            content = row.get("content") if isinstance(row, dict) else None
            if not isinstance(content, str) or not content.strip():
                continue
            if row.get("type") == "USER_INPUT":
                request = _REQUEST.search(content)
                turns.append((request.group(1) if request else content.strip(), []))
            elif row.get("type") == "PLANNER_RESPONSE" and turns:
                turns[-1][1].append(content.strip())
        done = tuple(Exchange(asked, said[-1] if said else "", "\n".join(said)) for asked, said in turns if asked)
        if done:  # a helper that Antigravity started itself has no messages from the user
            out.append(AppChat("antigravity", cid[:8], title or " ".join(done[0].prompt.split())[:60], updated, done))
    return out


def chats_of(project: Path) -> list[AppChat]:
    """This project's chats in the other apps, newest first."""
    return sorted([*_claude_chats(project), *_antigravity_chats(project)], key=lambda c: c.updated, reverse=True)


def find_chat(project: Path, words: str) -> AppChat | None:
    """The newest chat with this id, else with these words in its title, else in something the user typed."""
    want = " ".join(words.lower().split())
    if not want:
        return None
    chats = chats_of(project)
    return next((c for c in chats if len(want) >= 4 and c.chat_id.startswith(want)), None) or next(
        (c for c in chats if want in c.title.lower()), None) or next(
        (c for c in chats if any(want in " ".join(t.prompt.lower().split()) for t in c.turns)), None)


def context_of(chat: AppChat) -> str:
    """The end of the chat as text for another agent: its last exchanges, without secrets."""
    parts: list[str] = []
    used = 0
    for t in reversed(chat.turns[-RECALL_TURNS:]):
        part = f"User: {t.prompt[:1200]}\nAgent: {t.answer[:2400]}"
        if parts and used + len(part) > RECALL_CHARS:
            break
        parts.insert(0, part)
        used += len(part)
    app = APPS[chat.source].upper()
    head = f"[EARLIER {app} CHAT: {chat.title} ({chat.chat_id}) · last {len(parts)} of {len(chat.turns)} exchanges]"
    return _safe_redact("\n\n".join([head, *parts, f"[/EARLIER {app} CHAT]"]))
