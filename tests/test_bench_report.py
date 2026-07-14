"""/bench scorecard: renders when the winner kept a worktree, and scores the last test run in the log."""
from __future__ import annotations

from pathlib import Path

from rat.bench import BenchReport, BenchRow, format_bench_report


def test_scorecard_names_the_preserved_winner_branch() -> None:
    row = BenchRow("claude", "t1", "verified", 0, 12.0, 1000, 1, 3, 1, "ok (100%)", 100.0, "rat/bench-claude", winner=True)
    rep = BenchReport("add x", (row,), "claude", Path("/tmp/wt"), "rat/bench-claude", "diff --git a/x b/x\n+y\n")
    out = format_bench_report(rep)
    assert "winner worktree preserved (rat/bench-claude)" in out


def test_score_uses_the_last_test_run_and_the_check_wins() -> None:
    from rat.bench import _score_test_output

    ev = "$ pytest -q\n3 failed, 39 passed in 2.1s\n... fixing ...\n$ pytest -q\n42 passed in 2.0s\n"
    assert _score_test_output(ev, 0, None) == ("42/42 pass (100%)", 100.0)
    # RAT's own check run outranks what the agent's log claims
    assert _score_test_output(ev, 0, False) == ("check fail (0%)", 0.0)
    assert _score_test_output("1 failed, 9 passed\n", 0, True) == ("check ok (100%)", 100.0)
    assert _score_test_output("1 failed, 9 passed\n", 1, False) == ("9/10 pass (90%)", 90.0)
