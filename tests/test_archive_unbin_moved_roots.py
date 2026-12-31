"""Unbin after the state folder (or an app's folder) moved: the file goes back under the folder as it is now, no old
folder tree is made again outside the current roots, and the answer says what really happened."""
from __future__ import annotations

import shutil
from pathlib import Path

from rat.archive import ArchiveRoots, restore_trashed, trash_entry, unbin_entry
from rat.archive_state import load_archive_state


def _roots(tmp: Path, state: Path, claude: Path | None = None) -> ArchiveRoots:
    return ArchiveRoots(claude=claude or tmp / "nope-c", antigravity=tmp / "nope-a", rat_state=state, docs=tmp / "nope-d")


def _chat(state: Path) -> Path:
    d = state / "sessions" / "proj_abc123"
    d.mkdir(parents=True)
    fp = d / "chat1.jsonl"
    fp.write_text('{"x":1}\n', encoding="utf-8")
    return fp


def test_unbin_after_the_state_folder_moved_puts_the_chat_in_the_new_folder(tmp_path):
    a, b, bin_dir = tmp_path / "A", tmp_path / "B", tmp_path / "Trash"
    _chat(a)
    assert trash_entry("rat_state", "sessions/proj_abc123/chat1.jsonl", roots=_roots(tmp_path, a), trash=bin_dir)["ok"]
    shutil.move(str(a), str(b))
    out = unbin_entry("rat_state:sessions/proj_abc123/chat1.jsonl", roots=_roots(tmp_path, b))
    assert out["transcript"] == "restored"
    assert (b / "sessions/proj_abc123/chat1.jsonl").read_text(encoding="utf-8") == '{"x":1}\n'
    assert not a.exists()  # the old state tree is not made again
    assert not (bin_dir / "chat1.jsonl").exists()


def test_unbin_by_the_desks_key_after_the_move_also_finds_the_new_place(tmp_path):
    a, b, bin_dir = tmp_path / "A", tmp_path / "B", tmp_path / "Trash"
    _chat(a)
    trash_entry("rat_state", "sessions/proj_abc123/chat1.jsonl", roots=_roots(tmp_path, a), trash=bin_dir,
                also_keys=["worknode:proj:chat1"])
    shutil.move(str(a), str(b))
    out = unbin_entry("worknode:proj:chat1", roots=_roots(tmp_path, b))
    assert out["transcript"] == "restored" and (b / "sessions/proj_abc123/chat1.jsonl").is_file() and not a.exists()
    st = load_archive_state(b)
    assert not st.binned_ids and not st.trashed


def test_an_older_note_with_only_the_absolute_path_is_rebased_by_its_key(tmp_path):
    """Notes written before this change hold `from` (absolute) and the keys: the key says where it goes now."""
    a, b = tmp_path / "A", tmp_path / "B"
    b.mkdir()
    held = tmp_path / "Trash" / "chat1.jsonl"
    held.parent.mkdir()
    held.write_text("x\n", encoding="utf-8")
    rec = {"kind": "mac", "from": str(a / "sessions/proj_abc123/chat1.jsonl"), "to": str(held), "at": "",
           "keys": "rat_state:sessions/proj_abc123/chat1.jsonl\nworknode:proj:chat1"}
    assert restore_trashed(rec, roots=_roots(tmp_path, b)) == "restored"
    assert (b / "sessions/proj_abc123/chat1.jsonl").is_file() and not a.exists()


def test_with_no_current_folder_to_go_back_to_nothing_is_made_and_it_says_so(tmp_path):
    """A Claude Code transcript whose ~/.claude/projects is gone now: the copy stays in the Trash, no tree is made."""
    claude, bin_dir = tmp_path / "claude-projects", tmp_path / "Trash"
    (claude / "-home-u-repo").mkdir(parents=True)
    (claude / "-home-u-repo" / "s1.jsonl").write_text("{}\n", encoding="utf-8")
    state = tmp_path / "S"
    state.mkdir()
    roots = _roots(tmp_path, state, claude)
    assert trash_entry("claude", "-home-u-repo/s1.jsonl", roots=roots, trash=bin_dir)["ok"]
    shutil.rmtree(claude)
    out = unbin_entry("claude:-home-u-repo/s1.jsonl", roots=roots)
    assert out["transcript"] == "nowhere" and out["binned"] is False
    assert not claude.exists() and (bin_dir / "s1.jsonl").is_file()


def test_a_note_whose_path_is_outside_every_current_root_makes_no_folder(tmp_path):
    held = tmp_path / "Trash" / "c.jsonl"
    held.parent.mkdir()
    held.write_text("x\n", encoding="utf-8")
    state = tmp_path / "S"
    state.mkdir()
    rec = {"kind": "mac", "from": str(tmp_path / "elsewhere" / "deep" / "c.jsonl"), "to": str(held), "keys": "worknode:p:c"}
    assert restore_trashed(rec, roots=_roots(tmp_path, state)) == "nowhere"
    assert not (tmp_path / "elsewhere").exists() and held.is_file()
