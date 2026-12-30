"""Deleting from the archive: only a chat's log of rat's own state can go, and it goes to the trash of the system it
runs on, where the file manager can put it back."""
from __future__ import annotations

import sys
from pathlib import Path
from urllib.parse import unquote

import pytest

from rat import archive
from rat.archive import ArchiveRoots, trash_entry


def _roots(tmp_path: Path) -> ArchiveRoots:
    return ArchiveRoots(claude=tmp_path / "c", antigravity=tmp_path / "a", rat_state=tmp_path / "s", docs=tmp_path / "d")


def _put(path: Path, text: str = "{}") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


@pytest.mark.parametrize("entry", [
    "wakeup_state.json", "runlog.jsonl", "fail_streaks.json", "prices.json", "router_bandit.json",
    "sessions/proj-1/_archived.json", "sessions/proj-1/flows.log", "sessions/proj-1/c1.inbox.jsonl",
    "trees/t1/tree.json", "jobs/j1.json",
])
def test_rats_own_state_files_are_not_deleted(tmp_path, entry):
    roots = _roots(tmp_path)
    f = _put(roots.rat_state / entry)
    out = trash_entry("rat_state", entry, roots=roots, trash=tmp_path / "trash")
    assert not out["ok"] and "chat" in out["error"]
    assert f.is_file()


def test_a_chat_log_of_rat_state_is_deleted(tmp_path):
    roots = _roots(tmp_path)
    f = _put(roots.rat_state / "sessions" / "proj-1" / "c1.jsonl")
    out = trash_entry("rat_state", "sessions/proj-1/c1.jsonl", roots=roots, trash=tmp_path / "trash")
    assert out["ok"] and not f.exists() and (tmp_path / "trash" / "c1.jsonl").is_file()


@pytest.mark.skipif(sys.platform in ("darwin", "win32"), reason="the freedesktop trash is Linux's and the BSDs'")
def test_on_linux_a_deleted_chat_goes_to_the_freedesktop_trash(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    roots = _roots(tmp_path)
    first = _put(roots.claude / "proj" / "a b%.jsonl", "one")
    out = trash_entry("claude", "proj/a b%.jsonl", roots=roots)
    bin_dir = tmp_path / "data" / "Trash"
    assert out["ok"] and out["trashed"] == str(bin_dir / "files" / "a b%.jsonl")
    assert (bin_dir / "files" / "a b%.jsonl").read_text() == "one"
    info = (bin_dir / "info" / "a b%.jsonl.trashinfo").read_text(encoding="utf-8").splitlines()
    assert info[0] == "[Trash Info]"
    path = next(ln for ln in info if ln.startswith("Path="))[5:]
    assert " " not in path and unquote(path) == str(first)
    assert next(ln for ln in info if ln.startswith("DeletionDate="))[13:][:4].isdigit()
    assert not (tmp_path / "home" / ".Trash").exists()
    # a second file of that name gets a name of its own, in files/ and info/ alike
    _put(roots.claude / "other" / "a b%.jsonl", "two")
    out2 = trash_entry("claude", "other/a b%.jsonl", roots=roots)
    second = Path(out2["trashed"])
    assert out2["ok"] and second != bin_dir / "files" / "a b%.jsonl" and second.read_text() == "two"
    assert (bin_dir / "info" / f"{second.name}.trashinfo").is_file()


@pytest.mark.skipif(sys.platform in ("darwin", "win32"), reason="the freedesktop trash is Linux's and the BSDs'")
def test_without_xdg_data_home_the_trash_is_under_local_share(tmp_path, monkeypatch):
    monkeypatch.delenv("XDG_DATA_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    roots = _roots(tmp_path)
    _put(roots.antigravity / "conv-1" / "logs" / "transcript.jsonl")
    out = trash_entry("antigravity", "conv-1/logs/transcript.jsonl", roots=roots)
    bin_dir = tmp_path / "home" / ".local" / "share" / "Trash"
    assert out["ok"] and (bin_dir / "files" / "conv-1" / "logs" / "transcript.jsonl").is_file()
    assert (bin_dir / "info" / "conv-1.trashinfo").is_file()


def test_on_macos_the_trash_is_still_dot_trash(tmp_path, monkeypatch):
    monkeypatch.setattr(archive.sys, "platform", "darwin")
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    roots = _roots(tmp_path)
    _put(roots.claude / "proj" / "x.jsonl")
    out = trash_entry("claude", "proj/x.jsonl", roots=roots)
    assert out["ok"] and (tmp_path / "home" / ".Trash" / "x.jsonl").is_file()


def test_on_windows_it_asks_the_shell_for_the_recycle_bin(tmp_path, monkeypatch):
    """Not run on Windows here: this only checks what is asked of SHFileOperationW (delete, allow undo, no dialog)."""
    import ctypes

    seen = {}

    def shfileop(ref):
        op = ref._obj
        seen.update(func=op.wFunc, src=op.pFrom, flags=op.fFlags)
        Path(op.pFrom.rstrip("\0")).unlink()
        return 0

    monkeypatch.setattr(archive.sys, "platform", "win32")
    monkeypatch.setattr(ctypes, "windll", type("W", (), {"shell32": type("S", (), {"SHFileOperationW": staticmethod(shfileop)})})(), raising=False)
    roots = _roots(tmp_path)
    f = _put(roots.claude / "proj" / "x.jsonl")
    out = trash_entry("claude", "proj/x.jsonl", roots=roots)
    assert out == {"ok": True, "trashed": "Recycle Bin"} and not f.exists()
    assert seen["func"] == 3 and seen["flags"] & 0x0040 and seen["src"].startswith(str(f))


def test_on_windows_a_refusal_of_the_shell_leaves_the_file(tmp_path, monkeypatch):
    import ctypes

    monkeypatch.setattr(archive.sys, "platform", "win32")
    monkeypatch.setattr(ctypes, "windll", type("W", (), {"shell32": type("S", (), {"SHFileOperationW": staticmethod(lambda ref: 120)})})(), raising=False)
    roots = _roots(tmp_path)
    f = _put(roots.claude / "proj" / "x.jsonl")
    out = trash_entry("claude", "proj/x.jsonl", roots=roots)
    assert not out["ok"] and f.is_file()
