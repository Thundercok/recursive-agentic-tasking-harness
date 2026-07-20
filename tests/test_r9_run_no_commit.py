"""`rat run` (worktree by default) in a fresh `git init` with no commit runs in the folder, as it does outside git,
instead of crashing on `git worktree add`."""
from __future__ import annotations

import subprocess
from pathlib import Path

from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.engine import WakeupEngine


class _Fake:
    name = "fake"

    def run(self, task, workdir, budget, **kw):
        (Path(workdir) / "made.txt").write_text("x\n")
        return AgentResult(stdout="ok", stderr="", exit_code=0, diff="", response_text="ok", agent_name="fake")


def test_execute_once_in_repo_without_commit(tmp_path: Path, monkeypatch):
    proj = tmp_path / "p"
    proj.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=proj, check=True)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "s"))
    monkeypatch.setattr("rat.turn_adapter.build_adapter", lambda *a, **k: (_Fake(), None))
    out = eng.execute_once("ollama", "make a file", proj, use_worktree=True)
    assert out.result.exit_code == 0
    assert out.worktree_path is None
    assert (proj / "made.txt").is_file()


def test_bg_chat_turn_still_refuses_without_a_commit(tmp_path: Path, monkeypatch):
    import pytest

    proj = tmp_path / "p"
    proj.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=proj, check=True)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "s"))
    monkeypatch.setattr("rat.turn_adapter.build_adapter", lambda *a, **k: (_Fake(), None))
    with pytest.raises(RuntimeError, match="no commit"):
        eng.execute_once("ollama", "make a file", proj, use_worktree=True, require_worktree=True)
    assert not (proj / "made.txt").exists()
