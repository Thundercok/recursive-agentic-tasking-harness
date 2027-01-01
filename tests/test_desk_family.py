"""A chat of the web app opens smaller chats, and the same web turn runs them and goes on with their results."""
from __future__ import annotations

import os
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import children, subchat
from rat import desk_turn as dt
from rat.config import WakeupConfig
from rat.store import SessionTurn, WorkspaceStore

LIMIT = "You've hit your 5-hour limit · resets 2am"


class Desk:
    """The web turn with a scripted agent: `say[chat]` gives what each turn of a chat does and answers."""

    def __init__(self, tmp: Path, monkeypatch) -> None:
        self.store = WorkspaceStore(WakeupConfig(state_dir=tmp / "state"))
        self.folder = (tmp / "app").resolve()
        self.folder.mkdir()
        self.store.record_project_visit(self.folder, self.store.load_state())
        self.ran: list = []
        self.events: list[tuple[str, dict]] = []
        self.on_turn = lambda request: "Done."

        class App:
            def __init__(app, engine) -> None:
                pass

            def execute(app, request, on_event):
                self.ran.append(request)
                on_event(SimpleNamespace(type="delta", data={"text": request.chat_id}))
                text = self.on_turn(request)
                bad = text == LIMIT
                self.store.append_turn(self.folder, SessionTurn.make("claude_code", request.prompt, text, "rejected" if bad else "verified"),
                                       chat_id=request.chat_id)
                out = SimpleNamespace(worktree_path=None, worktree_branch="", response_text=text,
                                      result=SimpleNamespace(diff="", exit_code=1 if bad else 0))
                return SimpleNamespace(native_result=out, payload={"outcome": {"response": text}})

        monkeypatch.setattr(dt, "RatApplication", App)

    def open(self, parent: str, *jobs: str) -> list[str]:
        return children.open_children(self.store, self.folder, parent, jobs, os.getpid())

    def send(self, prompt: str = "build the shop", chat: str = "c-top", **more) -> dict:
        return dt.run_turn(self.store, None, {"project": "app", "chatId": chat, "prompt": prompt, "agent": "claude", "model": "sonnet", **more},
                           lambda kind, data: self.events.append((kind, data)))

    def links(self) -> dict:
        return subchat.load_links(self.store, self.folder)


@pytest.fixture
def desk(tmp_path, monkeypatch) -> Desk:
    return Desk(tmp_path, monkeypatch)


def _opens_first(desk: Desk, *jobs: str, then=lambda request: "Part done."):
    """The chat opens `jobs` in its first turn and joins them in its second."""
    def on_turn(request):
        if request.chat_id != "c-top":
            return then(request)
        if request.prompt.startswith(children.WAKE_HEAD):
            return "All joined."
        desk.open("c-top", *jobs)
        return "Opened them."
    desk.on_turn = on_turn


def test_the_smaller_chats_run_in_order_and_the_chat_goes_on(desk):
    _opens_first(desk, "cart: build it", "search: build it")
    out = desk.send()
    kids = list(desk.links())[1:]
    assert [r.chat_id for r in desk.ran] == ["c-top", *kids, "c-top"]
    assert "2 done" in desk.ran[-1].prompt and "Part done." in desk.ran[-1].prompt
    assert out["outcome"]["response"] == "All joined." and out["chatId"] == "c-top"
    assert {(r.pinned_agent, r.model) for r in desk.ran} == {("claude", "sonnet")}
    steps = [d for k, d in desk.events if k == "family"]
    assert [(s["name"], s["wakes"], s["ended"], s["total"]) for s in steps] == [("cart", False, 0, 2), ("search", False, 1, 2), ("", True, 2, 2)]
    assert {d["text"] for k, d in desk.events if k == "delta"} == {"c-top"}  # the parts' words stay in their own chats


def test_without_smaller_chats_it_is_one_turn(desk):
    desk.send()
    assert len(desk.ran) == 1 and desk.links() == {}


def test_a_smaller_chat_may_open_its_own(desk):
    def part(request):
        if "Job: cart" in request.prompt:
            desk.open(request.chat_id, "tax: build it")
        return "Part done."
    _opens_first(desk, "cart: build it", then=part)
    desk.send()
    cart, tax = [c for c, link in desk.links().items() if link.get("parent")]
    assert [r.chat_id for r in desk.ran] == ["c-top", cart, tax, cart, "c-top"]


def test_a_part_that_asks_holds_the_rest_until_it_is_answered(desk):
    ask = "Which one?\n<ask>\nCard or cash?\n1. Card *\n2. Cash\n</ask>"
    _opens_first(desk, "pay: build it", then=lambda r: ask if r.prompt.startswith("[SUBCHAT]") else "Card it is.")
    desk.send()
    kid = next(c for c, link in desk.links().items() if link.get("parent"))
    assert [r.chat_id for r in desk.ran] == ["c-top", kid] and desk.links()[kid]["status"] == "asks"
    desk.send("1", chat=kid)
    assert [r.chat_id for r in desk.ran] == ["c-top", kid, kid, "c-top"]
    assert "Card it is." in desk.ran[-1].prompt


def test_out_of_turns_stops_the_family(desk):
    _opens_first(desk, "a: x", "b: y", "c: z", then=lambda r: LIMIT)
    desk.send()
    assert len(desk.ran) == 2  # not one refusal per part, and no wake-up that would be refused too
    assert "waiting" not in {link.get("status") for link in desk.links().values()}


def test_what_was_finished_before_the_stop_is_kept_in_the_chat(desk):
    _opens_first(desk, "a: x", "b: y", "c: z", then=lambda r: LIMIT if "Job: b" in r.prompt else "Part a works.")
    desk.send()
    last = desk.store.load_turns(desk.folder, chat_id="c-top")[-1]
    assert last.agent == subchat.SUBCHAT_AGENT and "Part a works." in last.response
    assert [r.chat_id for r in desk.ran].count("c-top") == 1


def test_closing_the_page_leaves_nothing_to_start_later(desk):
    def part(request):
        raise SystemExit(143)
    _opens_first(desk, "a: x", "b: y", then=part)
    with pytest.raises(SystemExit):
        desk.send()
    assert {link["status"] for link in desk.links().values() if link.get("parent")} == {"cancelled"}
    assert not children.finished_parents(desk.links())


def test_another_requests_chats_are_left_alone(desk):
    old = desk.open("c-other", "old: x")[0]
    _opens_first(desk, "a: x")
    desk.send()
    assert old not in [r.chat_id for r in desk.ran] and desk.links()[old]["status"] == "waiting"
