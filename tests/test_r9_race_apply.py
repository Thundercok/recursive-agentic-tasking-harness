"""/race in the shell: the winning lane's worktree is what /apply applies afterwards."""
from __future__ import annotations

import time
from pathlib import Path
from types import SimpleNamespace

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager


def _wait(pred, timeout: float = 5.0) -> bool:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if pred():
            return True
        time.sleep(0.02)
    return pred()


def test_race_winner_is_pending_for_apply(tmp_path: Path):
    proj = tmp_path / "p"
    proj.mkdir()
    wt = tmp_path / "wt"
    wt.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    m = ExecutionManager(eng, SessionManager(eng.store))
    diff = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n"
    winner = SimpleNamespace(worktree_path=wt, worktree_branch="rat-task/w", response_text="done",
                             result=SimpleNamespace(exit_code=0, diff=diff))
    m.application.execute = lambda req, on_event=None: SimpleNamespace(native_result=([winner], winner))
    assert m.submit_race(proj, "c1", ["claude", "agy-claude"], "fix it")
    assert _wait(lambda: m.working_count() == 0)
    got = m.sessions.get_last_worktree(proj.resolve(), "c1")
    assert got is not None and got[0] == wt and got[2] == diff
