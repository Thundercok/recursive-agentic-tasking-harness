"""/split must not spend the planner's quota when the editor lane cannot run."""
from __future__ import annotations

import pytest

from rat.config import WakeupConfig
from rat.engine import WakeupEngine


def test_split_stops_before_planning_when_the_editor_is_not_installed(tmp_path, monkeypatch) -> None:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    calls: list[str] = []
    eng.execute_chat_turn = lambda *a, **kw: calls.append(kw.get("pinned_agent"))  # type: ignore[method-assign]

    def route(prompt="", preferred=None, **kw):
        if preferred == "agy-cheap":
            raise RuntimeError("Agent `agy-cheap` requires `agy` on PATH.")
        return None

    monkeypatch.setattr(eng, "choose_agent", route)
    with pytest.raises(RuntimeError, match="agy"):
        eng.execute_split("add a flag", tmp_path, "c", None, planner="claude", editor="agy-cheap")
    assert calls == []
