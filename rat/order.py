"""A go-on order: "go on until done, max 300k". RAT goes on with the same request by itself, inside limits the user saw.

Everything about it that is only text: reading an order, sorting the question a reply ends with, finding the request it
is about, and every sentence RAT sends for it. RAT never answers a question in the user's name, so no text here says
"yes" or "I". The turn graph (`flow`, `turn_flow`) does the going on."""
from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

from rat.ask import Ask, parse_ask

if TYPE_CHECKING:
    from rat.store import SessionTurn

MAX_GO_ONS = 3
DEFAULT_MAX = 300_000


@dataclass(frozen=True)
class Order:
    finish: str  # "done", or the user's own finish line
    max_tokens: int
    extra: str = ""  # everything after the first line: attached files


_ORDER_RE = re.compile(
    r"go on until\s+(?P<finish>\S.*?)(?:,\s*max\s+(?P<max>\d+(?:\.\d+)?)\s*(?P<unit>[km])?)?(?:\s*\(step \d+\))?\s*", re.I)


def parse_order(text: str) -> Order | None:
    """The order in the first line of `text`, or None."""
    first, _, rest = (text or "").strip().partition("\n")
    m = _ORDER_RE.fullmatch(first)
    if m is None:
        return None
    limit = DEFAULT_MAX
    if m["max"]:
        number, unit = float(m["max"]), (m["unit"] or "").lower()
        if not unit and number < 10_000:  # "max 300" is 300k
            unit = "k"
        limit = round(number * {"": 1, "k": 1_000, "m": 1_000_000}[unit])
    return Order(m["finish"], limit, rest.strip())


def order_line(order: Order | None = None, step: int = 0) -> str:
    """The order as the user would type it; what the prompt gets, and what is saved for each step."""
    order = order or Order("done", DEFAULT_MAX)
    n = order.max_tokens
    limit = f"{n // 1_000}k" if n % 1_000 == 0 else f"{n / 1_000}k"
    return f"go on until {order.finish}, max {limit}" + (f" (step {step})" if step else "")


# ── the question a reply ends with ──────────────────────────────────────────

def _words(text: str) -> re.Pattern[str]:
    """Any of the words between the bars; a `*` at the end stands for the rest of a word."""
    def one(word: str) -> str:
        end = "" if word.endswith(("*", ",")) else r"(?!\w)"
        return r"(?<!\w)" + re.escape(word.rstrip("*")) + end

    return re.compile("|".join(one(w.strip()) for w in text.split("|")), re.I)


# Only the user knows it or can do it.
_YOU = _words("i'll|i will|i've|i have|i did|i'm|myself|done,|tell me|did you|have you|do you have|are you|can you|"
              "could you|once you|when you|after you|grant*|tôi sẽ|tôi đã|bạn đã|bạn có")
# It cannot be taken back, leaves this computer, or costs something.
_YES = _words("push*|merge*|delet*|remov*|drop*|tag|tags|release*|publish*|deploy*|force*|reset*|clean*|archiv*|send|sent|"
              "email*|post|pay|buy|paid|spend|cost*|install*|uninstall*|pr|prs|kill*|restart*|reboot*|commit*|flash*|sudo|password|"
              "token|key|login|sign|đẩy|gộp|xoá|xóa|cài|gửi|mua|khởi động lại")
_MONEY = re.compile(r"\$\d")
_STOP = _words("no|not yet|stop|leave|pause|skip|wait|keep|later|nothing|done|không|dừng|để sau")
_NEXT = _words("what next|what's next|what should i do next|anything else|làm gì tiếp|tiếp theo")
_NEXT_STEP = re.compile(r"(?:^|\b(?:what|which)\b.*)\bnext step", re.I)  # not "Proceed with the next step?"


def is_whats_next(ask: Ask) -> bool:
    question = _straight(ask.question).strip()
    return bool(_NEXT.search(question) or _NEXT_STEP.search(question))


def kind_of(ask: Ask) -> Literal["go", "yes", "you", "stop", "open"]:
    """What the marked pick is: a safe step ("go"), one that needs the user's yes, one that only the user can answer,
    a stop, or nothing marked ("open")."""
    if not ask.options or ask.recommended is None:
        return "open"
    pick = _straight(ask.options[ask.recommended])
    both = f"{_straight(ask.question)}\n{pick}"
    if _YOU.search(both):
        return "you"
    if _YES.search(both) or _MONEY.search(both):
        return "yes"
    return "stop" if _STOP.match(pick) else "go"


def offers_order(ask: Ask | None) -> bool:
    """May the user start an order at this question? RAT's own questions are not about the request."""
    return ask is not None and ask.from_agent and kind_of(ask) == "go"


