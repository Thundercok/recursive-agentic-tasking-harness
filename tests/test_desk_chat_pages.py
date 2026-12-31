"""A long chat in the Web Desk (GET /api/rat/chat, rat/desk/chat_cli.get_rat_chat).

The Desk read the last 40 turns and said nothing of the rest; its message ids were places in that window
("<chat>-u-0" was whatever turn came 40th from the end), so they moved as the chat grew; and its token total
summed those 40 turns, though the client shows it as every run of the chat. Now the answer carries the whole
chat's turn count and token total, ids are each turn's place in the whole chat, and `before` reads an older page.
"""
from __future__ import annotations

import json
from pathlib import Path

from rat.config import load_config
from rat.desk_chat import chat_page
from rat.store import SessionTurn, WorkspaceStore
from tests.desk_call import desk_json

CHAT = "chat_cli.get_rat_chat"


def _turn(i: int, **kw) -> SessionTurn:
    base = dict(timestamp=f"2026-12-30T10:{i // 60:02d}:{i % 60:02d}+00:00", agent="claude", prompt=f"step {i}",
                response=f"answer {i}", verdict="verified", tokens=100 + i)
    base.update(kw)
    return SessionTurn(**base)


def _chat(tmp_path: Path, monkeypatch, n: int) -> tuple[Path, Path, WorkspaceStore]:
    state, proj = tmp_path / "state", tmp_path / "proj"
    proj.mkdir()
    monkeypatch.setenv("RAT_STATE_DIR", str(state))
    store = WorkspaceStore(load_config())
    st = store.load_state()
    st.recent_projects = [str(proj)]
    store.save_state(st)
    store.ensure_chat(proj, "c", "step 0")
    for i in range(n):
        store.append_turn(proj, _turn(i), chat_id="c")
    return state, proj, store


def _get(state: Path, proj: Path, **extra) -> dict:
    return desk_json(CHAT, {"project": str(proj), "chatId": "c", **extra}, state=state)


def test_the_answer_counts_the_whole_chat(tmp_path: Path, monkeypatch):
    state, proj, _ = _chat(tmp_path, monkeypatch, 100)
    got = _get(state, proj)
    assert got["turnCount"] == 100 and got["firstTurn"] == 60
    assert got["tokens"] == sum(100 + i for i in range(100))  # every run, not the 40 shown
    assert len(got["messages"]) == 80


def test_ids_are_places_in_the_whole_chat_and_stay_as_it_grows(tmp_path: Path, monkeypatch):
    state, proj, store = _chat(tmp_path, monkeypatch, 50)
    first = _get(state, proj)
    assert first["messages"][0]["id"] == "c-u-10" and first["messages"][0]["content"] == "step 10"
    before = {m["id"]: m["content"] for m in first["messages"]}
    store.append_turn(proj, _turn(50), chat_id="c")
    after = {m["id"]: m["content"] for m in _get(state, proj)["messages"]}
    assert all(after[k] == v for k, v in before.items() if k in after)
    assert after["c-u-50"] == "step 50" and after["c-a-49"] == "answer 49"


def test_before_reads_the_older_page(tmp_path: Path, monkeypatch):
    state, proj, _ = _chat(tmp_path, monkeypatch, 100)
    older = _get(state, proj, before=60)
    assert older["firstTurn"] == 20 and older["turnCount"] == 100
    assert [m["id"] for m in older["messages"]][:2] == ["c-u-20", "c-a-20"]
    assert older["messages"][-1]["id"] == "c-a-59"
    oldest = _get(state, proj, before=20)
    assert oldest["firstTurn"] == 0 and len(oldest["messages"]) == 40 and oldest["messages"][0]["id"] == "c-u-0"
    assert _get(state, proj, before=0)["messages"] == []


def test_a_short_chat_reads_as_before(tmp_path: Path, monkeypatch):
    state, proj, _ = _chat(tmp_path, monkeypatch, 3)
    got = _get(state, proj)
    assert [m["id"] for m in got["messages"]] == ["c-u-0", "c-a-0", "c-u-1", "c-a-1", "c-u-2", "c-a-2"]
    assert got["turnCount"] == 3 and got["firstTurn"] == 0 and got["tokens"] == 303


def test_the_token_total_reads_only_each_turns_own_count(tmp_path: Path, monkeypatch):
    """Text that looks like the key, in a prompt, answer or diff, or a nested breakdown, is not counted."""
    state, proj, store = _chat(tmp_path, monkeypatch, 0)
    store.append_turn(proj, _turn(0, prompt='say "tokens": 999', response='{"tokens": 5}', diff='+"tokens": 7\n',
                                  tokens=None, breakdown={"tokens": 50, "total": 60}), chat_id="c")
    store.append_turn(proj, _turn(1, prompt='\\"tokens": 3', tokens=11), chat_id="c")
    fp = store._chat_file(proj, "c")
    page = chat_page(fp)
    assert page is not None and page.total == 2 and page.tokens == 11
    parsed = [json.loads(ln) for ln in fp.read_text(encoding="utf-8").splitlines()]
    assert page.tokens == sum(d["tokens"] or 0 for d in parsed)
