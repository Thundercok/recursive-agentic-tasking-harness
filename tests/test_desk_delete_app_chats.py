"""The Desk's Delete of a Claude Code or Antigravity chat moves the app's own transcript to the Trash, and Unbin brings
it back. The line names the transcript (`transcriptKey`; a chat that moved to a worktree has one in each folder, the
others in `transcriptAlsoKeys`), the server moves it as it moves a RAT chat's log."""
from __future__ import annotations

import os
import time

from rat.archive import ArchiveRoots, trash_entry, unbin_entry
from rat.archive_state import load_archive_state
from rat.line import line
from tests.test_chat_index import home  # noqa: F401  (the fixture: a machine with ~/Github/app and both apps' transcripts)


def _jobs(h) -> dict[str, dict]:
    out = line(h.store, h.sessions.state, fallback=h.repo, include_all_archived=True)
    return {j["id"]: j for p in out["projects"] for j in p["jobs"]}


def _roots(h) -> ArchiveRoots:
    return ArchiveRoots(claude=h.claude / "projects", antigravity=h.agy / "brain", rat_state=h.store.cfg.state_dir,
                        docs=h.repo)


def test_the_line_names_a_claude_chats_transcript_and_delete_moves_it(home, tmp_path):  # noqa: F811
    fp = home.claude_chat("s1", home.repo, home.repo / "ui" / "view.py")
    job = _jobs(home)["claude:s1"]
    rel = fp.relative_to(home.claude / "projects").as_posix()
    assert job.get("transcriptKey") == f"claude:{rel}"
    assert "transcriptAlsoKeys" not in job
    source, entry = job["transcriptKey"].split(":", 1)
    out = trash_entry(source, entry, roots=_roots(home), trash=tmp_path / "bin", also_keys=["worknode:app:claude:s1"])
    assert out["ok"] and not fp.exists() and (tmp_path / "bin" / "s1.jsonl").is_file()
    back = unbin_entry("worknode:app:claude:s1", roots=_roots(home))
    assert back["transcript"] == "restored" and fp.is_file()
    assert not load_archive_state(home.store.cfg.state_dir).binned_ids


def test_an_antigravity_chat_moves_as_its_folder(home, tmp_path):  # noqa: F811
    home.antigravity_chat("a1", home.repo, home.repo / "ui" / "view.py")
    job = _jobs(home)["antigravity:a1"]
    assert job.get("transcriptKey") == "antigravity:a1/.system_generated/logs/transcript.jsonl"
    source, entry = job["transcriptKey"].split(":", 1)
    assert trash_entry(source, entry, roots=_roots(home), trash=tmp_path / "bin")["ok"]
    assert not (home.agy / "brain" / "a1").exists() and (tmp_path / "bin" / "a1").is_dir()
    assert unbin_entry(job["transcriptKey"], roots=_roots(home))["transcript"] == "restored"
    assert (home.agy / "brain" / "a1" / ".system_generated" / "logs" / "transcript.jsonl").is_file()


def test_a_chat_with_a_transcript_in_two_folders_moves_both_and_unbin_brings_both_back(home, tmp_path):  # noqa: F811
    old = home.claude_chat("s1", home.repo, prompt="start here")
    os.utime(old, (time.time() - 600,) * 2)
    new = home.claude_chat("s1", home.repo / ".claude" / "worktrees" / "x", prompt="go on there")
    job = _jobs(home)["claude:s1"]
    root = home.claude / "projects"
    assert job["transcriptKey"] == f"claude:{new.relative_to(root).as_posix()}"
    assert job["transcriptAlsoKeys"] == [f"claude:{old.relative_to(root).as_posix()}"]
    out = trash_entry("claude", job["transcriptKey"].split(":", 1)[1], roots=_roots(home), trash=tmp_path / "bin",
                      also_keys=["worknode:app:claude:s1"],
                      also_entries=[k.split(":", 1)[1] for k in job["transcriptAlsoKeys"]])
    assert out["ok"] and not old.exists() and not new.exists()
    st = load_archive_state(home.store.cfg.state_dir)
    assert {job["transcriptKey"], *job["transcriptAlsoKeys"]} <= st.binned_ids  # the archive leaves both out
    back = unbin_entry("worknode:app:claude:s1", roots=_roots(home))
    assert back["transcript"] == "restored" and old.is_file() and new.is_file()
    assert not load_archive_state(home.store.cfg.state_dir).binned_ids
