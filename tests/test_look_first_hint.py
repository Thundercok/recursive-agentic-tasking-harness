"""An agent that changes a document is asked to look at its pages before it says the document is done."""
from __future__ import annotations

from pathlib import Path

import pytest

from rat import subchat, turn_context as tcx
from rat.config import WakeupConfig
from rat.health import evaluate_chat_health
from rat.outcomes import RouteDecision
from rat.prompting import look_first_hint
from rat.store import SessionTurn, WorkspaceStore
from rat.warm_pool import WarmProcessPool

HINT = ("[DOCUMENTS: before you say a document is done, render it to an image and look at every page you changed. "
        "If you cannot, say so in the first line of the reply.]")


@pytest.mark.parametrize("prompt", [
    "add page numbers to report.docx", "fix old.doc", "shorten slides.pptx", "sort costs.xlsx by date", "split scan.pdf",
    "format REPORT.DOCX.", "format '/Users/me/My Report (v3).docx' like the sample", "merge a.pdf, then stop",
])
def test_a_prompt_that_names_a_document_gets_the_hint(prompt: str) -> None:
    assert look_first_hint(prompt) == HINT


@pytest.mark.parametrize("prompt", ["fix rat/engine.py", "crop logo.png", "", "document the parser", "fix build.doc.py", "read x.docxml"])
def test_other_prompts_do_not(prompt: str) -> None:
    assert look_first_hint(prompt) == ""


@pytest.fixture
def ask(tmp_path: Path, monkeypatch):
    """What a turn of chat "c" on Claude sends for a prompt."""
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setenv("RAT_NO_SKILLS", "1")
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = tmp_path / "proj"
    proj.mkdir()
    (proj / "CLAUDE.md").write_text("Always use tabs.\n")
    state = store.load_state()

    def send(prompt: str, mode: str = "build", lean: bool = False, conv: str = "") -> tcx.TurnContext:
        turns = [SessionTurn.make("claude", "q", "a", "verified")] if conv else []
        if conv:
            store.set_conversation_id(proj, "claude", conv, state, chat_id="c")
        return tcx.prepare_turn_context(
            store, WarmProcessPool(), proj, "c", state, "p:c", prompt, mode, RouteDecision("claude", "t", ()), turns, turns,
            subchat.profile_for(store, proj, "c"), evaluate_chat_health(turns, 180_000), lean=lean, eff_bypass=False,
            ladder_plan=None, role="primary")

    return send


def test_only_a_build_turn_that_is_not_lean_is_told(ask) -> None:
    assert ask("fix report.docx").full_prompt.count(HINT) == 1
    assert HINT not in ask("fix report.docx", mode="plan").full_prompt
    assert HINT not in ask("fix report.docx", lean=True).full_prompt
    assert HINT not in ask("fix the parser").full_prompt


def test_the_hint_does_not_make_a_resumed_thread_send_the_project_instructions_again(ask) -> None:
    """They are left out while they are the same as before; the hint comes and goes with the prompt."""
    plain, named = ask("fix the parser", conv="t-1"), ask("fix report.docx", conv="t-1")
    assert HINT in named.full_prompt and named.proj_instructions == plain.proj_instructions
