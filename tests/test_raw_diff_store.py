"""Deduplicated big diffs (> 256 KB) in raw/diff-<sha12>.patch."""
from __future__ import annotations

import json
from pathlib import Path

from rat.adapters.base import AgentResult, Budget
from rat.config import WakeupConfig
from rat.store import WorkspaceStore
from rat.turn_log import log_agent_call
from rat.verifier import VerificationReport
from rat.worktree import BIG_DIFF_BYTES, find_recorded_diff, read_diff, store_diff


def test_the_same_big_diff_is_stored_once(tmp_path: Path) -> None:
    cfg = WakeupConfig(state_dir=tmp_path / "state")
    cfg.raw_dir.mkdir(parents=True, exist_ok=True)
    store = WorkspaceStore(cfg)
    big_diff = "diff --git a/big.bin b/big.bin\n" + ("+x\n" * (BIG_DIFF_BYTES // 2))
    res = AgentResult(stdout="ok", stderr="", exit_code=0, diff=big_diff, response_text="done", tokens=10)
    verdict = VerificationReport("verified", [])
    b = Budget(max_steps=1, max_seconds=10.0)

    p1 = log_agent_call(cfg, store, task_id="t1", agent="claude", prompt="p", workdir=tmp_path, res=res,
                        verdict=verdict, resp_text="done", budget=b, eff_model="sonnet", meta={})
    p2 = log_agent_call(cfg, store, task_id="t2", agent="claude", prompt="p", workdir=tmp_path, res=res,
                        verdict=verdict, resp_text="done", budget=b, eff_model="sonnet", meta={})

    patches = list(cfg.raw_dir.glob("diff-*.patch"))
    assert len(patches) == 1
    d1 = json.loads(p1.read_text(encoding="utf-8"))
    d2 = json.loads(p2.read_text(encoding="utf-8"))
    assert d1["diff"] == "" and d2["diff"] == ""
    assert d1["diff_file"] == patches[0].name and d2["diff_file"] == patches[0].name


def test_undo_gets_the_whole_diff_back(tmp_path: Path) -> None:
    raw_dir = tmp_path / "raw"
    raw_dir.mkdir()
    big = "diff --git a/model.bin b/model.bin\nGIT binary patch\n" + ("A" * (3 * 1024 * 1024))
    patch = store_diff(raw_dir, big)
    rec = {"diff": "", "diff_file": patch.name}
    assert read_diff(rec, raw_dir) == big
    fp = raw_dir / "t1.json"
    fp.write_text(json.dumps(rec), encoding="utf-8")
    assert find_recorded_diff(raw_dir, big[:120], task_id="t1") == big


def test_old_records_and_old_patch_names_still_read(tmp_path: Path) -> None:
    raw_dir = tmp_path / "raw"
    raw_dir.mkdir()
    assert read_diff({"diff": "inline-diff"}, raw_dir) == "inline-diff"
    old_patch = raw_dir / "diff-proj-c1-deadbeef1234.patch"
    old_patch.write_text("old-patch-body", encoding="utf-8")
    assert read_diff({"diff": "", "diff_file": old_patch.name}, raw_dir) == "old-patch-body"


def test_a_missing_diff_file_says_so(tmp_path: Path) -> None:
    raw_dir = tmp_path / "raw"
    raw_dir.mkdir()
    assert read_diff({"diff": "", "diff_file": "diff-missing0000.patch"}, raw_dir) is None
