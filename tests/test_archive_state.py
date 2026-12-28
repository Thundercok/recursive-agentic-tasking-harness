"""Tests for RAT archive's orthogonal `visibility` x `work_status` + `binned` tombstone & ranking layer."""
from __future__ import annotations

import json
import os
import time
from pathlib import Path

import pytest

from rat.archive import (
    ArchiveRoots,
    archive_summary,
    bin_entry,
    list_entries,
    read_entry,
    search_archive,
    set_archive_entry_state,
    unbin_entry,
)
from rat.archive_state import build_context, load_archive_state


def _build_fixture_roots(tmp_path: Path, now: float) -> ArchiveRoots:
    claude = tmp_path / "claude_projects"
    agy = tmp_path / "agy_brain"
    state = tmp_path / "rat_state"
    docs = tmp_path / "repo"

    (claude / "rat").mkdir(parents=True)
    # 1. Shelved + open + relevant to workGraph.ts
    f_rel = claude / "rat" / "shelved_open_relevant.jsonl"
    f_rel.write_text(
        json.dumps({"prompt": "Refactor workGraph.ts ghost badge layout", "text": "shared token router"}) + "\n",
        encoding="utf-8",
    )
    os.utime(f_rel, (now - 3600, now - 3600))

    # 2. Shelved + done (even though recent, should be pushed to deep_background)
    f_done = claude / "rat" / "shelved_done.jsonl"
    f_done.write_text(
        json.dumps({"prompt": "Old finished workGraph.ts cleanup", "text": "shared token router"}) + "\n",
        encoding="utf-8",
    )
    os.utime(f_done, (now - 1800, now - 1800))

    # 3. Shelved + open + old & unrelated (30 days old, different topic)
    f_old_unrel = claude / "other" / "ancient_unrelated.jsonl"
    f_old_unrel.parent.mkdir(parents=True)
    f_old_unrel.write_text(
        json.dumps({"prompt": "CSS button border radius tweak", "text": "shared token"}) + "\n",
        encoding="utf-8",
    )
    os.utime(f_old_unrel, (now - 30 * 86400, now - 30 * 86400))

    # 4. Antigravity transcript (to test non-destructive binning + unbinning)
    agy_file = agy / "conv-bin-test" / ".system_generated" / "logs" / "transcript.jsonl"
    agy_file.parent.mkdir(parents=True)
    agy_file.write_text(
        json.dumps({"type": "USER_INPUT", "text": "noisy scratchpad shared token"}) + "\n",
        encoding="utf-8",
    )
    os.utime(agy_file, (now - 60, now - 60))

    state.mkdir(parents=True)
    docs.mkdir(parents=True)
    (docs / "README.md").write_text("# Test Repo\nshared token docs\n", encoding="utf-8")

    return ArchiveRoots(claude=claude, antigravity=agy, rat_state=state, docs=docs)


def test_orthogonal_visibility_and_work_status_persist_cleanly(tmp_path: Path) -> None:
    now = time.time()
    roots = _build_fixture_roots(tmp_path, now)
    key = "claude:rat/shelved_open_relevant.jsonl"

    # Shelving an item keeps work_status = 'open' (shelved != done)
    res1 = set_archive_entry_state(key, visibility="shelved", work_status="paused", related_node_id="node-42", repo="rat", roots=roots)
    assert res1["visibility"] == "shelved"
    assert res1["work_status"] == "paused"
    assert res1["related_node_id"] == "node-42"

    # Restoring to active foreground preserves work_status = 'paused'
    res2 = set_archive_entry_state(key, visibility="active", roots=roots)
    assert res2["visibility"] == "active"
    assert res2["work_status"] == "paused"
    assert res2["related_node_id"] == "node-42"

    persisted = load_archive_state(roots.rat_state)
    meta = persisted.get_meta(key)
    assert meta.visibility == "active"
    assert meta.work_status == "paused"
    assert meta.related_node_id == "node-42"

    # Ensure archive_state.json itself is not counted as a rat_state log entry
    summary = archive_summary(roots)
    assert summary["sources"]["rat_state"]["count"] == 0


def test_bin_excludes_across_summary_list_search_read_without_deleting_files(tmp_path: Path) -> None:
    now = time.time()
    roots = _build_fixture_roots(tmp_path, now)
    agy_rel = "conv-bin-test/.system_generated/logs/transcript.jsonl"
    agy_key = f"antigravity:{agy_rel}"
    agy_disk_path = roots.antigravity / agy_rel

    set_archive_entry_state(agy_key, visibility="shelved", work_status="paused", roots=roots)
    bin_res = bin_entry(agy_key, roots=roots)
    assert bin_res["binned"] is True
    assert bin_res["binnedCount"] == 1

    # External file on disk MUST remain completely untouched
    assert agy_disk_path.is_file()

    # Excluded from summary, list, search, and read
    summary = archive_summary(roots)
    assert summary["sources"]["antigravity"]["count"] == 0
    assert summary["binnedCount"] == 1

    listed = list_entries(roots=roots, now=now)
    assert all(e.key != agy_key for e in listed)

    hits = search_archive("shared token", roots=roots, now=now)
    assert all(h.key != agy_key for h in hits)

    with pytest.raises(ValueError, match="binned"):
        read_entry("antigravity", agy_rel, roots=roots)

    # Unbinning restores entry AND its previous visibility / work_status
    unbin_res = unbin_entry(agy_key, roots=roots)
    assert unbin_res["binned"] is False
    assert unbin_res["work_status"] == "paused"

    restored = read_entry("antigravity", agy_rel, roots=roots)
    assert "noisy scratchpad" in restored["content"]
    assert restored["workStatus"] == "paused"


def test_shared_ranking_prioritizes_open_relevant_and_demotes_done_and_unrelated(tmp_path: Path) -> None:
    now = time.time()
    roots = _build_fixture_roots(tmp_path, now)

    k_rel = "claude:rat/shelved_open_relevant.jsonl"
    k_done = "claude:rat/shelved_done.jsonl"
    k_old = "claude:other/ancient_unrelated.jsonl"

    set_archive_entry_state(k_rel, visibility="shelved", work_status="open", related_node_id="n-graph", repo="rat", roots=roots)
    set_archive_entry_state(k_done, visibility="shelved", work_status="done", repo="rat", roots=roots)
    set_archive_entry_state(k_old, visibility="shelved", work_status="open", repo="other", roots=roots)

    ctx = build_context(
        query="ghost badge layout",
        repo="rat",
        node_id="n-graph",
        files=["src/engine/workGraph.ts"],
    )

    entries = list_entries(source="claude", roots=roots, context=ctx, now=now)
    keys_in_order = [e.key for e in entries]
    assert keys_in_order[0] == k_rel

    by_key = {e.key: e for e in entries}
    assert by_key[k_rel].tier == "ghost"
    assert by_key[k_done].tier == "deep_background"
    assert by_key[k_old].tier == "deep_background"
    assert by_key[k_rel].score > by_key[k_old].score
    assert by_key[k_rel].score > by_key[k_done].score

    # Filtering out deep_background leaves ONLY the relevant unfinished ghost entry
    foreground_and_ghost = list_entries(
        source="claude",
        roots=roots,
        context=ctx,
        include_deep_background=False,
        now=now,
    )
    assert [e.key for e in foreground_and_ghost] == [k_rel]

    # Search hits follow the exact same ranking rule
    hits = search_archive("shared token", source="claude", roots=roots, context=ctx, now=now)
    assert hits[0].key == k_rel
    assert hits[-1].key in (k_done, k_old)
