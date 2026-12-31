"""The chats a person had in Claude Code (`~/.claude/projects`) and Antigravity (`~/.gemini/antigravity`), per project,
for /search and /recall.

Read-only. Runs that RAT started are left out: those are RAT's own chats."""
from __future__ import annotations

import json
import mmap
import os
import re
import sqlite3
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from urllib.parse import unquote, urlsplit

from rat import claude_log
from rat.archive import _safe_redact
from rat.board import _RENAMED_REPOS, main_repo_root, resolve_moved_repo

_NOISE = re.compile(r"<system-reminder>.*?</system-reminder>", re.DOTALL)
_SUMMARY = "This session is being continued from a previous conversation"
_WRITES = re.compile(rb'"name":"(?:Edit|MultiEdit|Write|NotebookEdit)"')
_GIT_ADD = re.compile(r"\bgit add ([^&|;\n<>]+)")  # files changed by a shell command show only here
_AGY_WRITES = {"write_file", "edit_file", "write_to_file", "replace_file_content", "multi_replace_file_content"}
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
    folder: str = ""  # where it ran
    files: tuple[str, ...] = ()  # the files it wrote, as full paths
    wrote: tuple[tuple[str, float], ...] = ()  # each of them with the time it was last written
    path: str = ""  # its transcript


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


def _added(command: str, folder: str) -> list[str]:
    """The files a shell command names after `git add`; not a folder or a pattern, which say too little."""
    if moved := re.search(r"\bcd [\"']?([^\"'&|;\n]+)", command):
        folder = str(Path(folder) / Path(moved.group(1).strip()).expanduser())
    if "$" in folder or not any((d / ".git").exists() for d in (Path(folder), *Path(folder).parents)):
        return []  # a guess at the folder would put the files in a repository that is not theirs
    names = [w.strip("\"'") for found in _GIT_ADD.findall(command) for w in found.split()]
    return [str(Path(folder) / n) for n in names if not n.startswith(("-", "$")) and "*" not in n and Path(n).suffix]


