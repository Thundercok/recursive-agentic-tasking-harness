"""Unit and engine integration tests for the cache- and health-aware ContextController."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

from agent_p_core.adapters.base import AgentResult
from agent_p_core.config import WakeupConfig
from agent_p_core.context_controller import (
    ContextInputs,
    build_working_set_seed,
    decide_context,
    idle_seconds_for_lane,
    prompt_overlap_score,
)
from agent_p_core.engine import WakeupEngine
from agent_p_core.health import ChatHealth
from agent_p_core.ledger import StateEvent
from agent_p_core.outcomes import RouteDecision, TurnOutcome
from agent_p_core.prompt_cache import clear_session_fingerprints
from agent_p_core.store import SessionTurn
from agent_p_core.verifier import VerificationReport


def _health(
    *,
    last_tokens: int = 80_000,
    syndrome: str = "healthy",
    cache_hit_pct: int = 90,
    signal_pct: int = 40,
) -> ChatHealth:
    return ChatHealth(
        level="ok" if syndrome == "healthy" else "drifting",
        turns=5,
        corrections=0,
        recent_corrections=0,
        verifier_flags=0,
        last_tokens=last_tokens,
        total_tokens=last_tokens,
        token_cap=180_000,
        remaining_tokens=max(0, 180_000 - last_tokens),
        tokens_exact=True,
        reason="test",
        syndrome=syndrome,  # type: ignore[arg-type]
        signal_pct=signal_pct,
        cache_hit_pct=cache_hit_pct,
    )


def test_warm_healthy_ask_keeps_thread(monkeypatch) -> None:
    monkeypatch.delenv("AGENT_P_CONTEXT_POLICY", raising=False)
    dec = decide_context(
        ContextInputs(
            lane="agy-claude",
            mode="ask",
            task_tier="routine",
            context_tokens=100_000,
            seed_tokens=4_000,
            idle_seconds=30.0,
            health=_health(last_tokens=100_000, syndrome="healthy", cache_hit_pct=92),
            prompt_overlap=0.5,
            active_files=("a.py", "b.py"),
            hard_cap=180_000,
            cache_known=True,
        )
    )
    assert dec.action == "keep"
    assert not dec.is_cold


def test_cold_cache_after_idle_resets_cheaply(monkeypatch) -> None:
    monkeypatch.delenv("AGENT_P_CONTEXT_POLICY", raising=False)
    dec = decide_context(
        ContextInputs(
            lane="agy-gemini",
            mode="build",
            task_tier="routine",
            context_tokens=45_000,
            seed_tokens=4_000,
            idle_seconds=480.0,  # 8 minutes > 5 min TTL
            health=_health(last_tokens=45_000, syndrome="healthy", cache_hit_pct=90),
            prompt_overlap=0.5,
            active_files=("engine.py",),
            hard_cap=180_000,
            has_working_set=True,
        )
    )
    assert dec.action == "cold_reset"
    assert dec.is_cold
    assert dec.net_saving >= 40_000
    assert "cache cold" in dec.reason


def test_warm_sludge_build_triggers_surgical_reset(monkeypatch) -> None:
    monkeypatch.delenv("AGENT_P_CONTEXT_POLICY", raising=False)
    dec = decide_context(
        ContextInputs(
            lane="agy-claude",
            mode="build",
            task_tier="complex",
            context_tokens=110_000,
            seed_tokens=4_000,
            idle_seconds=20.0,
            health=_health(last_tokens=110_000, syndrome="sludge", cache_hit_pct=90, signal_pct=9),
            prompt_overlap=0.4,
            active_files=("engine.py", "health.py"),
            hard_cap=180_000,
            cache_known=True,
            has_working_set=True,
        )
    )
    assert dec.action == "surgical_reset"
    assert not dec.is_cold
    assert dec.net_saving >= 80_000
    assert "sludge" in dec.reason


def test_warm_topic_shift_advises_subchat(monkeypatch) -> None:
    monkeypatch.delenv("AGENT_P_CONTEXT_POLICY", raising=False)
    dec = decide_context(
        ContextInputs(
            lane="agy-claude",
            mode="build",
            task_tier="routine",
            context_tokens=55_000,
            seed_tokens=4_000,
            idle_seconds=45.0,
            health=_health(last_tokens=55_000, syndrome="healthy", cache_hit_pct=90),
            prompt_overlap=0.0,
            active_files=("engine.py",),
            hard_cap=180_000,
            cache_known=True,
        )
    )
    assert dec.action == "isolate_subchat"
    assert "/sub" in dec.reason


def test_context_policy_env_switch_disables(monkeypatch) -> None:
    monkeypatch.setenv("AGENT_P_CONTEXT_POLICY", "0")
    dec = decide_context(
        ContextInputs(
            lane="agy-claude",
            mode="build",
            task_tier="complex",
            context_tokens=200_000,
            seed_tokens=4_000,
            idle_seconds=900.0,
            health=_health(last_tokens=200_000, syndrome="sludge"),
            prompt_overlap=0.0,
            active_files=(),
            hard_cap=120_000,
        )
    )
    assert dec.action == "keep"


def test_overlap_and_idle_helpers() -> None:
    now = datetime(2026, 12, 13, 16, 0, 0, tzinfo=timezone.utc)
    older = (now - timedelta(minutes=7)).isoformat(timespec="seconds")
    turns = [
        SessionTurn(timestamp=older, agent="agy-claude", prompt="refactor authentication middleware tokens", response="ok", verdict="verified"),
        SessionTurn(timestamp=older, agent="agy-claude", prompt="add unit tests for authentication middleware", response="ok", verdict="verified"),
    ]
    assert prompt_overlap_score("go, 1", turns) == 1.0  # short follow-up never falsely shifts
    assert prompt_overlap_score("deploy kubernetes ingress controller yaml", turns) < 0.08
    idle = idle_seconds_for_lane(turns, "agy-claude", now=now)
    assert idle is not None and 419.0 <= idle <= 421.0


def test_build_working_set_seed_bounds_and_sandbox(tmp_path: Path) -> None:
    (tmp_path / "mod.py").write_text("def compute_cost(x: int) -> int:\n    return x * 2\n", encoding="utf-8")
    digest = build_working_set_seed(tmp_path, ("../escape.py", "mod.py"), prompt="update compute_cost", max_tokens=500)
    assert "[WORKING SET DIGEST]" in digest
    assert "mod.py" in digest
    assert "compute_cost" in digest
    assert "escape.py" not in digest


def test_engine_cold_resets_agy_with_working_set_and_preserves_dedup(tmp_path: Path, monkeypatch) -> None:
    clear_session_fingerprints()
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setenv("AGENT_P_FIX_CHECK", "0")
    monkeypatch.setenv("AGENT_P_CACHE_TTL_SECONDS", "60")
    (tmp_path / "app.py").write_text("def handle_turn(x: int) -> int:\n    return x + 1\n", encoding="utf-8")

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr(eng, "choose_agent", lambda prompt="", preferred=None, **_kw: RouteDecision("agy-claude", "t", ()))

    calls: list[tuple[str | None, str]] = []

    def fake_once(agent, prompt, conversation_id=None, **_kw):
        calls.append((conversation_id, prompt))
        new_id = f"agy-conv-{len(calls)}" if conversation_id is None else conversation_id
        res = AgentResult(
            stdout="ok",
            stderr="",
            exit_code=0,
            diff="",
            agent_name=agent,
            context_tokens=50_000,
            conversation_id=new_id,
        )
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", f"ans {len(calls)}")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    st = eng.store.load_state()
    old_ts = (datetime.now(timezone.utc) - timedelta(minutes=10)).isoformat(timespec="seconds")
    eng.store.append_turn(
        tmp_path,
        SessionTurn(
            timestamp=old_ts,
            agent="agy-claude",
            prompt="edit app.py handle_turn",
            response="updated handle_turn",
            verdict="verified",
            context_tokens=50_000,
        ),
        chat_id="c1",
    )
    eng.store.set_conversation_id(tmp_path, "agy-claude", "agy-old", st, chat_id="c1")
    eng.store.append_ledger_events(tmp_path, [StateEvent(turn=1, type="file_touched", key="app.py", value="app.py", source="diff")], chat_id="c1")

    # Cold cache (>60s idle at 50k) -> resets agy-claude upstream conv and injects working-set digest
    out1 = eng.execute_chat_turn("extend handle_turn in app.py", tmp_path, "c1", st, pinned_agent="agy-claude", extract_state=False)
    assert out1.context_action == "cold_reset"
    assert out1.rotated_from_tokens == 50_000
    assert calls[0][0] is None  # fresh agy conversation
    assert "[WORKING SET DIGEST]" in calls[0][1]
    assert "handle_turn" in calls[0][1]
    assert (st.diet_stats or {}).get("handoff_saved_tokens", 0) > 0

    # Immediate next turn (warm, unchanged ledger) -> stays on new conv_id and skips unchanged ledger
    out2 = eng.execute_chat_turn("now add docstring to handle_turn", tmp_path, "c1", st, pinned_agent="agy-claude", extract_state=False)
    assert out2.context_action == "keep"
    assert calls[1][0] == "agy-conv-1"
    assert "[SESSION STATE LEDGER" not in calls[1][1]
    assert "[WORKING SET DIGEST]" not in calls[1][1]
