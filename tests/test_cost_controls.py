"""Cost controls: Claude default effort, explore hint, and a fresh thread after a turn-cap stop."""
from __future__ import annotations

import sys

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


def test_turn_cap_keeps_conversation(tmp_path, monkeypatch):
    assert _run(_engine(tmp_path, monkeypatch), tmp_path, monkeypatch, "turn_cap") == "conv-old"


def test_normal_turn_keeps_conversation(tmp_path, monkeypatch):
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


def test_capped_turn_continues_once_on_the_same_thread_then_stops(tmp_path, monkeypatch):
    from rat.model_ladder import CONTINUE_PROMPT

    eng = _engine(tmp_path, monkeypatch)
    monkeypatch.delenv("RAT_AUTO_CONTINUE", raising=False)
    prompts: list[str] = []
    convs: list[str | None] = []

    def fake_once(agent, prompt, conversation_id=None, **_kw):
        prompts.append(prompt)
        convs.append(conversation_id)
        res = AgentResult(stdout="ok", stderr="", exit_code=1, diff="", agent_name=agent,
                          conversation_id="conv-1", stopped_reason="turn_cap")
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", f"part {len(prompts)}")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    st = eng.store.load_state()
    out = eng.execute_chat_turn("t1", tmp_path, "c1", st, pinned_agent="claude", extract_state=False)
    # one continue round, on the thread the capped run left; a second cap stops instead of looping
    assert len(prompts) == 2 and CONTINUE_PROMPT in prompts[1] and convs[1] == "conv-1"
    assert out.result.stopped_reason == "turn_cap"


def test_one_user_turn_counts_as_at_most_one_failure(tmp_path, monkeypatch):
    """haiku fails, the sonnet retry fails, the check-fix retry fails: still one failed user turn, so the 3-failure
    reset waits for the user's third failed turn, not their second."""
    monkeypatch.setenv("RAT_LADDER", "off")
    monkeypatch.setenv("RAT_FIX_CHECK", "1")
    monkeypatch.setenv("RAT_ESCALATE_CHECK", "0")
    monkeypatch.delenv("RAT_FAIL_STREAK", raising=False)
    monkeypatch.delenv("RAT_CLAUDE_DEFAULT_MODEL", raising=False)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setenv("RAT_AUTO_CONTINUE", "0")
    monkeypatch.setattr(eng, "choose_agent", lambda prompt="", preferred=None, **_kw: RouteDecision("claude", "t", ()))
    eng.store.set_check_cmd(tmp_path, f'"{sys.executable}" -c "import sys; sys.exit(1)"')
    roles: list[str] = []

    def fake_once(agent, prompt, conversation_id=None, **kw):
        roles.append((kw.get("call_meta") or {}).get("role", "?"))
        n = len(roles)
        (tmp_path / "edited.py").write_text(f"x = {n}\n")
        code = 1 if roles[-1] == "primary" else 0  # a crash goes to sonnet, a red check to the fix
        res = AgentResult(stdout="x", stderr="", exit_code=code, diff=f"+x = {n}", agent_name=agent, context_tokens=1000,
                          conversation_id=conversation_id or "conv-new")
        return TurnOutcome("t", res, VerificationReport(status="rejected"), tmp_path / "raw", "no")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    st = eng.store.load_state()
    eng.store.set_conversation_id(tmp_path, "claude", "conv-old", st, chat_id="c1")
    kept = []
    for i in range(3):
        eng.execute_chat_turn(f"fix bug {i}", tmp_path, "c1", st, pinned_agent="claude", mode="build",
                              extract_state=False)
        kept.append(eng.store.get_conversation_id(tmp_path, "claude", st, chat_id="c1"))
    assert roles[:3] == ["primary", "escalation", "check_fix"]  # each user turn made three failing calls
    assert kept[0] == "conv-old" and kept[1] == "conv-old" and kept[2] is None
