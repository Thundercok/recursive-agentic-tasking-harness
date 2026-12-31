"""The Desk's Delete of a RAT chat moves the chat's own log to the trash, and Unbin brings it back.

A RAT chat's log is `sessions/<folder>_<hash>/<chat>.jsonl`. The Desk only knows the chat id and its own conversation id
("conv-…"), so the line hands the log's archive key over (`transcriptKey`); Delete sends it, with the key the Desk
binned the chat under, and Unbin by that key puts the file back from the trash (never over a file that has its place).
"""
from __future__ import annotations

import sys
import time
from pathlib import Path

import pytest

from rat import archive
from rat.archive import ArchiveRoots, trash_entry, unbin_entry
from rat.archive_state import load_archive_state
from rat.config import WakeupConfig
from rat.line import line
from rat.session import SessionManager
from rat.store import SessionTurn, WorkspaceStore


def _setup(tmp_path: Path) -> tuple[WorkspaceStore, ArchiveRoots, Path, dict]:
    proj = (tmp_path / "proj").resolve()
    proj.mkdir()
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    sessions = SessionManager(store)
    sessions.state.last_project = str(proj)
    sessions.state.recent_projects = [str(proj)]
    store.save_state(sessions.state)
    store.append_turn(proj, SessionTurn.make("claude_code", "Fix the flaky test", "done", "verified"), chat_id="c-1a2b3c")
    log = store._chat_file(proj, "c-1a2b3c")
    assert log.is_file()
    roots = ArchiveRoots(claude=tmp_path / "c", antigravity=tmp_path / "a", rat_state=store.cfg.state_dir, docs=tmp_path / "d")
    jobs = {j["id"]: j for j in line(store, sessions.state, now=time.time())["projects"][0]["jobs"]}
    return store, roots, log, jobs


def test_the_line_names_each_rat_chat_log_by_its_archive_key(tmp_path):
    store, roots, log, jobs = _setup(tmp_path)
    key = jobs["c-1a2b3c"].get("transcriptKey")
    assert key == f"rat_state:{log.relative_to(store.cfg.state_dir).as_posix()}"
    assert key.startswith("rat_state:sessions/proj_") and key.endswith("/c-1a2b3c.jsonl")


def test_the_desks_old_key_moved_nothing_and_the_line_key_moves_the_log(tmp_path):
    _store, roots, log, jobs = _setup(tmp_path)
    bin_dir = tmp_path / "bin"
    old = trash_entry("rat_state", "conv-mjx1a2-abcde", roots=roots, trash=bin_dir)  # what the Desk sent before
    assert not old["ok"] and log.is_file()
    source, entry_id = jobs["c-1a2b3c"]["transcriptKey"].split(":", 1)
    out = trash_entry(source, entry_id, roots=roots, trash=bin_dir, also_keys=["worknode:proj:c-1a2b3c"])
    assert out["ok"] and not log.exists() and (bin_dir / "c-1a2b3c.jsonl").is_file()


def test_unbin_by_the_desks_key_brings_the_transcript_back(tmp_path):
    _store, roots, log, jobs = _setup(tmp_path)
    bin_dir = tmp_path / "bin"
    key = jobs["c-1a2b3c"]["transcriptKey"]
    text = log.read_text(encoding="utf-8")
    trash_entry("rat_state", key.split(":", 1)[1], roots=roots, trash=bin_dir, also_keys=["worknode:proj:c-1a2b3c"])
    archive.bin_entry("worknode:proj:c-1a2b3c", roots=roots)  # the Desk bins its own key alongside
    st = load_archive_state(roots.rat_state)
    assert {key, "worknode:proj:c-1a2b3c"} <= st.binned_ids and key in st.trashed

    out = unbin_entry("worknode:proj:c-1a2b3c", roots=roots)
    assert out["transcript"] == "restored"
    assert log.read_text(encoding="utf-8") == text and not (bin_dir / "c-1a2b3c.jsonl").exists()
    st = load_archive_state(roots.rat_state)
    assert not st.binned_ids and not st.trashed  # the log's own key is out of the bin too, and the note is gone


def test_unbin_never_overwrites_a_file_that_took_the_place(tmp_path):
    _store, roots, log, jobs = _setup(tmp_path)
    bin_dir = tmp_path / "bin"
    trash_entry("rat_state", jobs["c-1a2b3c"]["transcriptKey"].split(":", 1)[1], roots=roots, trash=bin_dir)
    log.write_text("a new chat of that id\n", encoding="utf-8")
    out = unbin_entry(jobs["c-1a2b3c"]["transcriptKey"], roots=roots)
    assert out["transcript"] == "kept" and out["binned"] is False
    assert log.read_text(encoding="utf-8") == "a new chat of that id\n" and (bin_dir / "c-1a2b3c.jsonl").is_file()


