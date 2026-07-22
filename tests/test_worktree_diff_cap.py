"""Huge diffs must be capped so archiving hundreds of files cannot OOM or bloat raw logs."""
from __future__ import annotations

import subprocess

from rat import worktree


def _init_repo(tmp_path):
    subprocess.run(["git", "init"], cwd=tmp_path, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "t@example.com"], cwd=tmp_path, check=True)
    subprocess.run(["git", "config", "user.name", "t"], cwd=tmp_path, check=True)
    (tmp_path / "a.txt").write_text("seed\n", encoding="utf-8")
    subprocess.run(["git", "add", "a.txt"], cwd=tmp_path, check=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=tmp_path, check=True, capture_output=True)


def test_small_diff_not_truncated(tmp_path, monkeypatch):
    _init_repo(tmp_path)
    monkeypatch.setattr(worktree, "MAX_DIFF_BYTES", 4096)
    (tmp_path / "a.txt").write_text("seed\nline2\n", encoding="utf-8")
    diff = worktree.capture_diff(tmp_path)
    assert "+line2" in diff
    assert "diff truncated" not in diff


def test_large_diff_truncated_on_line_boundary(tmp_path, monkeypatch):
    _init_repo(tmp_path)
    monkeypatch.setattr(worktree, "MAX_DIFF_BYTES", 512)
    (tmp_path / "big.txt").write_text("".join(f"row-{i:04d}-xxxxxxxxxxxx\n" for i in range(200)), encoding="utf-8")
    diff = worktree.capture_diff(tmp_path)
    marker = "... (diff truncated at 512 bytes)\n"
    assert diff.endswith(marker)
    body = diff[: -len(marker)]
    assert body.endswith("\n")
    assert len(body.encode("utf-8")) <= 512


def test_diff_between_respects_cap(tmp_path, monkeypatch):
    _init_repo(tmp_path)
    before = worktree.snapshot_tree(tmp_path)
    assert before is not None
    (tmp_path / "big.txt").write_text("".join(f"line-{i:04d}\n" for i in range(500)), encoding="utf-8")
    after = worktree.snapshot_tree(tmp_path)
    assert after is not None
    monkeypatch.setattr(worktree, "MAX_DIFF_BYTES", 300)
    diff = worktree.diff_between(tmp_path, before, after)
    assert diff.endswith("... (diff truncated at 300 bytes)\n")
    assert len(diff.encode("utf-8")) < 400
