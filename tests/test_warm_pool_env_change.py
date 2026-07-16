"""A warm agy process restarts when the project's .env changes, so the agent's commands see the new keys."""
from __future__ import annotations

from pathlib import Path

from rat import envfile, warm_pool
from rat.adapters.base import AgentResult, Budget


def test_env_change_restarts_the_warm_session(tmp_path: Path, monkeypatch) -> None:
    started: list[dict] = []

    def fake_start(self) -> None:
        started.append(dict(envfile.read(self.workdir)))
        self.alive = True
        self.proc = None

    def fake_run(self, prompt, workdir, budget, **kw):
        return AgentResult(stdout="", stderr="", exit_code=0, diff="", agent_name="agy-claude"), 0

    monkeypatch.setattr(warm_pool.WarmAgySession, "_start", fake_start)
    monkeypatch.setattr(warm_pool.WarmAgySession, "run_turn", fake_run)
    monkeypatch.setattr(warm_pool.WarmAgySession, "close", lambda self: setattr(self, "alive", False))
    pool = warm_pool.WarmProcessPool()
    kw = dict(skey="k", binary="agy", agent_name="agy-claude", workdir=tmp_path, model=None, effort=None,
              mode="build", lean_mode=True, conversation_id=None, prompt="hi", budget=Budget(max_seconds=5))
    envfile.set_key(tmp_path, "DATABASE_URL", "postgres://old")
    pool.run_turn(**kw)
    pool.run_turn(**kw)
    assert len(started) == 1  # unchanged .env: the warm process is reused
    envfile.set_key(tmp_path, "DATABASE_URL", "postgres://new")
    pool.run_turn(**kw)
    assert len(started) == 2 and started[-1]["DATABASE_URL"] == "postgres://new"
