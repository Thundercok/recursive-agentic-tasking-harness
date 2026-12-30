"""Undo from the web app: the last turn of one chat, in that chat's own project, and nothing else."""
from __future__ import annotations

import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import undo_turn
from rat.config import WakeupConfig
from rat.store import SessionTurn, WorkspaceStore
from rat.worktree import diff_between, snapshot_tree


def _git(cwd: Path, *args: str) -> None:
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args], cwd=cwd, check=True, capture_output=True)


@pytest.fixture
def app(tmp_path) -> SimpleNamespace:
    folder = (tmp_path / "app").resolve()
    folder.mkdir()
    (folder / "a.py").write_text("one\n")
    _git(folder, "init", "-q")
    _git(folder, "add", ".")
    _git(folder, "commit", "-qm", "first")
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    store.record_project_visit(folder, store.load_state())
    before = snapshot_tree(folder)
    (folder / "a.py").write_text("two\n")
    (folder / "new.py").write_text("new\n")
    store.append_turn(folder, SessionTurn.make("claude", "go", "Done.", "verified", diff_between(folder, before, snapshot_tree(folder))), chat_id="c-1")
    return SimpleNamespace(folder=folder, store=store)


def test_it_puts_the_files_back_as_they_were(app):
    (app.folder / "mine.txt").write_text("my own work\n")
    out = undo_turn.undo_last(app.store, "app", "c-1")
    assert out == {"ok": True, "files": ["a.py", "new.py"], "message": ""}
    assert (app.folder / "a.py").read_text() == "one\n"
    assert not (app.folder / "new.py").exists()
    assert (app.folder / "mine.txt").read_text() == "my own work\n"


def test_a_file_changed_since_then_is_left_alone(app):
    (app.folder / "a.py").write_text("three\n")
    out = undo_turn.undo_last(app.store, "app", "c-1")
    assert not out["ok"] and "changed since" in out["message"]
    assert (app.folder / "a.py").read_text() == "three\n" and (app.folder / "new.py").exists()


def test_twice_is_refused(app):
    assert undo_turn.undo_last(app.store, "app", "c-1")["ok"]
    assert not undo_turn.undo_last(app.store, "app", "c-1")["ok"]
    assert (app.folder / "a.py").read_text() == "one\n"


def test_not_while_an_agent_works_in_the_folder(app, monkeypatch):
    monkeypatch.setattr(undo_turn, "live_turns", lambda _dir: iter([SimpleNamespace(project_dir=str(app.folder), use_worktree=False)]))
    out = undo_turn.undo_last(app.store, "app", "c-1")
    assert not out["ok"] and "still working" in out["message"]
    assert (app.folder / "a.py").read_text() == "two\n"


def test_a_turn_without_changes_or_an_unknown_chat_has_nothing_to_undo(app):
    app.store.append_turn(app.folder, SessionTurn.make("claude", "why?", "Because.", "verified"), chat_id="c-1")
    for chat in ("c-1", "c-9"):
        assert not undo_turn.undo_last(app.store, "app", chat)["ok"]
    assert (app.folder / "a.py").read_text() == "two\n"


def test_what_python_leaves_behind_is_not_a_change(app):
    before = snapshot_tree(app.folder)
    for junk in ("__pycache__/a.cpython-312.pyc", "pkg/__pycache__/b.cpython-312.pyc", "pkg/.DS_Store"):
        (app.folder / junk).parent.mkdir(parents=True, exist_ok=True)
        (app.folder / junk).write_bytes(b"\0")
    assert diff_between(app.folder, before, snapshot_tree(app.folder)) == ""
    (app.folder / "pkg" / "b.py").write_text("x\n")
    assert "b/pkg/b.py" in diff_between(app.folder, before, snapshot_tree(app.folder))


def test_not_while_a_web_turn_holds_the_folder(app):
    from rat.folder_lock import try_folder

    with try_folder(app.store, app.folder) as free:
        assert free
        out = undo_turn.undo_last(app.store, "app", "c-1")
    assert not out["ok"] and "still working" in out["message"]
    assert (app.folder / "a.py").read_text() == "two\n"
