"""A chat's name comes from its agent, at the end of a first reply: `<chat-name>Fix the shuffle order</chat-name>`.

Until then a chat is listed by the start of its first prompt, which says little ("push all", "what's next"). It costs no
call of its own. A name the user gave is never replaced: only one that is still the start of the first prompt."""
from __future__ import annotations

import re
from collections.abc import Sequence
from typing import TYPE_CHECKING

from rat.pastes import headline, is_paste_label

if TYPE_CHECKING:
    from rat.store import SessionTurn

ASK_TURNS = 3  # a first message can be only "hi"; after this many turns the chat keeps what it has
MAX_CHARS = 48
HINT = (
    "[CHAT NAME: this chat has no name yet. End your reply with one line `<chat-name>…</chat-name>`: 3 to 6 plain English "
    "words for the job itself, not the words of the request. Leave it out while there is no job.]"
)

_TAG = re.compile(r"[ \t]*<\s*chat-name\s*>([^<\n]*)(?:<\s*/\s*chat-name\s*>)?[ \t]*", re.I)
_CUT = 45  # the shell saves 52 characters of the prompt and the web app about 7 words
_WORDS = 7


def _plain(text: str) -> str:
    text = re.sub(r"^\s*(?:\[[^\]\n]*\]\s*)+", "", text)  # the web app puts the repo and the area in front
    return " ".join(re.sub(r"[\W_]+", " ", text.casefold()).split())


def is_placeholder(name: str, first_prompt: str) -> bool:
    """Is `name` only the start of the first prompt, and not a name anybody chose?"""
    name = name.strip()
    if not name or is_paste_label(name) or name == "new chat":
        return True
    got = _plain(name)
    lines = [headline(first_prompt), *first_prompt.splitlines()]
    for line in filter(None, map(str.strip, lines)):
        whole, sentence = _plain(line), _plain(re.split(r"(?<=[.!?])\s", line)[0])
        if got in (whole, sentence) or whole.startswith(got) and (len(name) >= _CUT or len(name.split()) >= _WORDS):
            return True
    return False


def wanted(name: str, turns: Sequence[SessionTurn], prompt: str) -> bool:
    """Ask the agent for a name in this turn? Not in a run that is no listed chat: that has no name at all."""
    return bool(name) and len(turns) < ASK_TURNS and is_placeholder(name, turns[0].prompt if turns else prompt)


def add_hint(notes: str, name: str, turns: Sequence[SessionTurn], prompt: str) -> str:
    """`notes` for this turn, with the request for a name when the chat needs one. They stand before the user's request;
    the project instructions are no place for it, since those are compared with what the last turn sent."""
    return f"{notes.strip()}\n\n{HINT}".strip() if wanted(name, turns, prompt) else notes


def take(reply: str) -> tuple[str, str]:
    """(the reply without its name line, the name or "")."""
    if "chat-name" not in reply.lower():  # nearly every reply, and lists read many of them
        return reply, ""
    found = _TAG.findall(reply)
    if not found:
        return reply, ""
    name = " ".join(found[-1].replace("`", "").replace("*", "").split()).strip(" .\"'…")
    if len(name) > MAX_CHARS:
        name = name[:MAX_CHARS].rsplit(" ", 1)[0]
    return re.sub(r"\n{3,}", "\n\n", _TAG.sub("", reply)).strip(), name
