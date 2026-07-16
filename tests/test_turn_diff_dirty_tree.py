"""A turn in a repo holding the user's own uncommitted edits: the run record, the verifier and web undo see only
what the agent changed. The recorded diff used to be against HEAD, so web undo also reverted the user's work."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

from rat import turn_adapter
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.outcomes import RouteDecision
from rat.worktree import capture_diff, find_recorded_diff, undo_patch


def _setup(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setenv("RAT_FIX_CHECK", "0")
    repo = tmp_path / "repo"
    repo.mkdir()
    g = lambda *a: subprocess.run(["git", *a], cwd=repo, check=True, capture_output=True)  # noqa: E731
    g("init", "-q")
    (repo / "a.py").write_text("A = 1\n")
    (repo / "z.py").write_text("Z = 1\n")
    g("add", ".")
    g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "i")
    (repo / "z.py").write_text("Z = 'my own unsaved work'\n")

    def fake_call(pool, adp, agent, prompt, run_dir, budget, **kw):
        (run_dir / "a.py").write_text("A = 2\n")
        claim = "Updated z.py to the new value."
        return AgentResult(stdout="", stderr="", exit_code=0, diff=capture_diff(run_dir), agent_name="claude_code",
                           reported_claims=[claim], response_text=claim), 0

    monkeypatch.setattr(turn_adapter, "call_adapter", fake_call)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr(eng, "choose_agent", lambda prompt="", preferred=None, **_kw: RouteDecision("claude", "t", ()))
    st = eng.store.load_state()
    out = eng.execute_chat_turn("set A to 2", repo, "c1", st, pinned_agent="claude", extract_state=False)
    return eng, repo, out


def test_recorded_diff_is_the_turns_own(tmp_path: Path, monkeypatch):
    _eng, _repo, out = _setup(tmp_path, monkeypatch)
    raw = json.loads(Path(out.raw_path).read_text(encoding="utf-8"))
    assert "a.py" in raw["diff"] and "z.py" not in raw["diff"]


def test_edit_claim_on_a_file_only_the_user_changed_is_flagged(tmp_path: Path, monkeypatch):
    _eng, _repo, out = _setup(tmp_path, monkeypatch)
    assert out.verdict.status == "low"
    assert any("file_not_in_diff(z.py)" in c for c in out.verdict.unsupported_claims)


def test_web_undo_keeps_the_users_own_edit(tmp_path: Path, monkeypatch):
    eng, repo, out = _setup(tmp_path, monkeypatch)
    full = find_recorded_diff(eng.cfg.raw_dir, out.result.diff, out.task_id)
    assert full is not None
    assert undo_patch(repo, full, apply=True) == (True, "")
    assert (repo / "a.py").read_text() == "A = 1\n"
    assert (repo / "z.py").read_text() == "Z = 'my own unsaved work'\n"