def _time(row: dict, key: str) -> float:
    try:
        return datetime.fromisoformat(str(row.get(key)).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def read_claude(transcript: Path) -> AppChat | None:
    title, asked, folder = "", "", ""
    files: dict[str, float] = {}
    said: list[str] = []
    turns: list[Exchange] = []

    def close() -> None:
        if asked:
            turns.append(Exchange(asked, said[-1] if said else "", "\n".join(said)))

    with open(transcript, "rb") as fh:  # bytes: decoding every line took most of the time
        for line in fh:
            if not asked and b'"turnOrigin":"sdk"' in line:
                return None  # started by a program, such as RAT
            wrote = b'"type":"tool_use"' in line and (b"git add " in line or _WRITES.search(line) is not None)
            if not (wrote or b'"turnOrigin":"human"' in line
                    or (asked and b'"type":"assistant"' in line and b'"type":"text"' in line)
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
                    folder = folder or str(row.get("cwd") or "")
                    close()
                    asked, said = text, []
            elif row.get("type") == "assistant" and isinstance(row.get("message"), dict):
                blocks = [b for b in row["message"].get("content") or [] if isinstance(b, dict)]
                said += [str(b.get("text")) for b in blocks if b.get("type") == "text" and b.get("text")]
                for b in blocks:
                    if wrote and b.get("type") == "tool_use" and isinstance(b.get("input"), dict):
                        target = b["input"].get("file_path") or b["input"].get("notebook_path")
                        if b.get("name") in ("Edit", "MultiEdit", "Write", "NotebookEdit") and target:
                            files[str(target)] = _time(row, "timestamp")
                        elif b.get("name") == "Bash":
                            files |= dict.fromkeys(_added(str(b["input"].get("command") or ""), str(row.get("cwd") or folder)), _time(row, "timestamp"))
    close()
    if not turns:
        return None
    return AppChat("claude", transcript.stem[:8], title or " ".join(turns[0].prompt.split())[:60], transcript.stat().st_mtime, tuple(turns),
                   folder, tuple(files), tuple(files.items()), str(transcript))


_HUMAN = b'"turnOrigin":"human"'
_SDK = b'"turnOrigin":"sdk"'


def _claude_prompt(row: object) -> str | None:
    """The prompt this transcript row starts a turn with, as read_claude reads it; None for any other row."""
    if not isinstance(row, dict) or row.get("isSidechain") or row.get("type") != "user":
        return None
    text = _NOISE.sub("", claude_log.typed_text(row) or "").strip()
    return text if text and not text.startswith(_SUMMARY) else None


@dataclass
class _Scan:
    """Where the turns of one transcript start, as found by the last read of it: (device, inode) and size say whether
    the file is still the one scanned, and its last bytes then whether it only grew (Claude Code appends)."""
    ident: tuple[int, int, int]
    size: int
    tail: bytes
    starts: list[int]
    by_program: bool


_SCANS: dict[str, _Scan] = {}  # kept between the Desk worker's requests; checked against the file on every read
_SCANS_KEPT = 32
_TAIL = 256


def _scan_turns(mm: mmap.mmap, starts: list[int], pos: int) -> bool:
    """Add to `starts` where each turn from `pos` on begins; False when the chat turns out to be a program's."""
    while (i := mm.find(_HUMAN, pos)) >= 0:
        lo = mm.rfind(b"\n", 0, i) + 1
        hi = mm.find(b"\n", i)
        hi = len(mm) if hi < 0 else hi + 1
        pos = hi
        try:
            row = json.loads(mm[lo:hi])
        except ValueError:
            continue
        if _claude_prompt(row) is None:
            continue
        if not starts and mm.find(_SDK, 0, hi) >= 0:
            return False  # started by a program, such as RAT
        starts.append(lo)
    return True


def claude_turn_page(transcript: Path, before: int | None = None, size: int = 40) -> tuple[int, int, list[tuple[int, Exchange]]] | None:
    """(turns in the whole chat, the place of the first one returned, the `size` turns before place `before` with their
    places; the last ones when None), the turns as read_claude reads them, without parsing the whole transcript: a
    turn starts on a row a person typed (`"turnOrigin":"human"`, which typed_text requires), so a search of the file
    for that marker finds every turn, and only the page's own bytes are parsed. Where the turns start is kept per
    transcript, and a transcript that only grew is searched from where the last read ended. A 21.6 MB, 1,500-turn
    transcript took 0.78 s to open whole. None, as read_claude, for a chat with no turns or one a program started."""
    with open(transcript, "rb") as fh:
        st = os.fstat(fh.fileno())
        if st.st_size == 0:
            return None
        mm = mmap.mmap(fh.fileno(), 0, access=mmap.ACCESS_READ)
    with mm:
        key, ident = str(transcript), (st.st_dev, st.st_ino, st.st_mtime_ns)
        kept = _SCANS.pop(key, None)
        if kept is not None and kept.ident == ident and kept.size == len(mm):
            starts, by_program = kept.starts, kept.by_program
        elif (kept is not None and not kept.by_program and kept.ident[:2] == ident[:2] and kept.size < len(mm)
              and mm[kept.size - len(kept.tail):kept.size] == kept.tail):
            resume = mm.rfind(b"\n", 0, kept.size) + 1  # the last line then may have been half written
            starts = [s for s in kept.starts if s < resume]
            by_program = not _scan_turns(mm, starts, resume)
        else:
            starts = []
            by_program = not _scan_turns(mm, starts, 0)
        _SCANS[key] = _Scan(ident, len(mm), mm[max(0, len(mm) - _TAIL):len(mm)], starts, by_program)
        while len(_SCANS) > _SCANS_KEPT:
            del _SCANS[next(iter(_SCANS))]
        if by_program:
            return None
        total = len(starts)
        if not total:
            return None
        end = total if before is None else max(0, min(before, total))
        first = max(0, end - size)
        chunk = mm[starts[first]:starts[end] if end < total else len(mm)] if end > first else b""
    turns: list[tuple[int, Exchange]] = []
    asked, said, n = "", [], first - 1

    def close() -> None:
        if asked:
            turns.append((n, Exchange(asked, said[-1] if said else "", "\n".join(said))))

    for line in chunk.split(b"\n"):  # the same rows, read the same way, as read_claude reads
        wrote = b'"type":"tool_use"' in line and (b"git add " in line or _WRITES.search(line) is not None)
        if not (wrote or _HUMAN in line or (asked and b'"type":"assistant"' in line and b'"type":"text"' in line)
                or b'"customTitle":' in line[:300]):
            continue
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if not isinstance(row, dict) or row.get("isSidechain"):
            continue
        if row.get("type") == "user":
            prompt = _claude_prompt(row) if _HUMAN in line else None  # the rows the search above counted
            if prompt is not None:
                close()
                asked, said, n = prompt, [], n + 1
        elif row.get("type") == "assistant" and isinstance(row.get("message"), dict):
            blocks = [b for b in row["message"].get("content") or [] if isinstance(b, dict)]
            said += [str(b.get("text")) for b in blocks if b.get("type") == "text" and b.get("text")]
    close()
    return total, first, turns


def _claude_chats(project: Path) -> list[AppChat]:
    out: list[AppChat] = []
    for folder in _folders(project):
        for transcript in folder.glob("*.jsonl"):
            try:
                chat = read_claude(transcript)
            except OSError:
                continue
            if chat is not None:
                out.append(chat)
    return out


def antigravity_home() -> Path:
    return Path.home() / ".gemini" / "antigravity"


def antigravity_titles() -> dict[str, tuple[str, list[str]]]:
    """Conversation id -> (title, workspace folders). The runs of its command line are left out: a program started them."""
    database = antigravity_home() / "conversation_summaries.db"
    if not database.is_file():
        return {}
    out: dict[str, tuple[str, list[str]]] = {}
    try:
        db = sqlite3.connect(f"{database.resolve().as_uri()}?mode=ro", uri=True, timeout=1)
        try:
            columns = {row[1] for row in db.execute("pragma table_info(conversation_summaries)")}
            app = "app_data_dir" if "app_data_dir" in columns else "''"
            rows = db.execute(f"select conversation_id, title, preview, workspace_uris, {app} from conversation_summaries").fetchall()
        finally:
            db.close()
    except sqlite3.Error:
        return {}
    for cid, title, preview, workspaces, app_dir in rows:
        if app_dir == "antigravity-cli":
            continue
        try:
            uris = json.loads(workspaces or "[]")
        except ValueError:
            uris = []
        folders = [unquote(urlsplit(str(uri)).path) for uri in uris] if isinstance(uris, list) else []
        out[str(cid)] = (str(title or preview or "").strip(), folders)
    return out


def read_antigravity(transcript: Path, title: str, folders: list[str]) -> AppChat | None:
    turns: list[tuple[str, list[str]]] = []
    files: dict[str, float] = {}
    updated = transcript.stat().st_mtime
    for line in transcript.read_text(encoding="utf-8", errors="replace").split("\n"):
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if not isinstance(row, dict):
            continue
        for call in row.get("tool_calls") or []:
            args = call.get("args") if isinstance(call, dict) and call.get("name") in _AGY_WRITES else None
            target = (args.get("TargetFile") or args.get("Path")) if isinstance(args, dict) else None
            if target:
                files[str(target).strip('"')] = _time(row, "created_at")
        content = row.get("content")
        if not isinstance(content, str) or not content.strip():
            continue
        if row.get("type") == "USER_INPUT":
            request = _REQUEST.search(content)
            turns.append((request.group(1) if request else content.strip(), []))
        elif row.get("type") == "PLANNER_RESPONSE" and turns:
            turns[-1][1].append(content.strip())
    done = tuple(Exchange(asked, said[-1] if said else "", "\n".join(said)) for asked, said in turns if asked)
    if not done:  # a helper that Antigravity started itself has no messages from the user
        return None
    cid = transcript.parents[2].name
    return AppChat("antigravity", cid[:8], title or " ".join(done[0].prompt.split())[:60], updated, done,
                   folders[0] if folders else "", tuple(files), tuple(files.items()), str(transcript))


def _antigravity_chats(project: Path) -> list[AppChat]:
    root = main_repo_root(project)
    out: list[AppChat] = []
    for cid, (title, folders) in antigravity_titles().items():
        # a renamed repo is often a link
        homes = [resolve_moved_repo(Path(f)).resolve() for f in folders]
        if not any(h == root or root in h.parents for h in homes):
            continue
        try:
            chat = read_antigravity(antigravity_home() / "brain" / cid / ".system_generated" / "logs" / "transcript.jsonl", title, folders)
        except OSError:
            continue  # listed, but its transcript is gone
        if chat is not None:
            out.append(chat)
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