def test_unbin_says_so_when_the_trash_was_emptied(tmp_path):
    _store, roots, log, jobs = _setup(tmp_path)
    bin_dir = tmp_path / "bin"
    key = jobs["c-1a2b3c"]["transcriptKey"]
    trash_entry("rat_state", key.split(":", 1)[1], roots=roots, trash=bin_dir)
    (bin_dir / "c-1a2b3c.jsonl").unlink()
    out = unbin_entry(key, roots=roots)
    assert out["transcript"] == "gone" and out["binned"] is False and not log.exists()
    assert key not in load_archive_state(roots.rat_state).binned_ids


def test_a_plain_bin_unbins_as_before(tmp_path):
    roots = ArchiveRoots(claude=tmp_path / "c", antigravity=tmp_path / "a", rat_state=tmp_path / "s", docs=tmp_path / "d")
    archive.bin_entry("worknode:proj:x", roots=roots)
    out = unbin_entry("worknode:proj:x", roots=roots)
    assert out["binned"] is False and "transcript" not in out


@pytest.mark.skipif(sys.platform in ("darwin", "win32"), reason="the freedesktop trash is Linux's and the BSDs'")
def test_unbin_takes_it_back_out_of_the_freedesktop_trash(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    _store, roots, log, jobs = _setup(tmp_path)
    key = jobs["c-1a2b3c"]["transcriptKey"]
    out = trash_entry("rat_state", key.split(":", 1)[1], roots=roots)
    trashed = Path(out["trashed"])
    info = tmp_path / "data" / "Trash" / "info" / f"{trashed.name}.trashinfo"
    assert trashed.is_file() and info.is_file()
    assert unbin_entry(key, roots=roots)["transcript"] == "restored"
    assert log.is_file() and not trashed.exists() and not info.exists()


def _recycle_pair(folder: Path, tag: str, origin: str, body: str, when: int) -> None:
    """A Windows Recycle Bin entry, version 2: $I<tag> says where it came from, $R<tag> holds it."""
    folder.mkdir(parents=True, exist_ok=True)
    name = origin + "\0"
    raw = (2).to_bytes(8, "little") + len(body).to_bytes(8, "little") + when.to_bytes(8, "little")
    raw += len(name).to_bytes(4, "little") + name.encode("utf-16-le")
    (folder / f"$I{tag}.jsonl").write_bytes(raw)
    (folder / f"$R{tag}.jsonl").write_text(body, encoding="utf-8")


def test_from_the_recycle_bin_the_newest_copy_of_that_path_comes_back(tmp_path):
    """Not run on Windows here: the $I/$R files are made by hand in the Recycle Bin's own layout."""
    from rat.archive import restore_trashed

    origin = tmp_path / "state" / "sessions" / "proj_1" / "c1.jsonl"
    sid = tmp_path / "bin" / "S-1-5-21"
    _recycle_pair(sid, "AAAAAA", str(origin), "older\n", 100)
    _recycle_pair(sid, "BBBBBB", str(origin), "newer\n", 200)
    _recycle_pair(sid, "CCCCCC", str(tmp_path / "other.jsonl"), "other\n", 300)
    rec = {"kind": "windows", "from": str(origin), "to": ""}
    (tmp_path / "state").mkdir()
    roots = ArchiveRoots(claude=tmp_path / "c", antigravity=tmp_path / "a", rat_state=tmp_path / "state", docs=tmp_path / "d")
    assert restore_trashed(rec, roots=roots, recycle_bins=[sid]) == "restored"
    assert origin.read_text(encoding="utf-8") == "newer\n"
    assert not (sid / "$RBBBBBB.jsonl").exists() and not (sid / "$IBBBBBB.jsonl").exists()
    assert (sid / "$RAAAAAA.jsonl").is_file() and (sid / "$RCCCCCC.jsonl").is_file()
    assert restore_trashed(rec, roots=roots, recycle_bins=[sid]) == "kept"  # the older copy never replaces it
    origin.unlink()
    (sid / "$RAAAAAA.jsonl").unlink()
    assert restore_trashed(rec, roots=roots, recycle_bins=[sid]) == "gone"
