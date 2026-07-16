"""A resumed Claude session that no longer exists is dropped after the first failure, not after three."""
from __future__ import annotations

from pathlib import Path

from rat import turn_context as tcx
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.outcomes import TurnOutcome
from rat.store import WorkspaceStore
from rat.turn_budget import FailStreaks
from rat.verifier import VerificationReport


def test_missing_session_clears_the_conversation_at_once(tmp_path: Path) -> None:
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = tmp_path / "p"
    proj.mkdir()
    st = store.load_state()
    store.set_conversation_id(proj, "claude", "conv-old", st, chat_id="x")
    res = AgentResult(stdout="", stderr="No conversation found with session ID: conv-old\n", exit_code=1, diff="",
                      agent_name="claude", conversation_id="conv-old")
    outcome = TurnOutcome("t", res, VerificationReport(status="rejected", exit_code=1), Path("raw"), "")
    reasons: list[str] = []
    eff = tcx.settle_conversation(
        store, proj, st, "x", "key", "claude", outcome, conv_id="conv-old", cancelled=False, lean=False,
        fail_streaks=FailStreaks(), ledger_state_block="", proj_instructions="", r_hits=[], on_reset=reasons.append,
    )
    assert eff is None
    assert store.get_conversation_id(proj, "claude", st, chat_id="x") is None
    assert reasons == ["lost_session"]
