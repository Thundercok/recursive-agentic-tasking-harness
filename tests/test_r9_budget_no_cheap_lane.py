"""Budget in downgrade mode with no cheap lane installed: the turn is refused with why, instead of being pinned to
ollama and failing with "Agent `ollama` not found on PATH"."""
from __future__ import annotations

from pathlib import Path

import pytest

from rat.budget_guard import BudgetExceededError, ChatBudget, save_chat_budget
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.outcomes import RuntimeStatus
from rat.store import SessionTurn
from rat.turn_plan import check_budget


def _setup(tmp_path: Path, ollama: bool):
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "s"))
    eng.probe_runtimes = lambda: (  # type: ignore[method-assign]
        RuntimeStatus("claude", True, "/x/claude", True, "ready"),
        RuntimeStatus("ollama", ollama, "/x/ollama" if ollama else None, ollama, "ready" if ollama else "not installed"),
        RuntimeStatus("agy-claude", False, None, False, "not installed"),
    )
    cid = eng.store.create_chat(proj, eng.store.load_state())
    eng.store.append_turn(proj, SessionTurn.make("claude", "x", "y", "verified", tokens=300_000), chat_id=cid)
    save_chat_budget(eng.store, proj, cid, ChatBudget(cap_tokens=200_000, on_exceed="downgrade"))
    return eng, proj, cid


def _check(eng, proj, cid):
    return check_budget(eng.store, proj, cid, eng, "fix the parser bug", None, None,
                        bypass_budget=False, lean=False, role="primary")


def test_no_cheap_lane_refuses_with_reason(tmp_path: Path):
    eng, proj, cid = _setup(tmp_path, ollama=False)
    with pytest.raises(BudgetExceededError, match="no cheaper lane"):
        _check(eng, proj, cid)


def test_ollama_installed_still_downgrades(tmp_path: Path):
    eng, proj, cid = _setup(tmp_path, ollama=True)
    assert _check(eng, proj, cid).pinned_agent == "ollama"
