"""Cost controls: Claude default effort, explore hint, and a fresh thread after a turn-cap stop."""
from __future__ import annotations

from rat.adapters import claude_code
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.engine import WakeupEngine, claude_default_effort
from rat.outcomes import RouteDecision, TurnOutcome
from rat.verifier import VerificationReport


def test_default_effort_and_overrides(monkeypatch):
    monkeypatch.delenv("RAT_CLAUDE_DEFAULT_EFFORT", raising=False)
    assert claude_default_effort() == "medium"
    monkeypatch.setenv("RAT_CLAUDE_DEFAULT_EFFORT", "high")
    assert claude_default_effort() == "high"
    monkeypatch.setenv("RAT_CLAUDE_DEFAULT_EFFORT", "cli")
    assert claude_default_effort() is None


def test_explore_hint_in_system_prompt(tmp_path, monkeypatch):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    monkeypatch.delenv("RAT_CLAUDE_USER", raising=False)
    monkeypatch.delenv("RAT_EXPLORE_HINT", raising=False)
    args = claude_code._settings_args()
    assert claude_code.EXPLORE_HINT in args[args.index("--append-system-prompt") + 1]
    monkeypatch.setenv("RAT_EXPLORE_HINT", "0")
    assert "--append-system-prompt" not in claude_code._settings_args()


def _engine(tmp_path, monkeypatch):
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setenv("RAT_FIX_CHECK", "0")
    monkeypatch.setenv("RAT_AUTO_CONTINUE", "0")
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr(eng, "choose_agent", lambda prompt="", preferred=None, **_kw: RouteDecision("claude", "t", ()))
    return eng


def _run(eng, tmp_path, monkeypatch, stopped):
    seen: list = []

    def fake_once(agent, prompt, conversation_id=None, **_kw):
        seen.append(conversation_id)
        res = AgentResult(stdout="ok", stderr="", exit_code=0, diff="", agent_name=agent, context_tokens=1000,
                          conversation_id=conversation_id or "conv-new", stopped_reason=stopped if len(seen) == 1 else None)
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", "ans")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    st = eng.store.load_state()
    eng.store.set_conversation_id(tmp_path, "claude", "conv-old", st, chat_id="c1")
    eng.execute_chat_turn("t1", tmp_path, "c1", st, pinned_agent="claude", extract_state=False)
    return eng.store.get_conversation_id(tmp_path, "claude", st, chat_id="c1")


def test_turn_cap_clears_conversation(tmp_path, monkeypatch):
    monkeypatch.delenv("RAT_CAP_RESET", raising=False)
    assert _run(_engine(tmp_path, monkeypatch), tmp_path, monkeypatch, "turn_cap") is None


def test_turn_cap_reset_can_be_disabled(tmp_path, monkeypatch):
    monkeypatch.setenv("RAT_CAP_RESET", "0")
    assert _run(_engine(tmp_path, monkeypatch), tmp_path, monkeypatch, "turn_cap") == "conv-old"


def test_normal_turn_keeps_conversation(tmp_path, monkeypatch):
    monkeypatch.delenv("RAT_CAP_RESET", raising=False)
    assert _run(_engine(tmp_path, monkeypatch), tmp_path, monkeypatch, None) == "conv-old"


def _fail_run(eng, tmp_path, monkeypatch, n):
    monkeypatch.setenv("RAT_CLAUDE_DEFAULT_MODEL", "cli")  # one run per turn: no haiku->sonnet retry in the streak
    def fake_once(agent, prompt, conversation_id=None, **_kw):
        res = AgentResult(stdout="x", stderr="boom", exit_code=1, diff="", agent_name=agent, context_tokens=1000,
                          conversation_id=conversation_id or "conv-new")
        return TurnOutcome("t", res, VerificationReport(status="rejected"), tmp_path / "raw", "no")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    st = eng.store.load_state()
    eng.store.set_conversation_id(tmp_path, "claude", "conv-old", st, chat_id="c1")
    out = []
    for i in range(n):
        eng.execute_chat_turn(f"t{i}", tmp_path, "c1", st, pinned_agent="claude", extract_state=False)
        out.append(eng.store.get_conversation_id(tmp_path, "claude", st, chat_id="c1"))
    return out


def test_failure_streak_starts_fresh_thread(tmp_path, monkeypatch):
    monkeypatch.delenv("RAT_FAIL_STREAK", raising=False)
    out = _fail_run(_engine(tmp_path, monkeypatch), tmp_path, monkeypatch, 3)
    assert out[0] == "conv-old" and out[1] == "conv-old" and out[2] is None


def test_failure_streak_can_be_disabled(tmp_path, monkeypatch):
    monkeypatch.setenv("RAT_FAIL_STREAK", "0")
    out = _fail_run(_engine(tmp_path, monkeypatch), tmp_path, monkeypatch, 4)
    assert out[-1] == "conv-old"


def test_capped_turn_continues_itself_then_stops(tmp_path, monkeypatch):
    eng = _engine(tmp_path, monkeypatch)
    monkeypatch.delenv("RAT_AUTO_CONTINUE", raising=False)
    prompts: list[str] = []

    def fake_once(agent, prompt, conversation_id=None, **_kw):
        prompts.append(prompt)
        capped = len(prompts) < 3  # the third round finishes
        res = AgentResult(stdout="ok", stderr="", exit_code=1 if capped else 0, diff="", agent_name=agent,
                          stopped_reason="turn_cap" if capped else None)
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", f"part {len(prompts)}")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    st = eng.store.load_state()
    out = eng.execute_chat_turn("t1", tmp_path, "c1", st, pinned_agent="claude", extract_state=False)
    assert len(prompts) == 3 and out.result.stopped_reason is None
