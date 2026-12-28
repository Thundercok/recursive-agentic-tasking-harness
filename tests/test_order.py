"""rat.order: reading an order, sorting a question, finding the goal. Pure text, no model."""
from __future__ import annotations

import re

import pytest

from rat.ask import Ask
from rat.automode import resolve_mode
from rat.context_controller import assess_topic_shift
from rat.model_ladder import CONTINUE_PROMPT, escalation_prompt
from rat.order import (
    Order,
    go_on_text,
    goal_of,
    is_whats_next,
    kind_of,
    offers_order,
    order_line,
    order_text,
    parse_order,
)
from rat.prompting import CHECK_FIX_HEAD, RULE_FIX_HEAD, add_test_prompt
from rat.store import SessionTurn


@pytest.mark.parametrize("text, want", [
    ("go on until done, max 300k", Order("done", 300_000)),
    ("Go on until done", Order("done", 300_000)),
    ("go on until /quota shows the reset time, max 200k", Order("/quota shows the reset time", 200_000)),
    ("go on until done, max 1.5m", Order("done", 1_500_000)),
    ("go on until done, max 300", Order("done", 300_000)),
    ("go on until done, max 250000", Order("done", 250_000)),
    ("go on until done, max 300k (step 2)", Order("done", 300_000)),
    ("go on until a, b and c work, max 90k", Order("a, b and c work", 90_000)),
    ("go on until a.py is clean, max 200k\n\nAttached files:\n--- File: a.py",
     Order("a.py is clean", 200_000, "Attached files:\n--- File: a.py")),
    ("go on", None), ("go on until", None), ("please go on until done", None), ("", None),
    ("fix it\ngo on until done", None),
])
def test_parse_order(text, want):
    assert parse_order(text) == want


@pytest.mark.parametrize("order, step", [
    (Order("x works", 200_000), 2), (Order("done", 300_000), 0), (Order("done", 1_234_567), 1), (Order("done", 1_500), 0),
])
def test_an_order_line_reads_back(order, step):
    assert parse_order(order_line(order, step)) == order


def test_the_default_order_line():
    assert order_line() == "go on until done, max 300k"
    assert order_line(step=2) == "go on until done, max 300k (step 2)"


def _ask(question: str, pick: str | None) -> Ask:
    return Ask(question, [pick or "Blue", "Something else"], None if pick is None else 0)


@pytest.mark.parametrize("question, pick, want", [
    ("Build it as planned?", "Yes, build it", "go"),
    ("Push the 3 commits?", "Yes, push them", "yes"),
    ("Did you enable Full Disk Access?", "Yes, I did it and it still fails", "you"),
    ("Refactor the parser too?", "No, leave it", "stop"),
    ("Which name do you like?", None, "open"),
    ("Now remove the old helper?", "Yes", "yes"),
    ("Buy the plan?", "Yes, $20 a month", "yes"),
    ("Is the board back?", "Yes, I’ve rebooted it", "you"),
    ("Check fastboot now?", "Yes, run adb reboot bootloader", "yes"),
    ("Đẩy lên GitHub?", "Có", "yes"),
    ("Sửa tiếp phần còn lại?", "Có, sửa tiếp", "go"),
    ("Làm luôn?", "Để sau", "stop"),
    ("Bạn đã bật quyền chưa?", "Rồi", "you"),
    ("Show the monkey in the design?", "Yes, show it", "go"),  # "key" and "sign" only as whole words
    ("Add the notes page?", "Add it", "go"),  # "no" is not the start of "notes"
])
def test_kind_of(question, pick, want):
    assert kind_of(_ask(question, pick)) == want
    assert offers_order(_ask(question, pick)) is (want == "go")


def test_no_question_offers_no_order():
    assert not offers_order(None)
    assert kind_of(Ask("Shall I?", [], None)) == "open"


