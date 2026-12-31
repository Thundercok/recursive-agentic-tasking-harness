"""What the web app says about a saved chat: who wrote a message, what it used, which files it made."""
from __future__ import annotations

import json
import os
from dataclasses import asdict
from pathlib import Path

from rat.children import wake_message
from rat.desk_chat import chat_page, made_files, only_asks_for_more, own_note
from rat.model_ladder import CONTINUE_PROMPT, escalation_prompt
from rat.prompting import CHECK_FIX_HEAD
from rat.store import SessionTurn
from rat.subchat import subchat_framing


def _turn(prompt: str = "do it", response: str = "ok", **kw) -> SessionTurn:
    return SessionTurn.make("agy-gemini", prompt, response, "verified", **kw)


def test_messages_that_rat_wrote_itself():
    moved = escalation_prompt("[_inbox] Format the report", "neon-low", "model asked: three large files")
    assert own_note(moved) == ("Moved to a stronger model", "three large files")
    assert own_note(CONTINUE_PROMPT) == ("Reached its token limit and went on", "")
    assert own_note(f"[p] {CHECK_FIX_HEAD} Fix the cause")[0].startswith("The project check failed")
    links = {"a": {"parent": "p", "by": "agent", "status": "done", "task": "circle: Create circle.py", "card": "x"}}
    assert own_note(f"[p] {wake_message(links, 'p')}") == ("Its smaller chats have ended: 1 done", "")
    assert own_note(subchat_framing("circle: Create circle.py")) == ("Job from the chat above: circle", "circle: Create circle.py")
    assert own_note("Continue with the report") is None and own_note("[p] Fix the test") is None


def test_a_reply_that_only_asks_for_a_stronger_model():
    assert only_asks_for_more(_turn(response="ESCALATE: three large files"))
    assert not only_asks_for_more(_turn(response="The word ESCALATE: is in the docs"))
    assert not only_asks_for_more(_turn(response="Done."))


def test_a_run_without_an_answer_counts_too(tmp_path: Path):
    def total(*turns: SessionTurn) -> int | None:
        fp = tmp_path / "chat.jsonl"
        fp.write_text("".join(json.dumps(asdict(t)) + "\n" for t in turns), encoding="utf-8")
        page = chat_page(fp)
        assert page is not None
        return page.tokens

    assert total(_turn(tokens=6_788), _turn(response="", tokens=128_064)) == 134_852
    assert total(_turn()) is None


def test_the_files_a_chat_made(tmp_path: Path):
    made, old, code = tmp_path / "báo cáo.docx", tmp_path / "source.docx", tmp_path / "a.md"
    for f in (made, old, code):
        f.write_text("x")
    os.utime(old, (1, 1))
    turns = [
        _turn(response=f"Made [the report](file://{str(made).replace(' ', '%20')}) from `source.docx`, see gone.pdf"),
        _turn(response="Changed `a.md`", diff="--- a/a.md\n+++ b/a.md\n@@ -1 +1 @@\n+x\n"),
    ]
    assert [f["name"] for f in made_files(turns, tmp_path)] == ["báo cáo.docx"]
    assert made_files([], tmp_path) == []
