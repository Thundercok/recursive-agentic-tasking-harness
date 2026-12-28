"""The chats a person had in Claude Code itself (`~/.claude/projects`), per project, for /search and /recall.

Read-only. Runs that RAT started are left out: those are RAT's own chats."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

from rat import claude_log
from rat.archive import _safe_redact
from rat.board import _RENAMED_REPOS, main_repo_root

_NOISE = re.compile(r"<system-reminder>.*?</system-reminder>", re.DOTALL)
_SUMMARY = "This session is being continued from a previous conversation"
RECALL_TURNS, RECALL_CHARS = 6, 8000


@dataclass(frozen=True)
class Exchange:
    prompt: str
    answer: str  # the last thing said before the next prompt
    said: str    # everything said, for the search


@dataclass(frozen=True)
class ClaudeChat:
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


def _read(transcript: Path) -> ClaudeChat | None:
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
    return ClaudeChat(transcript.stem[:8], title or " ".join(turns[0].prompt.split())[:60], transcript.stat().st_mtime, tuple(turns))


def chats_of(project: Path) -> list[ClaudeChat]:
    """This project's Claude Code chats, newest first."""
    out: list[ClaudeChat] = []
    for folder in _folders(project):
        for transcript in folder.glob("*.jsonl"):
            try:
                chat = _read(transcript)
            except OSError:
                continue
            if chat is not None:
                out.append(chat)
    return sorted(out, key=lambda c: c.updated, reverse=True)


def find_chat(project: Path, words: str) -> ClaudeChat | None:
    """The newest chat with this id, else with these words in its title, else in something the user typed."""
    want = " ".join(words.lower().split())
    if not want:
        return None
    chats = chats_of(project)
    return next((c for c in chats if len(want) >= 4 and c.chat_id.startswith(want)), None) or next(
        (c for c in chats if want in c.title.lower()), None) or next(
        (c for c in chats if any(want in " ".join(t.prompt.lower().split()) for t in c.turns)), None)


def context_of(chat: ClaudeChat) -> str:
    """The end of the chat as text for another agent: its last exchanges, without secrets."""
    parts: list[str] = []
    used = 0
    for t in reversed(chat.turns[-RECALL_TURNS:]):
        part = f"User: {t.prompt[:1200]}\nClaude: {t.answer[:2400]}"
        if parts and used + len(part) > RECALL_CHARS:
            break
        parts.insert(0, part)
        used += len(part)
    head = f"[EARLIER CLAUDE CODE CHAT: {chat.title} ({chat.chat_id}) · last {len(parts)} of {len(chat.turns)} exchanges]"
    return _safe_redact("\n\n".join([head, *parts, "[/EARLIER CLAUDE CODE CHAT]"]))
