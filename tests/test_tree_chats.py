"""Every step of a /tree is a chat under the chat it was started in: listed, readable, and open to a question."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import subchat, tree as T
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.session import SessionManager
from tests.test_tree import Fake, leaf, plan

TOP = "c-top"


@pytest.fixture
def proj(tmp_path: Path) -> Path:
    p = (tmp_path / "p").resolve()
    p.mkdir()
    return p


@pytest.fixture
def engine(tmp_path: Path) -> WakeupEngine:
    return WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))


def _run(engine, proj: Path, fake: Fake, **kw) -> T.Tree:
    return T.run_tree(engine, proj, kw.pop("goal", "ship the notes app"), hooks=fake.hooks(), chat_id=kw.pop("chat_id", TOP), **kw)


def _family(engine, proj: Path) -> dict[str, tuple[str, str]]:
    """title -> (title of the chat above, state)"""
    links = subchat.load_links(engine.store, proj)
    name = lambda cid: engine.store.get_chat_title(proj, cid) if cid in links else cid  # noqa: E731
    return {name(cid): (name(link["parent"]), link["status"]) for cid, link in links.items()}


def _turns(engine, proj: Path, title: str):
    cid = next(c for c in subchat.load_links(engine.store, proj) if engine.store.get_chat_title(proj, c) == title)
    return engine.store.load_turns(proj, chat_id=cid)


def test_the_tree_and_its_steps_are_chats_under_the_one_it_was_started_in(engine, proj: Path) -> None:
    fake = Fake(planner=[plan(leaf("storage", "write storage.py", check="t1"),
                              leaf("ui", "the interface", children=[leaf("cli", "write cli.py", check="t2")]))])
    _run(engine, proj, fake, force_split=True)
    assert _family(engine, proj) == {
        "↳ tree: ship the notes app": (TOP, "done"),
        "↳ storage": ("↳ tree: ship the notes app", "done"),
        "↳ ui": ("↳ tree: ship the notes app", "done"),
        "↳ cli": ("↳ ui", "done"),
    }
    turn, = _turns(engine, proj, "↳ storage")
    assert turn.prompt == "write storage.py" and "worked on storage" in turn.response and "check passed: t1" in turn.response
    assert turn.verdict == "verified" and turn.tokens == 1000


def test_each_attempt_is_a_turn_and_a_failure_says_why(engine, proj: Path) -> None:
    fake = Fake(planner=[plan(leaf("part-a", check="t1"), leaf("part-b", deps=["part-a"], check="t2")),
                         '{"id": "part-a", "goal": "do a another way", "check": "t1", "files": [], "depends_on": []}'],
                checks={"t1": [False]})
    _run(engine, proj, fake, force_split=True)
    first, second = _turns(engine, proj, "↳ part-a")
    assert first.verdict == second.verdict == "rejected" and "FAILED tests/x.py::t" in first.response
    assert second.prompt == "do a another way"
    family = _family(engine, proj)
    assert family["↳ part-a"][1] == "failed" and family["↳ part-b"][1] == "skipped"


def test_the_chat_above_gets_the_result_and_the_direct_attempt_is_in_the_trees_own_chat(engine, proj: Path) -> None:
    _run(engine, proj, Fake())
    turn, = _turns(engine, proj, "↳ tree: ship the notes app")
    assert turn.prompt == "ship the notes app" and "worked on root" in turn.response
    card, = engine.store.load_turns(proj, chat_id=TOP)
    assert card.agent == subchat.SUBCHAT_AGENT and card.prompt == "/tree ship the notes app"
    assert "[SUBCHAT RESULT" in card.response


def test_a_resumed_tree_goes_on_in_the_same_chats(engine, proj: Path) -> None:
    fake = Fake(planner=[plan(leaf("part-a", check="t1"), leaf("part-b", deps=["part-a"], check="t2"))], cost=1.0)
    t = _run(engine, proj, fake, force_split=True, max_usd=2.0)
    assert t.status == "stopped" and _family(engine, proj)["↳ part-b"][1] == "cancelled"  # nothing runs it now
    before = set(subchat.load_links(engine.store, proj))
    T.run_tree(engine, proj, hooks=fake.hooks(), resume_id=t.id, max_usd=20.0)
    assert set(subchat.load_links(engine.store, proj)) == before
    assert _family(engine, proj)["↳ part-b"][1] == "done" and _family(engine, proj)["↳ tree: ship the notes app"][1] == "done"


def test_no_chat_no_chats_and_a_broken_store_does_not_stop_the_tree(engine, proj: Path, monkeypatch) -> None:
    assert _run(engine, proj, Fake(), chat_id="").status in ("done", "unverified")
    assert subchat.load_links(engine.store, proj) == {}

    def broken(*_a, **_k):
        raise OSError("disk full")

    monkeypatch.setattr(engine.store, "append_turn", broken)
    monkeypatch.setattr(engine.store, "ensure_chat", broken)
    assert _run(engine, proj, Fake()).status in ("done", "unverified")


def test_steps_are_not_run_or_waited_for_as_children_of_an_agent(engine, proj: Path) -> None:
    from rat import children

    _run(engine, proj, Fake(planner=[plan(leaf("part-a", check="t1"), leaf("part-b", check="t2"))]), force_split=True)
    links = subchat.load_links(engine.store, proj)
    assert not any(children.by_agent(link) for link in links.values())
    assert children.next_waiting(links) is None and not children.finished_parents(links)


def test_the_switcher_lists_them_and_says_which_one_works(engine, proj: Path) -> None:
    from rat.commands.pickers import chat_items

    seen: list[str] = []
    ctx = SimpleNamespace(cwd=proj, chat_id=TOP, sessions=SessionManager(engine.store), engine=engine,
                          runtime=SimpleNamespace(active_statuses=lambda: {}))
    fake = Fake(planner=[plan(leaf("storage", check="t1"), leaf("cli", deps=["storage"], check="t2"))])

    def look(ev: dict) -> None:
        if ev["kind"] == "node_start" and ev["node"] == "storage":
            seen.extend(row for _, row in chat_items(ctx))

    _run(engine, proj, fake, force_split=True, on_event=look)
    assert "working" in next(r for r in seen if "↳ storage" in r)
    assert "waits its turn" in next(r for r in seen if "↳ cli" in r)


def test_a_step_without_a_name_is_called_by_its_goal(engine, proj: Path) -> None:
    _run(engine, proj, Fake(planner=[plan(leaf("1", "read the pages", check="t1"), leaf("step-2", "write them", check="t2"))]),
         force_split=True)
    assert {"↳ read the pages", "↳ write them"} <= set(_family(engine, proj))


def test_asking_a_finished_step_changes_neither_its_state_nor_the_chats_above(engine, proj: Path) -> None:
    from rat.runtime import deliver_subchat_result

    _run(engine, proj, Fake(planner=[plan(leaf("storage", check="t1"), leaf("cli", check="t2"))]), force_split=True)
    links = subchat.load_links(engine.store, proj)
    step = next(c for c in links if engine.store.get_chat_title(proj, c) == "↳ storage")
    above = {c: len(engine.store.load_turns(proj, chat_id=c)) for c in (links[step]["parent"], TOP)}
    for ok in (True, False):
        out = SimpleNamespace(response_text="storage.py", result=SimpleNamespace(exit_code=0 if ok else 1))
        deliver_subchat_result(engine.store, proj, step, "storage", out, None, cancelled=not ok)
    assert subchat.load_links(engine.store, proj) == links
    assert {c: len(engine.store.load_turns(proj, chat_id=c)) for c in above} == above


def test_a_step_says_where_its_files_are_now_not_in_its_gone_worktree(engine, proj: Path) -> None:
    import subprocess

    def git(*a: str) -> None:
        subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *a], cwd=proj, check=True, capture_output=True)

    git("init", "-q", "-b", "main")
    (proj / "README.md").write_text("x")
    git("add", ".")
    git("commit", "-qm", "one")
    fake = Fake(planner=[plan(leaf("storage", files=["storage.py"]), leaf("cli", files=["cli.py"]))])

    def call(prompt, role, mode, meta):
        if role != "planner":
            made = Path(meta["workdir"]) / f"{meta['node_id']}.py"
            made.write_text("x = 1\n")
            return T.CallResult(text=f"Created [{made.name}](file://{made}).", ok=True, tokens=10, cost_usd=0.0)
        return fake.call(prompt, role, mode, meta)

    from rat import leaf_space

    hooks = T.Hooks(call=call, check=lambda *_a: T.CheckOutcome(True, 0, ""),
                    open_space=lambda leaf, done: leaf_space.open_space(proj, f"tree-x-{leaf.id}", files=leaf.files, finished=done))
    T.run_tree(engine, proj, "ship the notes app", hooks=hooks, chat_id=TOP, force_split=True)
    turn, = _turns(engine, proj, "↳ storage")
    assert ".rat_worktrees" not in turn.response and f"file://{proj}/storage.py" in turn.response
    assert "+x = 1" in turn.diff
