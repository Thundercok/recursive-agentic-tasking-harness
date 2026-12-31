"""/trim and /handoff on an empty or freshly trimmed chat: no fake turn, no invented token counts, no double-counted
savings, and a handoff of nothing is refused instead of opening an empty 'handoff:' chat."""
from __future__ import annotations

from pathlib import Path

import pytest

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.store import SessionTurn


def _eng(tmp_path: Path):
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "s"))
    return eng, proj, eng.store.load_state()


def test_trim_empty_chat_changes_nothing(tmp_path: Path):
    eng, proj, st = _eng(tmp_path)
    cid = eng.store.create_chat(proj, st, title="x")
    assert eng.trim_chat(proj, cid, st) == (0, 0)
    assert eng.store.load_turns(proj, chat_id=cid) == []


def test_second_trim_counts_nothing_again(tmp_path: Path):
    eng, proj, st = _eng(tmp_path)
    cid = eng.store.create_chat(proj, st, title="x")
    for _ in range(2):
        eng.store.append_turn(proj, SessionTurn.make("claude", "p" * 4000, "r" * 40000, "verified"), chat_id=cid)
    before, after = eng.trim_chat(proj, cid, st)
    assert before > 20000 and after < before
    saved_once = st.diet_stats["handoff_saved_tokens"]
    assert eng.trim_chat(proj, cid, st) == (after, after)
    assert st.diet_stats["handoff_saved_tokens"] == saved_once
    assert len(eng.store.load_turns(proj, chat_id=cid)) == 3


def test_handoff_of_empty_chat_is_refused(tmp_path: Path):
    eng, proj, st = _eng(tmp_path)
    cid = eng.store.create_chat(proj, st, title="x")
    n_chats = len(eng.store.list_chats(proj)) if hasattr(eng.store, "list_chats") else None
    with pytest.raises(ValueError, match="nothing to hand off"):
        eng.run_handoff(proj, cid, st, use_ollama=False)
    if n_chats is not None:
        assert len(eng.store.list_chats(proj)) == n_chats


def test_trim_of_a_small_chat_does_nothing_and_keeps_the_session(tmp_path: Path):
    """A 4-token chat used to become a 400-token trim turn, with its agent session dropped, while the Desk said
    "Chat already clean". Trimming that would not shrink the chat now does nothing at all."""
    eng, proj, st = _eng(tmp_path)
    cid = eng.store.create_chat(proj, st, title="x")
    eng.store.set_conversation_id(proj, "claude", "conv-1", st, chat_id=cid)
    eng.store.append_turn(proj, SessionTurn.make("claude", "fix typo", "Done.", "verified", tokens=0), chat_id=cid)
    closed: list[str] = []
    eng.warm_pool.close_session = closed.append  # type: ignore[method-assign]
    before, after = eng.trim_chat(proj, cid, st)
    assert before == after and before < 400
    assert [t.agent for t in eng.store.load_turns(proj, chat_id=cid)] == ["claude"]  # no trim turn
    assert closed == []
    assert eng.store.get_conversation_id(proj, "claude", st, chat_id=cid) == "conv-1"
    assert st.diet_stats.get("handoff_saved_tokens", 0) == 0


def test_the_trim_line_says_what_happened():
    from rat.ui.text import trim_note

    assert "nothing to trim" in trim_note(4, 4) and "✓" not in trim_note(4, 4)
    assert "trimmed in-place" in trim_note(136_000, 900) and "~136k" in trim_note(136_000, 900)
    assert "~800 -> ~400" in trim_note(800, 400)
