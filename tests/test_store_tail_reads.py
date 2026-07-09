"""The last turns of a chat are read from the end of its file, not by parsing every turn."""
from __future__ import annotations

from rat import store as store_mod
from rat.config import WakeupConfig
from rat.store import SessionTurn, WorkspaceStore


def _store(tmp_path):
    return WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))


def _fill(st, proj, n):
    for i in range(n):
        st.append_turn(proj, SessionTurn(f"2026-12-15T00:{i // 60:02d}:{i % 60:02d}", "claude", f"prompt {i}",
                                         "r" * 300, "ok", diff="+x\n" * 50), chat_id="c1")


def test_last_turns_match_a_full_read(tmp_path):
    st, proj = _store(tmp_path), tmp_path / "proj"
    proj.mkdir()
    _fill(st, proj, 300)
    full = st.load_turns(proj, "c1")
    for limit in (1, 2, 7, 299, 300, 1000):
        assert st.load_turns(proj, "c1", limit=limit) == full[-limit:]
    assert st.turn_count(proj, "c1") == 300
    assert st.first_turn(proj, "c1").prompt == "prompt 0"


def test_last_turn_skips_a_broken_tail_line(tmp_path):
    st, proj = _store(tmp_path), tmp_path / "proj"
    proj.mkdir()
    _fill(st, proj, 5)
    with st._chat_file(proj, "c1").open("a", encoding="utf-8") as fh:
        fh.write('{"timestamp": "half a line\n')
    assert st.load_turns(proj, "c1", limit=1)[0].prompt == "prompt 4"


def test_last_turn_does_not_parse_the_whole_chat(tmp_path, monkeypatch):
    st, proj = _store(tmp_path), tmp_path / "proj"
    proj.mkdir()
    _fill(st, proj, 500)
    calls = {"n": 0}
    real = store_mod.json.loads

    def counting(*a, **k):
        calls["n"] += 1
        return real(*a, **k)

    monkeypatch.setattr(store_mod.json, "loads", counting)
    st.load_turns(proj, "c1", limit=1)
    assert calls["n"] < 50
    calls["n"] = 0
    chats = st.list_chats(proj)
    assert [(c.chat_id, c.turns) for c in chats] == [("c1", 500)]
    assert calls["n"] < 50
