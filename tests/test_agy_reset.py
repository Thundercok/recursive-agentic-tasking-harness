"""A cold/surgical reset on an agy lane must start a fresh agy conversation, not resume the old one."""
from __future__ import annotations

from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.outcomes import RouteDecision, TurnOutcome
from rat.verifier import VerificationReport


def _engine(tmp_path, monkeypatch, lane):
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setenv("RAT_ROTATE_TOKENS", "100000")
    monkeypatch.setenv("RAT_FIX_CHECK", "0")
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr(eng, "choose_agent", lambda prompt="", preferred=None, **_kw: RouteDecision(lane, "t", ()))
    return eng


def test_agy_reset_passes_no_conversation(tmp_path, monkeypatch):
    eng = _engine(tmp_path, monkeypatch, "agy-gemini")
    sizes = iter([150_000, 40_000])
    seen: list = []

    def fake_once(agent, prompt, conversation_id=None, **_kw):
        seen.append(conversation_id)
        res = AgentResult(stdout="ok", stderr="", exit_code=0, diff="", agent_name=agent, context_tokens=next(sizes),
                          conversation_id=conversation_id or f"conv-{len(seen)}")
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", f"ans {len(seen)}")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    st = eng.store.load_state()
    eng.store.set_conversation_id(tmp_path, "agy-gemini", "conv-old", st, chat_id="c1")
    eng.execute_chat_turn("turn 1", tmp_path, "c1", st, pinned_agent="agy-gemini", extract_state=False)
    second = eng.execute_chat_turn("turn 2", tmp_path, "c1", st, pinned_agent="agy-gemini", extract_state=False)
    assert seen[0] == "conv-old"
    assert seen[1] is None, f"reset resumed {seen[1]!r}"
    assert second.rotated_from_tokens == 150_000


def test_warm_pool_restarts_on_fresh_request(tmp_path, monkeypatch):
    """A warm session that holds a conversation is closed and replaced when the engine asks for none."""
    from rat import warm_pool as wp
    from rat.adapters.base import Budget

    made: list = []

    class FakeSession:
        def __init__(self, **kw):
            self.conversation_id = kw.get("conversation_id") or f"new-{len(made)}"
            self.config_sig = (str(kw["workdir"].resolve()), kw["eff_model"] or "", kw.get("eff_effort") or "", kw["cli_mode"], kw["lean_mode"])
            self.alive = True
            self.closed = False
            made.append(self)

        def close(self):
            self.alive = False
            self.closed = True

        def run_turn(self, **_kw):
            return AgentResult(stdout="", stderr="", exit_code=0, diff="", agent_name="agy-gemini"), 0

    monkeypatch.setattr(wp, "WarmAgySession", FakeSession)
    monkeypatch.setattr(wp, "resolve_agy_model_and_effort", lambda m, e: (m, e))
    monkeypatch.setattr(wp, "agy_cli_mode", lambda m: m)
    pool = wp.WarmProcessPool()
    args = dict(skey="p:c1", binary="agy", agent_name="agy-gemini", workdir=tmp_path, model="m", effort=None,
                mode="build", lean_mode=True, prompt="x", budget=Budget())
    pool.run_turn(conversation_id=None, **args)
    pool.run_turn(conversation_id=made[0].conversation_id, **args)
    assert len(made) == 1  # same conversation: the process is reused
    pool.run_turn(conversation_id=None, **args)  # a reset asks for a fresh conversation
    assert len(made) == 2 and made[0].closed
    assert made[1].conversation_id != made[0].conversation_id
