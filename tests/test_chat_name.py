"""The agent names a chat in its first reply; a name the user gave stays."""
from __future__ import annotations

import pytest

from rat import chat_name as cn
from rat.ask import hide_ask, parse_ask
from rat.store import SessionTurn


def _turn(prompt: str) -> SessionTurn:
    return SessionTurn.make("claude", prompt, "ok", "verified")


def test_the_name_is_taken_out_of_the_reply():
    assert cn.take("Done.\n\n<chat-name>Fix the shuffle order</chat-name>") == ("Done.", "Fix the shuffle order")
    assert cn.take("Done.") == ("Done.", "")
    assert cn.take("Done.\n`<chat-name>` **Fix it**.")[1] == "Fix it"  # a model that forgets the end of the tag


def test_a_long_name_is_cut_between_words():
    name = cn.take("<chat-name>" + "word " * 30 + "</chat-name>")[1]
    assert len(name) <= cn.MAX_CHARS and name.endswith("word")


def test_a_question_after_the_name_line_still_asks():
    reply = "Ready.\n<ask>\nDeploy now?\n1. Yes *\n2. No\n</ask>\n<chat-name>Deploy the site</chat-name>"
    body, name = cn.take(reply)
    assert name == "Deploy the site"
    assert parse_ask(body)[1].question == "Deploy now?"


def test_the_terminal_does_not_show_the_line_while_it_streams():
    assert hide_ask("Done.\n<chat-name>Deploy the site</chat-name>") == ("Done.", False)


@pytest.mark.parametrize(("name", "prompt"), [
    ("", "push all"),
    ("push all", "push all"),
    ("[pasted · 4 lines]", "<pasted id=1>\nx\n</pasted>"),
    ("okay i am suck of havign to manually approve every m", "okay i am suck of havign to manually approve every model changes"),
    ("Make this app hold back when it", "[beauty] context\nMake this app hold back when it is not sure. Follow the docs."),
    ("Fix login", "Fix login. Then add a test."),
    ("[Demo] add a second demo", "[embodied-crossmodal-perception] [Demo] add a second demo"),  # from the web app
    ("[Demo] add", "[app] [Demo] add"),
])
def test_the_start_of_the_prompt_is_not_a_name(name, prompt):
    assert cn.is_placeholder(name, prompt)


@pytest.mark.parametrize("name", ["Zalo", "okay", "My release chat", "↳ circle area", "handoff: push all"])
def test_a_chosen_name_is_kept(name):
    assert not cn.is_placeholder(name, "okay imma gonna need zalo on this, push all")


def test_only_the_first_turns_ask():
    assert cn.wanted("hi", [], "hi")
    assert cn.wanted("hi", [_turn("hi")], "fix the player")
    assert not cn.wanted("hi", [_turn("hi")] * cn.ASK_TURNS, "fix the player")
    assert not cn.wanted("Fix the player", [_turn("hi")], "go on")
    assert not cn.wanted("", [], "a run that is no listed chat")


@pytest.fixture
def shell(tmp_path, monkeypatch):
    """An engine whose agent answers with `reply`, and the prompts it was sent."""
    from rat.adapters.base import AgentResult
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.outcomes import RouteDecision, TurnOutcome
    from rat.verifier import VerificationReport

    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setenv("RAT_LADDER", "off")
    project = tmp_path / "proj"
    project.mkdir()
    engine = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sent: list[str] = []
    replies = ["Done.\n\n<chat-name>Fix the shuffle order</chat-name>"]

    def once(agent, prompt, workdir, *a, **k):
        sent.append(prompt)
        reply = replies[min(len(sent), len(replies)) - 1]
        return TurnOutcome("t", AgentResult(reply, "", 0, "", tokens=5, agent_name=agent), VerificationReport("verified"),
                           tmp_path / "raw", reply)

    monkeypatch.setattr(engine, "execute_once", once)
    monkeypatch.setattr(engine, "choose_agent", lambda **k: RouteDecision("claude", "test", ()))

    def say(prompt):
        engine.store.ensure_chat(project, "c-1", prompt)
        return engine.execute_chat_turn(prompt, project, "c-1", engine.store.load_state(), pinned_agent="claude")

    return engine.store, project, say, sent, replies


def test_a_new_chat_is_named_by_its_first_reply_and_asked_once(shell):
    store, project, say, sent, _ = shell
    out = say("okay the shuffle sucks so hard")
    assert out.response_text == "Done."
    assert store.saved_title(project, "c-1") == "Fix the shuffle order"
    assert store.load_turns(project, chat_id="c-1")[-1].response == "Done."
    say("go on")
    assert cn.HINT in sent[0] and cn.HINT not in sent[1]
    assert sent[0].endswith("okay the shuffle sucks so hard")  # what the user asks stays last


def test_a_name_the_user_gives_meanwhile_wins(shell):
    store, project, say, sent, _ = shell
    store.ensure_chat(project, "c-1", "okay the shuffle sucks so hard")
    store.rename_chat(project, "c-1", "Shuffle")
    say("okay the shuffle sucks so hard")
    assert store.saved_title(project, "c-1") == "Shuffle"
    assert cn.HINT not in sent[0]


def test_a_reply_without_a_name_changes_nothing(shell):
    store, project, say, _, replies = shell
    replies[:] = ["Hello."]
    assert say("hi").response_text == "Hello."
    assert store.saved_title(project, "c-1") == "hi"
