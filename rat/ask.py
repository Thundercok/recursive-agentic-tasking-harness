"""The "you decide" box: the agent ends a reply with an <ask> block, the shell shows it apart.

Block format (asked for in prompting.DEFAULT_REPLY_STYLE):

    <ask>
    Restart Colima and retry kit check?
    1. Yes, run it *
    2. No, I'll do it myself
    </ask>

First line is the question; numbered (or bulleted) lines are options; a trailing `*` or
`(recommended)` marks the agent's pick. With no block, the reply's last line ending in `?`
becomes the question, never with invented options.
"""
from __future__ import annotations

import re
import shutil
import textwrap
from dataclasses import dataclass, field

from rat import chat_name
from rat.style import BOLD, C_ACCENT, C_BRIGHT, C_MUTED, C_OK, C_TEXT, C_WARN, RESET

MAX_OPTIONS = 9  # keys 1-9; the prompt asks for 2-4

_TAG_RE = re.compile(r"<\s*(/?)\s*ask\s*>", re.IGNORECASE)
_BLOCK_RE = re.compile(r"<\s*ask\s*>(.*?)(?:<\s*/\s*ask\s*>|\Z)", re.IGNORECASE | re.DOTALL)
_OPTION_RE = re.compile(r"^\s*(?:\d+[.)]|[-*•])\s+(.+?)\s*$")
_INTERNAL_TAG_LINE_RE = re.compile(r"^\s*\[/?(?:SESSION STATE LEDGER|PROJECT INSTRUCTIONS)[^\]]*\]\s*$", re.MULTILINE)
_INLINE_LEDGER_TAG_RE = re.compile(r"\s*\[/?(?:SESSION STATE LEDGER|PROJECT INSTRUCTIONS)[^\]]*\]\s*")
_RECOMMENDED_RE = re.compile(r"\s*(?:\(recommended\)|←\s*recommended|\*)\s*$", re.IGNORECASE)


@dataclass
class Ask:
    question: str
    options: list[str] = field(default_factory=list)
    recommended: int | None = None  # index into options
    tagged: bool = True  # False: guessed from a trailing "?" line
    from_agent: bool = True  # False: RAT asks this itself


def hide_ask(text: str, in_ask: bool = False) -> tuple[str, bool]:
    """Drop <ask>…</ask> spans and the chat's name line from `text`. `in_ask` carries an open block across streamed chunks."""
    text = chat_name.take(text)[0]
    out: list[str] = []
    pos = 0
    for m in _TAG_RE.finditer(text):
        if not in_ask:
            out.append(text[pos:m.start()])
        in_ask = m.group(1) == ""
        pos = m.end()
    if not in_ask:
        out.append(text[pos:])
    return re.sub(r"\n{3,}", "\n\n", "".join(out)).strip(), in_ask


def _plain(s: str) -> str:
    return " ".join(s.replace("**", "").replace("__", "").replace("`", "").split())


def _parse_block(inner: str) -> Ask | None:
    q_parts: list[str] = []
    options: list[str] = []
    rec: int | None = None
    for line in inner.splitlines():
        if not line.strip():
            continue
        m = _OPTION_RE.match(line)
        if m and len(options) < MAX_OPTIONS:
            opt = m.group(1).replace("**", "")
            if _RECOMMENDED_RE.search(opt):
                opt = _RECOMMENDED_RE.sub("", opt)
                rec = len(options) if rec is None else rec
            options.append(_plain(opt))
        elif not options:
            q_parts.append(line)
    question = _plain(" ".join(q_parts))
    if not question and not options:
        return None
    return Ask(question, options, rec, True)


def _fallback(body: str) -> tuple[str, Ask | None]:
    lines = body.splitlines()
    idx = next((i for i in range(len(lines) - 1, -1, -1) if lines[i].strip()), None)
    if idx is None:
        return body, None
    fences = sum(1 for ln in lines[:idx] if ln.lstrip().startswith("```"))
    cand = lines[idx].strip()
    if fences % 2 or cand.startswith("```") or not cand.rstrip("*_ ").endswith("?"):
        return body, None
    question = _plain(cand.lstrip("#>-*•0123456789.) "))
    rest = "\n".join(lines[:idx]).rstrip()
    return rest, Ask(question, [], None, False)


