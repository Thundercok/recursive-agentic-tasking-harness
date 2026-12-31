"""A Claude Code chat in the archive belongs to the repository it was opened in, wherever that is: the transcript says
its folder (`cwd`); without one the project folder's name is read back to a folder that is there. It used to take a
repo only under a folder named exactly `Github`, so the Desk dropped every other chat."""
from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

import pytest

from rat import chat_index
from rat.archive import ArchiveRoots, list_entries_page


def _slug(folder: Path) -> str:
    return re.sub(r"[^A-Za-z0-9]", "-", str(folder))


def _transcript(claude: Path, folder: Path, sid: str, cwd: Path | None) -> None:
    rows: list[dict] = [{"type": "summary", "summary": "x"}]
    rows.append({"type": "user", **({"cwd": str(cwd)} if cwd else {}), "message": {"role": "user", "content": f"task {sid}"}})
    fp = claude / _slug(folder) / f"{sid}.jsonl"
    fp.parent.mkdir(parents=True, exist_ok=True)
    fp.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")


@pytest.fixture
def machine(tmp_path):
    chat_index._home.cache_clear()
    code = (tmp_path / "Projects").resolve()
    for name in ("repo1", "my-repo.web"):
        (code / name / "src").mkdir(parents=True)
        subprocess.run(["git", "init", "-q", str(code / name)], check=True)
    claude = tmp_path / "claude"
    roots = ArchiveRoots(claude=claude, antigravity=tmp_path / "a", rat_state=tmp_path / "s", docs=tmp_path / "d")
    yield code, claude, roots
    chat_index._home.cache_clear()


def _repos(roots: ArchiveRoots) -> dict[str, str | None]:
    page, _ = list_entries_page("claude", limit=100, roots=roots, now=1.0e10)
    return {Path(e.id).stem: e.repo for e in page}


def test_the_repo_comes_from_the_transcripts_own_folder(machine):
    code, claude, roots = machine
    _transcript(claude, code / "repo1", "a", code / "repo1")
    _transcript(claude, code / "repo1" / "src", "b", code / "repo1" / "src")  # opened in a subfolder
    _transcript(claude, code / "repo1" / ".claude" / "worktrees" / "w", "c", code / "repo1" / ".claude" / "worktrees" / "w")
    assert _repos(roots) == {"a": "repo1", "b": "repo1", "c": "repo1"}


def test_without_a_cwd_the_folder_name_is_read_back_to_the_folder(machine):
    code, claude, roots = machine
    _transcript(claude, code / "my-repo.web", "d", None)  # '-' and '.' both became '-' in the name
    assert _repos(roots) == {"d": "my-repo.web"}


def test_a_github_folder_still_counts_and_an_old_name_keeps_working(machine, tmp_path):
    _code, claude, roots = machine
    gone = tmp_path / "Users" / "me" / "Github" / "gone-repo"  # no longer on disk
    _transcript(claude, gone, "e", gone)
    _transcript(claude, Path("/Users/me/Documents/Github/old"), "f", None)
    assert _repos(roots) == {"e": "gone-repo", "f": "old"}
