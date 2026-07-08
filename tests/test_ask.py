"""The "you decide" box: parse the agent's <ask> block, hide it, draw it."""
from __future__ import annotations

import re

from agent_p_core.ask import Ask, format_ask_box, hide_ask, parse_ask, plain_reply

_ANSI = re.compile(r"\x1b\[[0-9;]*m")


def test_block_with_options_and_recommended() -> None:
    text = "Kit check failed on the proxy.\n\n<ask>\nRestart Colima?\n1. Yes, run it *\n2. No, I'll do it\n</ask>"
    body, ask = parse_ask(text)
    assert body == "Kit check failed on the proxy."
    assert ask == Ask("Restart Colima?", ["Yes, run it", "No, I'll do it"], 0, True)


def test_recommended_word_and_bullets() -> None:
    _, ask = parse_ask("<ask>Pick one\n- A\n- B (recommended)\n</ask>")
    assert ask is not None and ask.options == ["A", "B"] and ask.recommended == 1


def test_block_without_options() -> None:
    body, ask = parse_ask("Done.\n<ask>Which GCP project?</ask>")
    assert body == "Done."
    assert ask == Ask("Which GCP project?", [], None, True)


def test_fallback_trailing_question() -> None:
    body, ask = parse_ask("Billing is off.\n\n- Link billing\n\nDo you want to **link billing** now?")
    assert body == "Billing is off.\n\n- Link billing"
    assert ask == Ask("Do you want to link billing now?", [], None, False)


def test_no_question_gives_none() -> None:
    body, ask = parse_ask("All 89 tests pass.")
    assert body == "All 89 tests pass." and ask is None


def test_unclosed_block() -> None:
    body, ask = parse_ask("Ok.\n<ask>\nGo?\n1. Yes\n2. No")
    assert body == "Ok." and ask is not None and ask.options == ["Yes", "No"]


def test_fallback_skips_code_fence() -> None:
    _, ask = parse_ask("Run this:\n```\nread -p 'continue?'\n```")
    assert ask is None


def test_many_options_kept() -> None:
    opts = "\n".join(f"{i}. opt{i}" for i in range(1, 7))
    _, ask = parse_ask(f"<ask>Which?\n{opts}\n</ask>")
    assert ask is not None and len(ask.options) == 6


def test_hide_across_chunks() -> None:
    a, state = hide_ask("Answer first.\n<ask>\nGo?", False)
    assert a == "Answer first." and state is True
    b, state = hide_ask("1. Yes\n2. No\n</ask>", state)
    assert b == "" and state is False
    c, state = hide_ask("tail", state)
    assert c == "tail"


def test_box_plain_text(monkeypatch) -> None:
    box = _ANSI.sub("", format_ask_box(Ask("Restart Colima?", ["Yes", "No"], 0, True), width=80))
    assert "YOU DECIDE" in box and "Restart Colima?" in box
    assert "1 Yes" in box and "recommended" in box and "2 No" in box
    assert "press 1–2" in box


def test_box_without_options_says_type() -> None:
    box = _ANSI.sub("", format_ask_box(Ask("Which project?", [], None, False), width=80))
    assert "type a reply" in box and "press" not in box


def test_plain_reply_for_summaries() -> None:
    assert plain_reply("Ok.\n<ask>Go?\n1. Yes\n2. No</ask>") == "Ok.\nAsked: Go? (Yes / No)"
    assert plain_reply("<ask>Go?</ask>").splitlines()[0] == "Asked: Go?"