def parse_ask(text: str) -> tuple[str, Ask | None]:
    """(reply without the <ask> block, the ask or None)."""
    blocks = list(_BLOCK_RE.finditer(text or ""))
    body, _ = hide_ask(text or "")
    if blocks:
        ask = _parse_block(blocks[-1].group(1))
        if ask is not None:
            return body, ask
    return _fallback(body)


_STATE_HEADINGS = ("Decisions", "Constraints", "Open Tasks", "Confirmed Facts", "Files Touched")


def strip_internal_tags(text: str) -> str:
    cleaned = _INTERNAL_TAG_LINE_RE.sub("", text)
    cleaned = _INLINE_LEDGER_TAG_RE.sub(" ", cleaned)
    return re.sub(r"\n{3,}", "\n\n", cleaned).strip()


LIST_LINE_MAX = 280


def list_line(text: str) -> str:
    """A chat's reply line as the Web Desk's lists and cards show it: at most LIST_LINE_MAX characters, the most any of
    them uses (the Desk makes its own summaries 260 long and hands a parent's on cut at 280). A first line of prose can
    run to thousands of characters and went out whole for every chat on every refresh."""
    return text if len(text) <= LIST_LINE_MAX else text[: LIST_LINE_MAX - 1].rstrip() + "…"


def reply_preview(text: str) -> tuple[str, bool]:
    """(one plain line for a list, whether the reply waits on you): the ask's question when it asks, else the
    reply's first line of prose. Shared by ^O's rows and the shell's "↳ last" line."""
    body, ask = parse_ask(text or "")
    if ask is not None:
        return ask.question, True
    for ln in strip_internal_tags(body).splitlines():
        s = _plain(ln.strip().lstrip("#*-•> ").strip())
        if s and s.rstrip(":") not in _STATE_HEADINGS:
            return s, False
    return "", False


def answer_hint(ask: Ask, order: bool = False) -> str:
    """Which keys answer; `order`: 0 writes a go-on order (`rat.order.offers_order`)."""
    k = len(ask.options)
    if not k:
        return "type a reply"
    return f"press {'1' if k == 1 else f'1–{k}'} to answer · {'0 goes on by itself · ' if order else ''}or type a reply"


def format_ask_box(ask: Ask, width: int | None = None, order: bool = False) -> str:
    cols = width or shutil.get_terminal_size((100, 24)).columns
    room = max(30, min(cols, 100) - 6)
    rule = f"{C_MUTED}{'─' * min(room + 2, 48)}{RESET}"
    bar = f"{C_ACCENT}┃{RESET}"
    lines = [
        f"  {rule}",
        f"  {bar} {C_WARN}{BOLD}▶ YOU DECIDE{RESET}",
    ]
    for ln in textwrap.wrap(ask.question, room):
        lines.append(f"  {bar} {C_BRIGHT}{ln}{RESET}")
    if ask.options:
        lines.append(f"  {bar}")
    for n, opt in enumerate(ask.options, start=1):
        wrapped = textwrap.wrap(opt, room - 4) or [""]
        rec = f"  {C_OK}← recommended{RESET}" if ask.recommended == n - 1 else ""
        lines.append(f"  {bar} {C_ACCENT}{BOLD}{n}{RESET} {C_TEXT}{wrapped[0]}{RESET}{rec}")
        lines += [f"  {bar}   {C_TEXT}{w}{RESET}" for w in wrapped[1:]]
    lines.append(f"  {bar} {C_MUTED}{answer_hint(ask, order)}{RESET}")
    lines.append(f"  {rule}")
    return "\n".join(lines)


def plain_reply(text: str) -> str:
    """The reply as plain text for summaries: body, then 'Asked: question (a / b)'."""
    body, ask = parse_ask(text)
    if ask is None:
        return body
    opts = f" ({' / '.join(ask.options)})" if ask.options else ""
    return f"{body}\nAsked: {ask.question}{opts}".strip()
