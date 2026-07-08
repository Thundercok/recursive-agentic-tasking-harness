"""escalation.escalate_local: a low-confidence local answer is retried on a cloud lane; every failure keeps the local one."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import escalation
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.outcomes import RouteDecision, TurnOutcome
from rat.store import WorkspaceStore
from rat.verifier import VerificationReport


def _outcome(agent: str, text: str, exit_code: int = 0) -> TurnOutcome:
    res = AgentResult(stdout=text, stderr="", exit_code=exit_code, diff="", agent_name=agent)
    return TurnOutcome("t", res, VerificationReport(status="verified"), Path("raw"), text)


class _Engine:
    def __init__(self, tmp_path: Path, cloud: RouteDecision | Exception, cloud_outcome: TurnOutcome | Exception):
        self.store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
        self._cloud, self._cloud_outcome, self.calls = cloud, cloud_outcome, []

    def choose_agent(self, **kw):
        if isinstance(self._cloud, Exception):
            raise self._cloud
        return self._cloud

    def execute_once(self, **kw):
        self.calls.append(kw)
        if isinstance(self._cloud_outcome, Exception):
            raise self._cloud_outcome
        return self._cloud_outcome


def _run(tmp_path, monkeypatch, *, label="low", cloud=None, cloud_outcome=None, auto_escalate=True, cancelled=False,
         triaged=True, agent="ollama"):
    monkeypatch.setattr(escalation, "assess_local_confidence", lambda p, r: (label, "unsure"))
    cloud = cloud if cloud is not None else RouteDecision("claude", "t", ())
    eng = _Engine(tmp_path, cloud, cloud_outcome if cloud_outcome is not None else _outcome("claude", "cloud answer"))
    local = _outcome("ollama", "local answer")
    tc = SimpleNamespace(state_block="", proj_instructions="", radar_block="", eff_bypass=False)
    decision = RouteDecision("ollama", "t", (), triaged_local=triaged, task_tier="light")
    res = escalation.escalate_local(
        eng, local, agent, decision, "what is TCP?", tmp_path, "x", eng.store.load_state(), "key", "build", tc,
        recent_turns=[], history_chars=8000, turn_id="t1", cancelled=cancelled, auto_escalate=auto_escalate,
        effort=None, on_delta=None, on_tool=None, cancel_event=None,
    )
    return res, eng, local


def test_a_confident_local_answer_stays(tmp_path, monkeypatch) -> None:
    res, eng, local = _run(tmp_path, monkeypatch, label="verified")
    assert res.outcome is local and res.agent == "ollama" and res.escalated_from is None
    assert res.label == "verified" and not eng.calls


def test_a_low_confidence_answer_moves_to_the_cloud_lane(tmp_path, monkeypatch) -> None:
    res, eng, _ = _run(tmp_path, monkeypatch)
    assert res.agent == "claude" and res.escalated_from == "ollama" and res.outcome.response_text == "cloud answer"
    assert res.label == "" and res.note.startswith("auto-escalated from local")
    assert eng.calls[0]["call_meta"]["role"] == "escalation"


@pytest.mark.parametrize("kw", [{"auto_escalate": False}, {"cancelled": True}, {"triaged": False}, {"agent": "claude"}])
def test_no_escalation_when_off_cancelled_not_triaged_or_not_local(tmp_path, monkeypatch, kw) -> None:
    res, eng, local = _run(tmp_path, monkeypatch, **kw)
    assert res.outcome is local and not eng.calls and res.escalated_from is None


def test_no_cloud_lane_keeps_the_local_answer_and_says_why(tmp_path, monkeypatch) -> None:
    res, _, local = _run(tmp_path, monkeypatch, cloud=RuntimeError("none"))
    assert res.outcome is local and "escalation unavailable: none" in res.note
    res, _, local = _run(tmp_path, monkeypatch, cloud=RouteDecision("ollama", "t", ()))
    assert res.outcome is local and "no cloud agent" in res.note


def test_a_failing_cloud_run_keeps_the_local_answer(tmp_path, monkeypatch) -> None:
    res, _, local = _run(tmp_path, monkeypatch, cloud_outcome=_outcome("claude", "boom", exit_code=2))
    assert res.outcome is local and res.agent == "ollama" and "failed (exit 2)" in res.note
    res, _, local = _run(tmp_path, monkeypatch, cloud_outcome=OSError("down"))
    assert res.outcome is local and "failed: down" in res.note
