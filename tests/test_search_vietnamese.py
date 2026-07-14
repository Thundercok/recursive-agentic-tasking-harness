"""/search finds turns by Vietnamese words, and doesn't match them on stray letter pairs."""
from __future__ import annotations

import unicodedata
from pathlib import Path

from rat.config import WakeupConfig
from rat.search import _tokenize, search_history
from rat.store import SessionTurn, WorkspaceStore


def test_tokens_keep_whole_words():
    assert _tokenize("sửa lỗi đăng nhập") == ["sửa", "lỗi", "đăng", "nhập"]
    assert _tokenize(unicodedata.normalize("NFD", "lỗi")) == ["lỗi"]


def test_search_by_vietnamese_word(tmp_path: Path):
    proj = tmp_path / "proj"
    proj.mkdir()
    st = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    st.append_turn(proj, SessionTurn.make("claude", "sửa lỗi đăng nhập", "đã sửa", "ok"), chat_id="c1")
    st.append_turn(proj, SessionTurn.make("claude", "không nhanh lắm", "ừ", "ok"), chat_id="c2")
    hits = search_history(st, proj, "lỗi")
    assert [h.chat_id for h in hits if h.source_kind == "turn"] == ["c1"]
    hits = search_history(st, proj, "đăng nhập")
    assert [h.chat_id for h in hits if h.source_kind == "turn"] == ["c1"]
