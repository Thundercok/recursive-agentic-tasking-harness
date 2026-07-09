"""Worktree turns must not leave directories, branches or gitlinks behind once their diff has been taken."""
from __future__ import annotations

import subprocess
from pathlib import Path

import rat.engine as engine_mod
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.session import SessionManager
from rat.worktree import capture_diff


def _git(proj: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=proj, capture_output=True, text=True, check=False).stdout


def _repo(tmp_path: Path) -> Path:
    proj = tmp_path / "proj"
    proj.mkdir()
    _git(proj, "init", "-q")
    _git(proj, "config", "user.email", "t@example.com")
    _git(proj, "config", "user.name", "t")
    (proj / "f.txt").write_text("1\n")
    _git(proj, "add", "-A")
    _git(proj, "commit", "-qm", "init")
    return proj


class _EditingAdapter:
    name = "ollama"

    def run(self, prompt, wd, *a, **k):
        (Path(wd) / "f.txt").write_text(prompt + "\n")
        return AgentResult(stdout="", stderr="", exit_code=0, diff=capture_diff(Path(wd)), agent_name="ollama")


def test_replaced_and_applied_worktrees_are_removed(tmp_path, monkeypatch):
    proj = _repo(tmp_path)
    monkeypatch.setattr(engine_mod, "get_adapter", lambda *a, **k: _EditingAdapter())
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store)
    for i in range(3):
        o = eng.execute_once("ollama", f"v{i}", proj, use_worktree=True)
        sm.set_last_worktree(proj, "c", o.worktree_path, o.worktree_branch, o.result.diff)
    # only the newest worktree is still pending
    assert len(_git(proj, "worktree", "list").strip().splitlines()) == 2
    # main tree shows no gitlinks for RAT's worktrees
    assert "Subproject commit" not in capture_diff(proj)
    assert "rat_worktrees" not in _git(proj, "status", "--porcelain")

    wt_path, _branch, diff = sm.get_last_worktree(proj, "c")
    subprocess.run(["git", "apply", "-"], cwd=proj, input=diff, text=True, check=True)
    sm.clear_last_worktree(proj, "c")
    assert len(_git(proj, "worktree", "list").strip().splitlines()) == 1
    assert _git(proj, "branch", "--list", "rat-task/*").strip() == ""
    assert not Path(wt_path).exists()
    assert (proj / "f.txt").read_text() == "v2\n"
