"""The archive in pages: every page in the order the whole list has, and the count of all of them."""
from __future__ import annotations

import io
import json
import os
from contextlib import redirect_stdout
from pathlib import Path

from rat.archive import ArchiveRoots, list_entries, list_entries_page


def _roots(tmp_path: Path, n: int) -> ArchiveRoots:
    claude = tmp_path / "claude"
    for i in range(n):
        f = claude / f"-Users-me-Github-repo{i % 5}" / f"s{i:03d}.jsonl"
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps({"prompt": f"chat {i}"}) + "\n", encoding="utf-8")
        os.utime(f, (1_767_000_000 + i * 60, 1_767_000_000 + i * 60))
    return ArchiveRoots(claude=claude, antigravity=tmp_path / "a", rat_state=tmp_path / "s", docs=tmp_path / "d")


def test_pages_follow_the_order_of_the_whole_list(tmp_path):
    roots = _roots(tmp_path, 260)
    now = 1_767_100_000.0
    whole, total = list_entries_page("claude", limit=500, roots=roots, now=now)
    assert total == 260 and len(whole) == 260
    pages = [list_entries_page("claude", limit=100, offset=o, roots=roots, now=now) for o in (0, 100, 200)]
    assert [len(p) for p, _ in pages] == [100, 100, 60] and {t for _, t in pages} == {260}
    assert [e.key for p, _ in pages for e in p] == [e.key for e in whole]
    assert list_entries_page("claude", limit=100, offset=300, roots=roots, now=now) == ([], 260)
    # list_entries is the first page, as before
    assert [e.key for e in list_entries("claude", limit=25, roots=roots, now=now)] == [e.key for e in whole[:25]]


def test_the_desk_route_answers_a_page_with_total_and_next_offset(tmp_path, monkeypatch):
    roots = _roots(tmp_path, 130)
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "cfg"))
    monkeypatch.setattr("rat.archive.default_roots", lambda repo_root=None: roots)
    from rat.desk.archive import get_rat_archive_entries

    def ask(**payload) -> dict:
        buf = io.StringIO()
        with redirect_stdout(buf):
            get_rat_archive_entries({"source": "claude", "includeDeep": True, **payload})
        return json.loads(buf.getvalue())

    first = ask()
    assert (len(first["entries"]), first["total"], first["nextOffset"]) == (100, 130, 100)
    second = ask(offset=100, asOf=first["asOf"])
    assert (len(second["entries"]), second["nextOffset"]) == (30, None)
    assert len(ask(limit=10_000)["entries"]) == 130
