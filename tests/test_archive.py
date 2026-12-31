from __future__ import annotations

import json
from pathlib import Path

import pytest

from rat.archive import ArchiveRoots, archive_summary, list_entries, read_entry, search_archive


def _make_roots(tmp_path: Path) -> ArchiveRoots:
    claude = tmp_path / "claude_projects"
    agy = tmp_path / "agy_brain"
    state = tmp_path / "rat_state"
    docs = tmp_path / "repo"

    (claude / "proj-a").mkdir(parents=True)
    (claude / "proj-a" / "sess1.jsonl").write_text(
        json.dumps({"role": "user", "text": "hello archive world"}) + "\n",
        encoding="utf-8",
    )

    agy_log = agy / "conv-1" / ".system_generated" / "logs"
    agy_log.mkdir(parents=True)
    (agy_log / "transcript.jsonl").write_text(
        json.dumps({"type": "USER_INPUT", "text": "key sk-ant-api03-abcdefghijklmnopqrstuvwx"}) + "\n",
        encoding="utf-8",
    )

    (state / "sessions").mkdir(parents=True)
    (state / "runlog.jsonl").write_text('{"event":"ok","note":"archive token test"}\n', encoding="utf-8")
    (state / "sessions" / "s1.json").write_text('{"id":"s1"}\n', encoding="utf-8")
    (state / "sessions" / "proj_1234abcd").mkdir()
    (state / "sessions" / "proj_1234abcd" / "c1.jsonl").write_text(
        '{"prompt":"archive token test"}\n', encoding="utf-8"
    )

    (docs / "docs").mkdir(parents=True)
    (docs / "README.md").write_text("# RAT\nArchive overview\n", encoding="utf-8")
    (docs / "docs" / "DOGFOOD_LOG.md").write_text("Logged archive finding\n", encoding="utf-8")
    (docs / ".env").write_text("SECRET_TOKEN=supersecretvalue123456\n", encoding="utf-8")

    return ArchiveRoots(claude=claude, antigravity=agy, rat_state=state, docs=docs)


def test_summary_counts_all_sources_and_skips_env(tmp_path: Path) -> None:
    roots = _make_roots(tmp_path)
    summary = archive_summary(roots)
    assert summary["available"] is True
    assert summary["mode"] == "live-read-only"
    assert summary["sources"]["claude"]["count"] == 1
    assert summary["sources"]["antigravity"]["count"] == 1
    assert summary["sources"]["rat_state"]["count"] == 1  # the chat; runlog.jsonl and s1.json are rat's own
    assert summary["sources"]["docs"]["count"] == 2


def test_search_finds_across_sources_and_redacts_secrets(tmp_path: Path) -> None:
    roots = _make_roots(tmp_path)
    hits = search_archive("archive", roots=roots)
    sources = {h.source for h in hits}
    assert {"claude", "rat_state", "docs"}.issubset(sources)

    secret_hits = search_archive("sk-ant-", source="antigravity", roots=roots)
    assert len(secret_hits) == 1
    assert "sk-ant-api03-" not in secret_hits[0].snippet
    assert "[ANTHROPIC_API_KEY]" in secret_hits[0].snippet


def test_list_entries_filters_by_source_and_query(tmp_path: Path) -> None:
    roots = _make_roots(tmp_path)
    entries = list_entries(source="docs", query="DOGFOOD", roots=roots)
    assert len(entries) == 1
    assert entries[0].id == "docs/DOGFOOD_LOG.md"


def test_read_entry_blocks_traversal_and_env(tmp_path: Path) -> None:
    roots = _make_roots(tmp_path)
    with pytest.raises(ValueError):
        read_entry("docs", "../rat_state/runlog.jsonl", roots=roots)
    with pytest.raises(ValueError):
        read_entry("docs", ".env", roots=roots)


def test_read_entry_redacts_content(tmp_path: Path) -> None:
    roots = _make_roots(tmp_path)
    data = read_entry("antigravity", "conv-1/.system_generated/logs/transcript.jsonl", roots=roots)
    assert "sk-ant-api03-" not in data["content"]
    assert "[ANTHROPIC_API_KEY]" in data["content"]
