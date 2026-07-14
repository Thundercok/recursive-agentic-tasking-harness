"""A worktree turn started in a subfolder of a repo runs in that subfolder of a worktree, not in the user's tree."""
from __future__ import annotations

import subprocess
from pathlib import Path

from rat.adapters.base import AgentResult
from rat.worktree import TaskWorktree, capture_diff, cleanup_worktree


def test_worktree_turn_from_repo_subfolder_leaves_user_tree_alone(tmp_path: Path, monkeypatch) -> None:
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine

    repo = tmp_path / "repo"
    (repo / "app").mkdir(parents=True)
    g = lambda *a: subprocess.run(["git", *a], cwd=repo, check=True, capture_output=True, text=True)  # noqa: E731
    g("init", "-q")
    g("config", "user.email", "a@b")
    g("config", "user.name", "t")
    (repo / "app" / "main.py").write_text("x = 1\n")
    g("add", "-A")
    g("commit", "-qm", "i")
    seen = {}

    class FakeAdapter:
        name = "fake"

        def run(self, _task, workdir: Path, _budget, **_hooks):
            seen["dir"] = workdir
            (workdir / "main.py").write_text("x = 2\n")
            return AgentResult(stdout="", stderr="", exit_code=0, diff=capture_diff(workdir), agent_name="fake")

    monkeypatch.setattr("rat.engine.get_adapter", lambda *_a, **_kw: FakeAdapter())
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    out = eng.execute_once("fake", "edit", repo / "app", use_worktree=True)
    try:
        assert (repo / "app" / "main.py").read_text() == "x = 1\n"
        assert out.worktree_path is not None
        assert seen["dir"] == out.worktree_path / "app"
        assert (out.worktree_path / "app" / "main.py").read_text() == "x = 2\n"
    finally:
        if out.worktree_path is not None:
            cleanup_worktree(TaskWorktree(repo, out.worktree_path, out.worktree_branch or ""))
