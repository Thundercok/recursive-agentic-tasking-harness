"""Tests for unpinned Claude Code haiku -> sonnet escalation on failure."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from rat.adapters.base import AgentResult
from rat.engine import WakeupEngine
from rat.outcomes import TurnOutcome
from rat.verifier import VerificationReport


def _outcome(agent: str = "claude_code", exit_code: int = 1, status: str = "rejected", tokens: int = 1000,
             stopped_reason: str = ""):
    res = AgentResult(stdout="", stderr="", exit_code=exit_code, diff="", agent_name=agent, tokens=tokens,
                      stopped_reason=stopped_reason)
    return TurnOutcome("t", res, VerificationReport(status=status), Path("raw"), "")


def _engine(monkeypatch, tmp_path: Path):
    eng = object.__new__(WakeupEngine)
    eng.cfg = SimpleNamespace(state_dir=tmp_path)
    calls = []

    def fake_exec(prompt, workdir, *args, **kwargs):
        calls.append((args, kwargs))
        if len(calls) == 1:
            return _outcome(exit_code=1, status="rejected")
        return _outcome(exit_code=0, status="verified")

    monkeypatch.setattr(eng, "_execute_chat_turn", fake_exec)
    return eng, calls


def test_failed_unpinned_haiku_escalates_once_to_sonnet(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.delenv("RAT_CLAUDE_DEFAULT_MODEL", raising=False)
    eng, calls = _engine(monkeypatch, tmp_path)
    switched = []
    out = eng.execute_chat_turn("fix bug", tmp_path, "c1", object(), on_switch=lambda *a: switched.append(a))
    assert len(calls) == 2
    assert calls[1][1]["model"] == "sonnet"
    assert calls[1][1]["role"] == "escalation"
    assert calls[1][1]["pinned_agent"] == "claude_code"
    assert switched == [("claude_code", "claude_code", "sonnet", "haiku failed")]
    assert out.verdict.status == "verified"


def test_positional_pinned_agent_does_not_collide(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.delenv("RAT_CLAUDE_DEFAULT_MODEL", raising=False)
    eng, calls = _engine(monkeypatch, tmp_path)
    out = eng.execute_chat_turn("fix bug", tmp_path, "c1", object(), "claude")
    assert len(calls) == 2
    assert calls[1][0][2] == "claude_code"
    assert calls[1][1]["model"] == "sonnet"
    assert out.verdict.status == "verified"


def test_pinned_model_does_not_escalate(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.delenv("RAT_CLAUDE_DEFAULT_MODEL", raising=False)
    eng, calls = _engine(monkeypatch, tmp_path)
    eng.execute_chat_turn("fix bug", tmp_path, "c1", object(), model="sonnet")
    assert len(calls) == 1


def test_cap_stop_does_not_escalate_model(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.delenv("RAT_CLAUDE_DEFAULT_MODEL", raising=False)
    eng = object.__new__(WakeupEngine)
    eng.cfg = SimpleNamespace(state_dir=tmp_path)
    calls = []

    def fake_exec(prompt, workdir, *args, **kwargs):
        calls.append(kwargs)
        return _outcome(exit_code=1, status="low", stopped_reason="turn_cap")

    monkeypatch.setattr(eng, "_execute_chat_turn", fake_exec)
    eng.execute_chat_turn("fix bug", tmp_path, "c1", object())
    # Auto-continue may retry once on turn_cap, but must never escalate to sonnet.
    assert all(kw.get("role") != "escalation" and kw.get("model") != "sonnet" for kw in calls)
