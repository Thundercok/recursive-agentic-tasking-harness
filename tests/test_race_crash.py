from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import engine as engine_mod
from rat.config import WakeupConfig
from rat.engine import WakeupEngine


def _outcome():
    return SimpleNamespace(result=SimpleNamespace(exit_code=0), verdict=SimpleNamespace(status="verified"),
                           worktree_path=None, worktree_branch=None)


def _engine(tmp_path: Path, monkeypatch, behaviour):
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr(eng, "execute_once", lambda agent, *a, **k: behaviour(agent))
    monkeypatch.setattr(engine_mod, "score_candidate", lambda o: 1)
    return eng


def test_one_crashing_lane_does_not_lose_the_others(tmp_path, monkeypatch) -> None:
    good = _outcome()

    def behave(agent):
        if agent == "bad":
            raise RuntimeError("boom")
        return good

    events = []
    eng = _engine(tmp_path, monkeypatch, behave)
    outcomes, winner = eng.execute_race(["bad", "ok"], "p", tmp_path, on_event=events.append)
    assert outcomes == [good] and winner is good
    assert any(e.get("lane") == "bad" and e.get("laneStatus") == "error" for e in events)
    assert events[-1]["completedLanes"] == 2


def test_all_lanes_crashing_raises_clearly(tmp_path, monkeypatch) -> None:
    def behave(agent):
        raise RuntimeError("boom")

    eng = _engine(tmp_path, monkeypatch, behave)
    with pytest.raises(RuntimeError, match="every race lane crashed"):
        eng.execute_race(["a", "b"], "p", tmp_path)
