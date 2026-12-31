"""What the web app shows of a saved chat besides its words: which messages RAT wrote itself, what the chat really
used, and which files it made."""
from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from urllib.parse import unquote

from rat.across import DIRECT_HEAD
from rat.children import WAKE_HEAD, name_of
from rat.coupling import epoch
from rat.model_ladder import CONTINUE_PROMPT, ESCALATED_MARK, parse_escalate
from rat.prompting import CHECK_FIX_HEAD, RULE_FIX_HEAD, add_test_prompt
from rat.store import SessionTurn, _parse_turns
from rat.subchat import SUBCHAT_HEAD

_OWN_PROMPTS = (
    (CONTINUE_PROMPT, "Reached its token limit and went on"),
    (CHECK_FIX_HEAD, "The project check failed, so RAT asked for a fix"),
    (RULE_FIX_HEAD, "The change broke a project rule, so RAT asked for a fix"),
    (add_test_prompt(), "RAT asked for a test that proves the change"),
)
_ESCALATED = re.compile(re.escape(ESCALATED_MARK) + r"[^:\]]*:\s*(?:model asked:\s*)?([^\n]*?)\]?\s*(?:\n|$)")
_FILE_TOKEN = re.compile(
    r"\]\((?:file://)?([^()\n]+)\)|`([^`\n]+)`|(?<![\w/])([\w./~-]+\.(?:docx?|pdf|xlsx?|csv|tsv|pptx?|md|txt|png|jpe?g|html))\b")
_BEFORE_FIRST = timedelta(minutes=30).total_seconds()  # a turn is saved when it ends; its files are older than that


def own_note(prompt: str) -> tuple[str, str] | None:
    """(what RAT did, why) when RAT and not the user wrote this message."""
    words = re.sub(r"^\[[^\]\n]+\] ", "", prompt or "")
    m = _ESCALATED.search(words)
    if m:
        return "Moved to a stronger model", m.group(1).strip()
    if SUBCHAT_HEAD in (prompt or "")[:80]:  # `words` may have lost it as if it were a project's name
        job = words.partition("Job: ")[2].strip()
        return f"Job from the chat above: {name_of(job)}", job
    if (prompt or "").startswith(DIRECT_HEAD):
        return f"Edited directly in the project, not on a branch: {prompt[len(DIRECT_HEAD):].strip()}", ""
    if words.startswith(WAKE_HEAD):
        return f"Its smaller chats have ended: {words[len(WAKE_HEAD):].partition(']')[0].strip(': ')}", ""
    return next(((note, "") for head, note in _OWN_PROMPTS if words.startswith(head)), None)


def only_asks_for_more(turn: SessionTurn) -> bool:
    """The reply is nothing but the cheap model's request for a stronger one."""
    return bool(parse_escalate(turn.response)) and turn.response.strip().startswith("ESCALATE:") and not turn.diff


PAGE = 40  # turns the Desk reads of a chat at a time: the last ones first, older ones on request
# A turn's own "tokens" key. Inside a JSON string a quote is always escaped, so this matches no text in a prompt,
# answer or diff; json.dumps(asdict(turn)) writes it before the nested breakdown, so the first one is the turn's own.
_TOKENS = re.compile(rb'"tokens"\s*:\s*(\d+|null)')


@dataclass(frozen=True)
class ChatPage:
    """Some turns of a chat file, each with its place in the whole chat (0 = the first turn ever)."""
    turns: list[tuple[int, SessionTurn]]
    total: int  # turns in the whole chat (non-empty lines, as WorkspaceStore.turn_count counts them)
    tokens: int | None  # tokens of every run of the whole chat; None when none reported any
    first: int  # the place of the page's first line (where the next older page ends)


def chat_page(fp: Path, before: int | None = None, size: int = PAGE) -> ChatPage | None:
    """The `size` turns before place `before` (the last ones when None), and the whole chat's turn count and tokens,
    without parsing every turn: one read of the file, a search for each line's tokens, and JSON only for the page.
    None when the file can't be read."""
    try:
        data = fp.read_bytes()
    except OSError:
        return None
    spans: list[tuple[int, int]] = []
    tokens = 0
    start = 0
    n = len(data)
    while start < n:
        end = data.find(b"\n", start)
        end = n if end < 0 else end
        if data[start:end].strip():
            spans.append((start, end))
            m = _TOKENS.search(data, start, end)
            if m and m.group(1) != b"null":
                tokens += int(m.group(1))
        start = end + 1
    total = len(spans)
    stop = total if before is None else max(0, min(int(before), total))
    first = max(0, stop - max(1, size))
    turns: list[tuple[int, SessionTurn]] = []
    for idx in range(first, stop):
        a, b = spans[idx]
        parsed = _parse_turns([data[a:b].decode("utf-8", errors="ignore")])
        if parsed:
            turns.append((idx, parsed[0]))
    return ChatPage(turns=turns, total=total, tokens=tokens or None, first=first)


def tokens_used(turns: Sequence[SessionTurn]) -> int | None:
    """Tokens of every run of the chat, the ones without an answer too; None when no run reported any."""
    return sum(t.tokens or 0 for t in turns) or None


def made_files(turns: Sequence[SessionTurn], folder: Path) -> list[dict]:
    """Files the answers name that exist and changed while the chat ran, newest first. A folder without git has no diff
    to show them (the Inbox)."""
    if not turns:
        return []
    since = epoch(turns[0].timestamp) - _BEFORE_FIRST
    in_diffs = {ln[6:].strip() for t in turns for ln in t.diff.splitlines() if ln.startswith("+++ b/")}
    found: dict[Path, float] = {}
    for turn in turns:
        for m in _FILE_TOKEN.finditer(turn.response or ""):
            raw = unquote(next(g for g in m.groups() if g)).strip()
            if "://" in raw or raw in in_diffs or len(raw) > 1024:
                continue
            try:
                path = Path(raw).expanduser()  # "~=2.5" or "~bob/x" without such a user: RuntimeError
                path = path if path.is_absolute() else folder / path
                st = path.stat()
                if path.is_file() and st.st_mtime >= since:
                    found[path.resolve()] = st.st_mtime
            except (OSError, ValueError, RuntimeError):
                continue
    home = folder.resolve()
    keep = [p for p in found if not (p.is_relative_to(home) and str(p.relative_to(home)) in in_diffs)]
    return [{"path": str(p), "name": p.name, "bytes": p.stat().st_size} for p in sorted(keep, key=found.__getitem__, reverse=True)][:12]