@pytest.mark.parametrize("question, want", [
    ("What next?", True), ("What’s next?", True), ("What should I do next?", True), ("Anything else?", True),
    ("Làm gì tiếp?", True), ("Build it as planned?", False), ("Next step?", True), ("Which next step?", True),
    ("What is the next step?", True), ("Proceed with the next step?", False), ("Do the next step?", False),
])
def test_is_whats_next(question, want):
    assert is_whats_next(Ask(question)) is want


# ── the goal ────────────────────────────────────────────────────────────────

BUILD = "Planned.\n<ask>\nBuild it as planned?\n1. Yes, build it *\n2. Change the plan\n</ask>"
NEXT = "Done.\n<ask>\nWhat next?\n1. Add a dark theme *\n2. Push it\n</ask>"


def _turns(*pairs: tuple[str, str]) -> list[SessionTurn]:
    return [SessionTurn.make("claude", p, r, "verified") for p, r in pairs]


def test_the_goal_is_the_last_typed_request():
    assert goal_of(_turns(
        ("old request", "ok"), ("add a --json flag", BUILD), ("Yes, build it", "half done"), ("OK.", "more"),
        (f"{CHECK_FIX_HEAD}\npytest: 1 failed", "fixed"), (f"{RULE_FIX_HEAD} Change these", "fixed"),
        (add_test_prompt(), "added"), (CONTINUE_PROMPT, "went on"),
        (escalation_prompt("add a --json flag", "haiku", "stuck"), "better"),
        ("go on until done, max 300k", "step"), ("go on until done, max 300k (step 1)", BUILD),
    )) == "add a --json flag"


@pytest.mark.parametrize("text", ["làm đi", "Làm luôn", "làm tiếp", "tiếp tục", "sửa đi", "đồng ý", "duyệt", "u do it", "you do it",
                                  "ok go on", "keep going"])
def test_a_go_ahead_in_the_users_own_words_is_not_the_goal(text):
    assert goal_of(_turns(("add a --json flag", BUILD), (text, "half done"))) == "add a --json flag"


def test_a_pick_at_what_next_is_the_goal():
    turns = _turns(("add a flag", NEXT), ("Add a dark theme", BUILD), ("yes, build  it", BUILD))
    assert goal_of(turns) == "Add a dark theme"


def test_the_marked_pick_of_an_open_what_next_is_the_goal():
    assert goal_of(_turns(("add a flag", NEXT))) == "Add a dark theme"
    push = NEXT.replace("Add a dark theme *", "Add a dark theme").replace("Push it", "Push it *")
    assert goal_of(_turns(("add a flag", push))) == "add a flag"  # that pick needs the user's yes


def test_no_turns_no_goal():
    assert goal_of([]) == "" and goal_of(_turns(("ok", "fine"), ("go on until done", "x"))) == ""


# ── what RAT sends ──────────────────────────────────────────────────────────

def test_no_text_speaks_for_the_user():
    for text in (order_text("add a flag", Order("done", 1)), go_on_text("add a flag", Order("done", 1))):
        assert not text.startswith("Yes") and not re.search(r"\bI\b", text)
        assert "add a flag" in text and "done" in text


def test_attached_files_go_along_once():
    order = Order("done", 1, "Attached files:\nX")
    assert order_text("g", order).endswith("\n\nAttached files:\nX") and "Attached" not in go_on_text("g", order)


def test_an_order_is_always_a_build_turn():
    assert resolve_mode("go on until the plan is written", "auto") == "build"
    assert resolve_mode("go on until the plan is written", "plan") == "plan"
    assert resolve_mode("go on until it works?", "auto") == "build"


def test_an_order_is_no_topic_shift():
    turns = _turns(*[(f"check retries in billing_router.py {i}", "billing retries fixed") for i in range(3)])
    prompt = "kubernetes helm chart for prometheus alerting is deployed"
    assert assess_topic_shift(prompt, turns).shifted
    assert not assess_topic_shift(f"go on until {prompt}", turns).shifted