def was_offered(prompt: str, last_reply: str) -> bool:
    """Is `prompt` one of the options in the last reply's <ask> block, ignoring case, spacing and markup?"""
    if "ask" not in (last_reply or "").lower():
        return False
    _, ask = parse_ask(last_reply)
    want = _norm(prompt)
    return bool(want and ask is not None and any(_norm(opt) == want for opt in ask.options))


def _straight(text: str) -> str:
    return text.replace("’", "'")


def _norm(text: str) -> str:
    return " ".join(re.sub(r"[*`]|__", "", text).split()).casefold()


# ── the request it is about ─────────────────────────────────────────────────

_GO_AHEADS = frozenset({"ok", "okay", "yes", "y", "go", "go on", "go ahead", "next", "continue", "cont", "do it", "sure",
                        "proceed", "ok go on", "keep going", "u do it", "you do it", "tiếp", "tiếp tục", "tiếp đi",
                        "làm đi", "làm luôn", "làm luôn đi", "làm tiếp", "làm tiếp đi", "sửa đi", "đồng ý", "duyệt", "1"})


def is_rats_own(prompt: str) -> bool:
    """Did RAT write this prompt itself, to go on with the task it is on?"""
    from rat.children import WAKE_HEAD
    from rat.model_ladder import CONTINUE_PROMPT, is_escalated
    from rat.prompting import CHECK_FIX_HEAD, RULE_FIX_HEAD, add_test_prompt

    return prompt.startswith((CHECK_FIX_HEAD, RULE_FIX_HEAD, CONTINUE_PROMPT, WAKE_HEAD, add_test_prompt())) or is_escalated(prompt)


def goal_of(turns: Sequence[SessionTurn]) -> str:
    """The last request the user typed, found by walking back over picks and go-aheads; "" when there is none.
    A pick at "what next?" is a request of its own."""
    return _goal_at(turns)[0]


def _goal_at(turns: Sequence[SessionTurn]) -> tuple[str, int]:
    """`goal_of`, and how many turns came before that request."""
    if not turns:
        return "", 0
    _, ask = parse_ask(turns[-1].response)
    if ask is not None and is_whats_next(ask) and kind_of(ask) == "go":
        return ask.options[ask.recommended], len(turns)
    for n in range(len(turns) - 1, -1, -1):
        prompt = turns[n].prompt.strip()
        if not prompt or parse_order(prompt) or is_rats_own(prompt) or _norm(prompt).rstrip(".!") in _GO_AHEADS:
            continue
        before = turns[n - 1].response if n else ""
        if was_offered(prompt, before):
            _, ask = parse_ask(before)
            if ask is None or not is_whats_next(ask):
                continue
        return prompt, n
    return "", 0


# ── what RAT sends ──────────────────────────────────────────────────────────

def _goes_on(text: str) -> bool:
    return is_rats_own(text) or _norm(text).rstrip(".!") in _GO_AHEADS


def has_climbed(prompt: str, turns: Sequence[SessionTurn]) -> bool:
    """Is `prompt` about a task that already moved up to a stronger model?"""
    from rat.model_ladder import is_escalated

    text = prompt.strip()
    return is_escalated(text) or (_goes_on(text) and any(is_escalated(t.prompt) for t in turns[_goal_at(turns)[1]:]))


def size_of(prompt: str, turns: Sequence[SessionTurn]) -> str:
    """The tier of the work a prompt stands for. "Continue" or "làm đi" is as big as the request it goes on with: sized
    by its own words, the second half of a big task got a small task's cap and was cut again. A task the cheap model could not
    do is big, whatever its words say."""
    from rat.resource_policy import classify_task

    text = prompt.strip()
    if has_climbed(text, turns):
        return "complex"
    if _goes_on(text):
        text = goal_of(turns) or text
    return classify_task(text).tier if text else "routine"


def order_text(goal: str, order: Order) -> str:
    text = (
        f"You have an order. Goal: {goal}. It is finished when: {order.finish}.\n"
        "Take the next steps yourself, without asking, as long as they serve this goal and only read, edit or test files "
        "of this project. Ask only when a step needs the user's yes (push, commit, merge, delete, install, restart, send, "
        "spend), when only the user can know or do it, or when the choice changes what the user will see.\n"
        "Put new ideas in one line after the result and do not start them. When nothing is left, give the result and ask "
        "nothing."
    )
    return f"{text}\n\n{order.extra}" if order.extra else text


def go_on_text(goal: str, order: Order) -> str:
    return (
        "The order already covers safe steps. If your own pick only reads, edits or tests this project and serves the "
        "goal, do it now. If it needs the user's yes, or only the user can know it, ask again and do nothing else.\n"
        f"Goal: {goal}. Finished when: {order.finish}."
    )
