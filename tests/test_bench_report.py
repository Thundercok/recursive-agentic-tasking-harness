"""/bench scorecard: renders when the winner kept a worktree, and scores the last test run in the log."""
from __future__ import annotations

from pathlib import Path

from rat.bench import BenchReport, BenchRow, format_bench_report


def test_scorecard_names_the_preserved_winner_branch() -> None:
    row = BenchRow("claude", "t1", "verified", 0, 12.0, 1000, 1, 3, 1, "ok (100%)", 100.0, "rat/bench-claude", winner=True)
    rep = BenchReport("add x", (row,), "claude", Path("/tmp/wt"), "rat/bench-claude", "diff --git a/x b/x\n+y\n")
    out = format_bench_report(rep)
    assert "winner worktree preserved (rat/bench-claude)" in out
