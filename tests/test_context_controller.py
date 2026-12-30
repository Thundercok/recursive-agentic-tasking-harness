"""Unit and engine integration tests for the cache- and health-aware ContextController."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.context_controller import (
    ContextInputs,
    build_working_set_seed,
    decide_context,
    idle_seconds_for_lane,
)
from rat.engine import WakeupEngine
from rat.health import ChatHealth
from rat.ledger import StateEvent
from rat.outcomes import RouteDecision, TurnOutcome
from rat.prompt_cache import clear_session_fingerprints
from rat.store import SessionTurn
from rat.verifier import VerificationReport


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
    monkeypatch.delenv("RAT_CONTEXT_POLICY", raising=False)
    dec = decide_context(
        ContextInputs(
            lane="agy-claude",
            mode="ask",
            task_tier="routine",
            context_tokens=100_000,
            seed_tokens=4_000,
            idle_seconds=30.0,
            health=_health(last_tokens=100_000, syndrome="healthy", cache_hit_pct=92),
            topic_shift=False,
            active_files=("a.py", "b.py"),
            hard_cap=180_000,
            cache_known=True,
        )
    )
    assert dec.action == "keep"
    assert not dec.is_cold


def test_cold_cache_after_idle_resets_cheaply_once_above_90k(monkeypatch) -> None:
    monkeypatch.delenv("RAT_CONTEXT_POLICY", raising=False)
    dec = decide_context(
        ContextInputs(
            lane="agy-gemini",
            mode="build",
            task_tier="routine",
            context_tokens=95_000,
            seed_tokens=4_000,
            idle_seconds=480.0,  # 8 minutes > 5 min TTL
            health=_health(last_tokens=95_000, syndrome="healthy", cache_hit_pct=90),
            topic_shift=False,
            active_files=("engine.py",),
            hard_cap=180_000,
            has_working_set=True,
        )
    )
    assert dec.action == "cold_reset"
    assert dec.is_cold
    assert dec.net_saving >= 80_000
    assert "cache cold" in dec.reason


def test_sub_90k_thread_kept_even_when_cache_cold(monkeypatch) -> None:
    monkeypatch.delenv("RAT_CONTEXT_POLICY", raising=False)
    dec = decide_context(
        ContextInputs(
            lane="agy-gemini",
            mode="ask",
            task_tier="routine",
            context_tokens=50_000,
            seed_tokens=4_000,
            idle_seconds=1200.0,  # 20 minutes idle, but thread is under 90k
            health=_health(last_tokens=50_000, syndrome="healthy", cache_hit_pct=0),
            topic_shift=False,
            active_files=(),
            hard_cap=120_000,
            cache_known=True,
        )
    )
    assert dec.action == "keep"


def test_warm_sludge_build_triggers_surgical_reset(monkeypatch) -> None:
    monkeypatch.delenv("RAT_CONTEXT_POLICY", raising=False)
    dec = decide_context(
        ContextInputs(
            lane="agy-claude",
            mode="build",
            task_tier="complex",
            context_tokens=110_000,
            seed_tokens=4_000,
            idle_seconds=20.0,
            health=_health(last_tokens=110_000, syndrome="sludge", cache_hit_pct=90, signal_pct=9),
            topic_shift=False,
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
    monkeypatch.delenv("RAT_CONTEXT_POLICY", raising=False)
    dec = decide_context(
        ContextInputs(
            lane="agy-claude",
            mode="build",
            task_tier="routine",
            context_tokens=55_000,
            seed_tokens=4_000,
            idle_seconds=45.0,
            health=_health(last_tokens=55_000, syndrome="healthy", cache_hit_pct=90),
            topic_shift=True,
            active_files=("engine.py",),
            hard_cap=180_000,
            cache_known=True,
        )
    )
    assert dec.action == "isolate_subchat"
    assert "/sub" in dec.reason


def test_context_policy_env_switch_disables(monkeypatch) -> None:
    monkeypatch.setenv("RAT_CONTEXT_POLICY", "0")
    dec = decide_context(
        ContextInputs(
            lane="agy-claude",
            mode="build",
            task_tier="complex",
            context_tokens=200_000,
            seed_tokens=4_000,
            idle_seconds=900.0,
            health=_health(last_tokens=200_000, syndrome="sludge"),
            topic_shift=True,
            active_files=(),
            hard_cap=120_000,
        )
    )
    assert dec.action == "keep"


def test_idle_seconds_for_lane() -> None:
    now = datetime(2026, 12, 13, 16, 0, 0, tzinfo=timezone.utc)
    older = (now - timedelta(minutes=7)).isoformat(timespec="seconds")
    turns = [
        SessionTurn(timestamp=older, agent="agy-claude", prompt="refactor authentication middleware tokens", response="ok", verdict="verified"),
        SessionTurn(timestamp=older, agent="agy-claude", prompt="add unit tests for authentication middleware", response="ok", verdict="verified"),
    ]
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
    monkeypatch.setenv("RAT_FIX_CHECK", "0")
    monkeypatch.setenv("RAT_CACHE_TTL_SECONDS", "60")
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
            tokens=95_000,
            uncached_tokens=95_000,
            cache_read_tokens=0,
            context_tokens=95_000,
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
            context_tokens=95_000,
        ),
        chat_id="c1",
    )
    eng.store.set_conversation_id(tmp_path, "agy-claude", "agy-old", st, chat_id="c1")
    eng.store.append_ledger_events(tmp_path, [StateEvent(turn=1, type="file_touched", key="app.py", value="app.py", source="diff")], chat_id="c1")

    # Cold cache (>60s idle at 95k) -> resets agy-claude upstream conv and injects working-set digest
    out1 = eng.execute_chat_turn("extend handle_turn in app.py", tmp_path, "c1", st, pinned_agent="agy-claude", extract_state=False)
    assert out1.context_action == "cold_reset"
    assert out1.rotated_from_tokens == 95_000
    assert calls[0][0] is None  # fresh agy conversation
    assert "[WORKING SET DIGEST]" in calls[0][1]
    assert "handle_turn" in calls[0][1]
    assert (st.diet_stats or {}).get("handoff_saved_tokens", 0) > 0

    # Immediate next turn: even though out1 reported cache_read_tokens=0 & uncached_tokens=95_000 on its fresh thread,
    # it must NOT mistake that seed turn for a cold cache miss and loop cold_reset again.
    out2 = eng.execute_chat_turn("now add docstring to handle_turn", tmp_path, "c1", st, pinned_agent="agy-claude", extract_state=False)
    assert out2.context_action == "keep"
    assert calls[1][0] == "agy-conv-1"
    assert "[SESSION STATE LEDGER" not in calls[1][1]
    assert "[WORKING SET DIGEST]" not in calls[1][1]


def test_agy_extracts_cache_read_and_uncached_tokens_streaming_and_sync(tmp_path: Path, monkeypatch) -> None:
    from rat.adapters.agy import AgyAdapter
    from rat.adapters.base import Budget

    stub = tmp_path / "agy"
    stub.write_text(
        "#!/usr/bin/env python3\n"
        "import json, sys\n"
        "args = sys.argv[1:]\n"
        "if '--version' in args:\n"
        "    print('agy 1.0'); sys.exit(0)\n"
        "if 'stream-json' in args:\n"
        "    print(json.dumps({'event': 'init', 'conversation_id': 'c-stream'}))\n"
        "    print(json.dumps({'event': 'step_update', 'step_update': {'step_type': 'agent_response', 'text_delta': 'hi', 'usage': {'input_tokens': 2000, 'cache_read_tokens': 38000, 'output_tokens': 100}}}))\n"
        "    print(json.dumps({'event': 'result', 'result': {'conversation_id': 'c-stream', 'response': 'hi', 'usage': {'total_tokens': 40100, 'cache_read_tokens': 38000}}}))\n"
        "else:\n"
        "    print(json.dumps({'conversation_id': 'c-sync', 'response': 'ok', 'usage': {'total_tokens': 30000, 'input_tokens': 5000, 'cache_read_tokens': 24800, 'output_tokens': 200}}))\n",
        encoding="utf-8",
    )
    stub.chmod(0o755)
    adapter = AgyAdapter(binary=str(stub))

    res_stream = adapter.run("hello", tmp_path, Budget(max_seconds=15), on_delta=lambda _s: None)
    assert res_stream.tokens == 40_100
    assert res_stream.cache_read_tokens == 38_000
    assert res_stream.uncached_tokens == 2_100
    assert res_stream.context_tokens == 40_100

    res_sync = adapter.run("hello", tmp_path, Budget(max_seconds=15))
    assert res_sync.tokens == 30_000
    assert res_sync.cache_read_tokens == 24_800
    assert res_sync.uncached_tokens == 5_200
    assert res_sync.context_tokens == 30_000


def test_default_turn_caps_env_and_engine_wiring(tmp_path: Path, monkeypatch) -> None:
    from rat.context_controller import default_turn_caps
    from rat.ui.blocks import format_turn_footer

    monkeypatch.delenv("RAT_TURN_TOKEN_CAP", raising=False)
    monkeypatch.delenv("RAT_MAX_MODEL_CALLS", raising=False)
    assert default_turn_caps("ask", "routine") == (120_000, 20)
    assert default_turn_caps("build", "light") == (100_000, 15)
    assert default_turn_caps("build", "routine") == (400_000, 40)
    assert default_turn_caps("build", "complex") == (400_000, 40)

    monkeypatch.setenv("RAT_TURN_TOKEN_CAP", "0")
    monkeypatch.setenv("RAT_MAX_MODEL_CALLS", "8")
    assert default_turn_caps("build", "routine") == (None, 8)

    # execute_once attaches default safety caps to the adapter Budget when no explicit Budget is passed
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    seen_budgets = []

    class _CapStubAdapter:
        def run(self, task, workdir, budget, **_kw):
            seen_budgets.append(budget)
            return AgentResult(
                stdout="ok", stderr="", exit_code=1, diff="", agent_name="agy-claude",
                tokens=12_000, uncached_tokens=12_000, cache_read_tokens=0,
                context_tokens=12_000, conversation_id="conv-cap",
                stopped_reason="turn_cap", stopped_detail="model call cap 40 reached",
            )

    monkeypatch.setattr("rat.engine.get_adapter", lambda *_a, **_kw: _CapStubAdapter())
    eng.execute_once("agy-claude", "inspect module", tmp_path, use_worktree=False, mode="build")
    assert seen_budgets[0].turn_token_cap is None
    assert seen_budgets[0].max_model_calls == 8

    # A light turn, and one that only reads, keep the plain time limit; the others get twice that.
    base = eng.cfg.default_timeout
    for mode, tier, want in (("build", "light", 1), ("build", "routine", 2), ("build", "complex", 2), ("ask", "routine", 1),
                             ("plan", "complex", 1)):
        eng.execute_once("agy-claude", "inspect module", tmp_path, use_worktree=False, mode=mode, call_meta={"task_tier": tier})
        assert seen_budgets[-1].max_seconds == base * want, (mode, tier)

    # execute_chat_turn preserves explicit 0 cache_read_tokens (not None) and footer surfaces safety cap stop
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setenv("RAT_FIX_CHECK", "0")
    monkeypatch.setattr(eng, "choose_agent", lambda prompt="", preferred=None, **_kw: RouteDecision("agy-claude", "t", ()))
    st = eng.store.load_state()
    out = eng.execute_chat_turn("inspect module", tmp_path, "c-cap", st, pinned_agent="agy-claude", extract_state=False)
    turns = eng.store.load_turns(tmp_path, chat_id="c-cap")
    assert turns[-1].cache_read_tokens == 0
    footer = format_turn_footer(out)
    assert "safety cap (model call cap 40 reached)" in footer


def test_resumed_thread_deduplicates_repo_radar_targets(tmp_path: Path, monkeypatch) -> None:
    clear_session_fingerprints()
    monkeypatch.delenv("WAKEUP_NO_ASSIST", raising=False)
    monkeypatch.setenv("RAT_FIX_CHECK", "0")
    (tmp_path / "billing.py").write_text(
        "def calculate_invoice_total(items):\n    return sum(items)\n",
        encoding="utf-8",
    )

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr(eng, "choose_agent", lambda prompt="", preferred=None, **_kw: RouteDecision("agy-claude", "t", ()))
    prompts: list[str] = []

    def fake_once(agent, prompt, conversation_id=None, **_kw):
        prompts.append(prompt)
        res = AgentResult(stdout="ok", stderr="", exit_code=0, diff="", agent_name=agent,
                          conversation_id=conversation_id or "conv-radar")
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", "looks good")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    st = eng.store.load_state()

    # Turn 1 (fresh): Repo Radar injects billing.py#calculate_invoice_total
    eng.execute_chat_turn("check calculate_invoice_total in billing.py", tmp_path, "c-rad", st, pinned_agent="agy-claude", extract_state=False)
    assert "[REPO RADAR" in prompts[0]
    assert "calculate_invoice_total" in prompts[0]

    # Intervening unrelated turns push Turn 1 outside recent_turns[-2:]
    eng.execute_chat_turn("what is two plus two", tmp_path, "c-rad", st, pinned_agent="agy-claude", extract_state=False)
    eng.execute_chat_turn("what is three plus three", tmp_path, "c-rad", st, pinned_agent="agy-claude", extract_state=False)

    # Turn 4 (same resumed conv_id): already-injected radar target is deduplicated
    eng.execute_chat_turn("update calculate_invoice_total in billing.py", tmp_path, "c-rad", st, pinned_agent="agy-claude", extract_state=False)
    assert "[REPO RADAR" not in prompts[3]


def test_warm_pool_respects_fresh_reset_and_cid_switch(tmp_path: Path, monkeypatch) -> None:
    from rat.adapters.base import Budget
    from rat.warm_pool import WarmProcessPool

    fake_warm = tmp_path / "fake_warm_reset.py"
    fake_warm.write_text(
        "#!/usr/bin/env python3\n"
        "import json, os, sys\n"
        "cid = None\n"
        "for i, a in enumerate(sys.argv):\n"
        "    if a == '--conversation' and i + 1 < len(sys.argv):\n"
        "        cid = sys.argv[i + 1]\n"
        "if not cid:\n"
        "    cid = f'conv-{os.getpid()}'\n"
        "print(json.dumps({'event': 'init', 'conversation_id': cid}), flush=True)\n"
        "for line in sys.stdin:\n"
        "    if not line.strip(): continue\n"
        "    print(json.dumps({'event': 'result', 'result': {'conversation_id': cid, 'status': 'SUCCESS', "
        "'response': f'pid={os.getpid()} cid={cid}', 'usage': {'total_tokens': 100}}}), flush=True)\n",
        encoding="utf-8",
    )
    fake_warm.chmod(0o755)
    monkeypatch.setattr("rat.warm_pool.shutil.which", lambda _b: str(fake_warm))

    pool = WarmProcessPool()
    try:
        r1, _ = pool.run_turn("s1", "agy", "agy-gemini", tmp_path, None, None, "build", True, None, "t1", Budget())
        # Same conversation_id reuses the warm process
        r2, _ = pool.run_turn("s1", "agy", "agy-gemini", tmp_path, None, None, "build", True, r1.conversation_id, "t2", Budget())
        assert r1.response_text == r2.response_text
        # Passing conversation_id=None after a reset closes the warm process and starts a fresh chat
        r3, _ = pool.run_turn("s1", "agy", "agy-gemini", tmp_path, None, None, "build", True, None, "t3", Budget())
        assert r3.conversation_id != r1.conversation_id
        assert r3.response_text != r1.response_text
    finally:
        pool.close_all()


def test_engine_closes_warm_session_on_surgical_reset(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setenv("RAT_FIX_CHECK", "0")
    monkeypatch.setenv("RAT_ROTATE_TOKENS", "100000")
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr(eng, "choose_agent", lambda prompt="", preferred=None, **_kw: RouteDecision("agy-gemini", "t", ()))
    closed: list[str] = []
    monkeypatch.setattr(eng.warm_pool, "close_session", lambda key: closed.append(key))

    seen_convs: list[str | None] = []

    def fake_once(agent, prompt, conversation_id=None, **_kw):
        seen_convs.append(conversation_id)
        res = AgentResult(
            stdout="ok", stderr="", exit_code=0, diff="", agent_name=agent,
            context_tokens=150_000, conversation_id=conversation_id or "conv-fresh",
        )
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", "done")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    st = eng.store.load_state()
    eng.store.set_conversation_id(tmp_path, "agy-gemini", "conv-bloated", st, chat_id="c-rst")
    eng.execute_chat_turn("turn 1", tmp_path, "c-rst", st, pinned_agent="agy-gemini", extract_state=False)
    assert not closed
    eng.execute_chat_turn("turn 2", tmp_path, "c-rst", st, pinned_agent="agy-gemini", extract_state=False)
    assert len(closed) == 1
    assert seen_convs == ["conv-bloated", None]


def test_ndjson_stdout_never_leaks_into_response_text_on_early_stop(tmp_path: Path, monkeypatch) -> None:
    from rat.ui.blocks import format_turn_footer

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    ndjson = (
        '{"event":"init","conversation_id":"c-1"}\n'
        '{"event":"step_update","step_update":{"step_type":"tool","tool_name":"read_file","tool_info":{"parameters":{"Path":"foo.c"}}}}\n'
    )

    class _NdjsonStub:
        def run(self, task, workdir, budget, **_kw):
            return AgentResult(
                stdout=ndjson, stderr="", exit_code=1, diff="", agent_name="agy-gemini",
                conversation_id="c-1", response_text="", stopped_reason="turn_cap",
            )

    monkeypatch.setattr("rat.engine.get_adapter", lambda *_a, **_kw: _NdjsonStub())
    out = eng.execute_once("agy-gemini", "inspect", tmp_path, use_worktree=False, mode="build")
    assert out.response_text == ""
    footer = format_turn_footer(out)
    assert "safety cap" in footer
    assert "non-zero exit code" not in footer
    assert "reply asks for" not in footer

    # ShellEventView suppresses agy interrupt/warning stderr on intentional turn_cap stops
    from rat.runtime import ExecutionManager, TurnFinishedEvent
    from rat.session import SessionManager
    from rat.ui.events import ShellEventView

    out_with_err = TurnOutcome(
        "t",
        AgentResult(
            stdout=ndjson, stderr="warning: noisy config\nerror: interrupted", exit_code=1, diff="",
            agent_name="agy-gemini", conversation_id="c-1", response_text="", stopped_reason="turn_cap",
        ),
        VerificationReport(status="rejected"),
        tmp_path / "raw",
        "",
    )
    sessions = SessionManager(eng.store)
    view = ShellEventView(eng, sessions, ExecutionManager(eng, sessions))
    written: list[str] = []
    view._emit_finished(
        TurnFinishedEvent("s:c-1", tmp_path, "c-1", "test", out_with_err, False, None, False),
        written.append,
    )
    rendered = "\n".join(written)
    assert "noisy config" not in rendered and "error: interrupted" not in rendered
    assert "safety cap" in rendered


def test_claude_cache_ttl_is_an_hour_others_five_minutes(monkeypatch) -> None:
    from rat.context_controller import ContextInputs, decide_context
    from rat.health import ChatHealth

    monkeypatch.delenv("RAT_CACHE_TTL_SECONDS", raising=False)
    h = ChatHealth("ok", 5, 0, 0, 0, 130000, 130000, 200000, 70000, True, "")

    def act(lane: str, idle: float) -> str:
        return decide_context(ContextInputs(lane, "build", "routine", 130000, 3000, idle, h, False, (), 0)).action

    assert act("claude_code", 1800) == "keep"
    assert act("claude_code", 7200) == "cold_reset"
    assert act("agy-gemini", 1800) == "cold_reset"


def _warm_inputs(model: str) -> ContextInputs:
    return ContextInputs(
        lane="claude",
        mode="ask",
        task_tier="routine",
        context_tokens=100_000,
        seed_tokens=4_000,
        idle_seconds=30.0,
        health=_health(last_tokens=100_000, cache_hit_pct=92),
        topic_shift=False,
        active_files=(),
        hard_cap=0,
        cache_known=True,
        model=model,
    )


def test_keep_cost_uses_the_models_own_cache_read_price(monkeypatch) -> None:
    monkeypatch.delenv("RAT_CONTEXT_POLICY", raising=False)
    # Opus 5.5 reads its cache at 0.05x base input, Haiku 4.5 at 0.10x: a warm thread costs half as much to keep.
    opus = decide_context(_warm_inputs("claude-opus-5-5"))
    haiku = decide_context(_warm_inputs("claude-haiku-4-5"))
    assert opus.keep_cost * 2 == haiku.keep_cost


def test_unknown_model_keeps_the_old_cache_assumption(monkeypatch) -> None:
    monkeypatch.delenv("RAT_CONTEXT_POLICY", raising=False)
    # A bare alias names no price on the page: the decision falls back to 0.10x read, 1.25x write.
    alias = decide_context(_warm_inputs("haiku"))
    listed_at_tenth = decide_context(_warm_inputs("claude-haiku-4-5"))
    assert (alias.keep_cost, alias.reset_cost) == (listed_at_tenth.keep_cost, listed_at_tenth.reset_cost)
