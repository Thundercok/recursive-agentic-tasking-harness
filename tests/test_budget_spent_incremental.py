"""A chat's spent tokens are summed from the turns added since the last sum, not from every turn each time."""
from __future__ import annotations

from rat import budget_guard
from rat import store as store_mod
from rat.config import WakeupConfig
from rat.store import SessionTurn, WorkspaceStore


def _store(tmp_path):
    getattr(budget_guard, "_SPENT", {}).clear()
    proj = tmp_path / "proj"
    proj.mkdir()
    return WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state")), proj


def _turn(i, tokens=100):
    return SessionTurn(f"2026-12-15T01:{i // 60:02d}:{i % 60:02d}", "claude", f"p{i}", "r", "ok", tokens=tokens)


def _full(st, proj):
    return sum(t.tokens for t in st.load_turns(proj, "c1"))


def test_spent_matches_a_full_sum_as_the_chat_grows(tmp_path):
    st, proj = _store(tmp_path)
    assert budget_guard.chat_spent_tokens(st, proj, "c1") == 0
    for i in range(30):
        st.append_turn(proj, _turn(i, tokens=10 + i), chat_id="c1")
        assert budget_guard.chat_spent_tokens(st, proj, "c1") == _full(st, proj)


def test_each_check_parses_only_new_turns(tmp_path, monkeypatch):
    st, proj = _store(tmp_path)
    for i in range(200):
        st.append_turn(proj, _turn(i), chat_id="c1")
    budget_guard.chat_spent_tokens(st, proj, "c1")
    parsed = []
    real = store_mod._parse_turns
    monkeypatch.setattr(store_mod, "_parse_turns", lambda lines: parsed.append(len(lines)) or real(lines))
    assert budget_guard.chat_spent_tokens(st, proj, "c1") == 200 * 100
    st.append_turn(proj, _turn(200, tokens=7), chat_id="c1")
    assert budget_guard.chat_spent_tokens(st, proj, "c1") == 200 * 100 + 7
    assert sum(parsed) <= 1, parsed


def test_undo_then_new_turn_is_summed_again(tmp_path):
    st, proj = _store(tmp_path)
    for i in range(5):
        st.append_turn(proj, _turn(i, tokens=100), chat_id="c1")
    assert budget_guard.chat_spent_tokens(st, proj, "c1") == 500
    st.pop_turns(proj, 1, chat_id="c1")
    st.append_turn(proj, _turn(59, tokens=1), chat_id="c1")  # same line length as the one undone
    assert budget_guard.chat_spent_tokens(st, proj, "c1") == 401
    st.pop_turns(proj, 2, chat_id="c1")
    assert budget_guard.chat_spent_tokens(st, proj, "c1") == 300


def test_half_written_last_line_waits(tmp_path):
    st, proj = _store(tmp_path)
    st.append_turn(proj, _turn(0, tokens=50), chat_id="c1")
    fp = st._chat_file(proj, "c1")
    with fp.open("a", encoding="utf-8") as fh:
        fh.write('{"timestamp": "2026-12-15T02:00:00", "tokens": 9')
    assert budget_guard.chat_spent_tokens(st, proj, "c1") == 50
    with fp.open("a", encoding="utf-8") as fh:
        fh.write('0, "prompt": "", "response": ""}\n')
    assert budget_guard.chat_spent_tokens(st, proj, "c1") == 140
