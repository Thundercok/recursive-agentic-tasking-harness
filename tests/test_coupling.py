"""A turn is told in one line when another chat changed the same file, or a file next to it by import."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from rat.config import WakeupConfig
from rat.coupling import couplings, imports_of, note_for_turn, recent_edits
from rat.store import SessionTurn, WorkspaceStore

NOW = datetime(2026, 12, 27, 12, 0, tzinfo=timezone.utc)


@pytest.fixture
def world(tmp_path: Path):
    proj = tmp_path / "p"
    files = {
        "app/parser.py": "from app.lexer import (\n    lex,\n)\n",
        "app/lexer.py": "import re\n",
        "app/cli.py": "from . import parser\n",
        "app/other.py": "x = 1\n",
        "web/a.ts": "import { b } from './b'\n",
        "web/b.ts": "export const b = 1\n",
    }
    for rel, text in files.items():
        (proj / rel).parent.mkdir(parents=True, exist_ok=True)
        (proj / rel).write_text(text, encoding="utf-8")
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))

    def edit(chat: str, *paths: str, hours: float = 1, check: bool | None = None, ask: str = "do it") -> None:
        turn = SessionTurn.make("claude", ask, "done", "verified", check_passed=check,
                                diff="".join(f"diff --git a/{p} b/{p}\n--- a/{p}\n+++ b/{p}\n@@ -1 +1 @@\n+x\n" for p in paths))
        turn.timestamp = (NOW - timedelta(hours=hours)).isoformat(timespec="seconds")
        store.append_turn(proj, turn, chat_id=chat)

    def note(chat: str, prompt: str = "go on", mine=(), seen=()):
        return note_for_turn(store, proj, chat, prompt, mine, seen, now=NOW.timestamp())

    return proj, store, edit, note


def test_the_same_file(world):
    _p, _s, edit, note = world
    edit("B", "app/lexer.py", hours=2, check=True, ask="make it faster")
    line, _ = note("A", mine=["app/lexer.py"])
    assert "app/lexer.py" in line and "2 h ago" in line and "make it faster" in line and "check passed" in line
    assert "\n" not in line


def test_a_chat_that_was_put_away_still_counts(world):
    proj, store, edit, note = world
    edit("B", "app/lexer.py")
    store.archive_chat(proj, "B", store.load_state())
    assert "app/lexer.py" in note("A", mine=["app/lexer.py"])[0]


def test_a_failed_check_is_said(world):
    _p, _s, edit, note = world
    edit("B", "app/lexer.py", check=False)
    assert "check FAILED" in note("A", mine=["app/lexer.py"])[0]


def test_a_file_the_prompt_names(world):
    _p, _s, edit, note = world
    edit("B", "app/lexer.py")
    assert "app/lexer.py" in note("A", "clean up lexer.py please")[0]
    assert note("A", "clean up something else")[0] == ""


def test_one_import_away_in_both_directions(world):
    _p, _s, edit, note = world
    edit("B", "app/lexer.py")
    assert "app/lexer.py, which app/parser.py imports" in note("A", mine=["app/parser.py"])[0]
    assert note("A", mine=["app/cli.py"])[0] == ""  # two steps away
    edit("C", "app/cli.py", hours=0.5)
    assert "app/cli.py, which imports app/parser.py" in note("A", mine=["app/parser.py"])[0]


def test_unrelated_or_old_or_own_edits_say_nothing(world):
    _p, _s, edit, note = world
    edit("B", "app/other.py")
    edit("C", "app/lexer.py", hours=30)
    edit("A", "app/lexer.py")
    assert note("A", mine=["app/lexer.py"])[0] == ""


def test_an_edit_this_chat_already_built_on_is_left_out(world):
    _p, _s, edit, note = world
    edit("B", "app/lexer.py", hours=3)
    edit("A", "app/lexer.py", hours=1)
    assert note("A", mine=["app/lexer.py"])[0] == ""


def test_every_edit_of_the_day_is_read_from_a_long_chat(world):
    proj, store, edit, _n = world
    for i in range(20):
        edit("B", "app/other.py", hours=26 - i)
    assert len(recent_edits(store, proj, now=NOW.timestamp())) == 18


def test_told_once_then_only_about_a_newer_edit(world):
    _p, _s, edit, note = world
    edit("B", "app/lexer.py", hours=2)
    _, told = note("A", mine=["app/lexer.py"])
    seen = {(t.rel_path.lower(), t.symbol.lower()) for t in told}
    assert note("A", mine=["app/lexer.py"], seen=seen)[0] == ""
    edit("B", "app/lexer.py", hours=1, ask="again")
    assert "again" in note("A", mine=["app/lexer.py"], seen=seen)[0]


def test_imports_in_typescript_and_missing_files(world):
    proj, _s, _e, _n = world
    assert imports_of(proj, "web/a.ts") == {"web/b.ts"}
    assert imports_of(proj, "app/cli.py") == {"app/parser.py"}
    assert imports_of(proj, "gone.py") == frozenset()


def test_pairs_for_the_board(world):
    proj, store, edit, _n = world
    edit("A", "app/parser.py", "app/other.py")
    edit("B", "app/lexer.py", "app/other.py")
    found = {(c.a, c.b, c.kind, c.a_file, c.b_file) for c in couplings(proj, recent_edits(store, proj, now=NOW.timestamp()))}
    assert found == {("A", "B", "file", "app/other.py", "app/other.py"), ("A", "B", "import", "app/parser.py", "app/lexer.py")}


def test_the_note_reaches_the_prompt_once(tmp_path: Path, monkeypatch):
    from tests.test_engine_prompt_pinned import _engine

    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    seen: list[str] = []
    eng = _engine(tmp_path, monkeypatch, seen)
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "0")
    diff = "diff --git a/lexer.py b/lexer.py\n--- a/lexer.py\n+++ b/lexer.py\n@@ -1 +1 @@\n+x\n"
    eng.store.append_turn(tmp_path, SessionTurn.make("claude", "speed it up", "done", "verified", diff=diff), chat_id="B")
    st = eng.store.load_state()
    for _ in range(2):
        eng.execute_chat_turn("fix the bug in lexer.py", tmp_path, "A", st, pinned_agent="agy-claude", extract_state=False)
    assert "[OTHER CHAT]" in seen[0] and "speed it up" in seen[0]
    assert "[OTHER CHAT]" not in seen[1]
    assert seen[0].endswith("Current user request:\nfix the bug in lexer.py") or "fix the bug in lexer.py" in seen[0]
