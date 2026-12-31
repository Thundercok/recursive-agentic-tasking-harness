"""The Desk's archive pages hold only what the Desk can show: chats (not the server checkout's own docs) that belong
to a repository. `total`, which "Load more (N left)" counts down from, counts the same entries."""
from __future__ import annotations

import io
import json
import os
from contextlib import redirect_stdout
from pathlib import Path

import pytest

from rat.archive import ArchiveRoots, list_entries_page


def _roots(tmp_path: Path) -> ArchiveRoots:
    claude = tmp_path / "claude"
    for i in range(40):
        f = claude / f"-Users-me-Github-repo{i % 3}" / f"s{i:03d}.jsonl"
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps({"prompt": f"chat {i}"}) + "\n", encoding="utf-8")
        os.utime(f, (1_767_000_000 + i, 1_767_000_000 + i))
    lost = claude / "-nowhere-known" / "s999.jsonl"  # a folder that is not on disk any more: no repo to show it under
    lost.parent.mkdir(parents=True)
    lost.write_text(json.dumps({"prompt": "lost"}) + "\n", encoding="utf-8")
    docs = tmp_path / "checkout"
    (docs / "docs").mkdir(parents=True)
    (docs / "README.md").write_text("# Readme\n", encoding="utf-8")
    for i in range(30):
        (docs / "docs" / f"d{i}.md").write_text(f"# Doc {i}\n", encoding="utf-8")  # fresh: they would rank first
    chat = tmp_path / "state" / "sessions" / "proj_1a2b3c4d" / "c1.jsonl"
    chat.parent.mkdir(parents=True)
    chat.write_text(json.dumps({"prompt": "rat chat"}) + "\n", encoding="utf-8")
    return ArchiveRoots(claude=claude, antigravity=tmp_path / "agy", rat_state=tmp_path / "state", docs=docs)


DESK = "claude,antigravity,rat_state"


def test_the_desks_sources_leave_the_docs_out_and_total_counts_what_is_shown(tmp_path):
    roots = _roots(tmp_path)
    page, total = list_entries_page(DESK, limit=100, roots=roots, now=1.0e10, with_repo=True)
    assert {e.source for e in page} == {"claude", "rat_state"}
    assert all(e.repo for e in page)
    assert total == len(page) == 41  # 40 chats in three repos and the RAT chat; not the lost one, not 31 docs


def test_all_still_means_every_source_for_other_callers(tmp_path):
    roots = _roots(tmp_path)
    _page, total = list_entries_page("all", limit=500, roots=roots, now=1.0e10)
    assert total == 40 + 1 + 1 + 31


def test_an_unknown_source_in_the_list_is_refused(tmp_path):
    with pytest.raises(ValueError):
        list_entries_page("claude,nope", roots=_roots(tmp_path))


def test_the_desk_route_passes_the_sources_and_with_repo(tmp_path, monkeypatch):
    roots = _roots(tmp_path)
    monkeypatch.setattr("rat.archive.default_roots", lambda repo_root=None: roots)
    from rat.desk.archive import get_rat_archive_entries

    buf = io.StringIO()
    with redirect_stdout(buf):
        get_rat_archive_entries({"source": DESK, "withRepo": True, "includeDeep": True, "limit": 100})
    out = json.loads(buf.getvalue())
    assert out["total"] == 41 and out["nextOffset"] is None
