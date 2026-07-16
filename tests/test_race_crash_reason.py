from pathlib import Path

import pytest

from rat.config import WakeupConfig
from rat.engine import WakeupEngine


def test_all_lanes_crashing_says_why_each_crashed(tmp_path: Path, monkeypatch) -> None:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))

    def behave(agent, *a, **k):
        if agent == "claude":
            raise RuntimeError("fatal: not a git repository")
        raise OSError("disk full")

    monkeypatch.setattr(eng, "execute_once", behave)
    events: list[dict] = []
    with pytest.raises(RuntimeError) as err:
        eng.execute_race(["claude", "agy"], "p", tmp_path, on_event=events.append)
    msg = str(err.value)
    assert "claude: fatal: not a git repository" in msg
    assert "agy: disk full" in msg
    assert any("not a git repository" in e.get("detail", "") for e in events)
