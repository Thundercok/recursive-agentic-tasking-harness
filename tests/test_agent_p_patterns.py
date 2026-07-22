"""Tests for agent-p style small-LM patterns: BM25 span packing, rewrite-only prompts, optimal stopping."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from rat.context_controller import build_working_set_seed, rank_spans_bm25
from rat.model_ladder import LadderPlan, LadderSettings, apply_stopping_cap, escalate_instruction, offer_after_turn, plan_turn
from rat.optimal_stopping import (
    fit_stopping_policies,
    load_stopping_policies,
    rung0_bypass_tiers,
    save_stopping_policies,
    should_stop_early,
)


def test_rank_spans_bm25_splits_snake_and_camel_case() -> None:
    spans = [
        ("helper", "def unrelated_math(): return 1 + 2"),
        ("turnCapHit", "def turn_cap_hit(budget, burn_tokens): return burn_tokens >= budget"),
    ]
    hits = rank_spans_bm25("token cap check", spans)
    assert hits
    assert hits[0][0] == 1
    assert hits[0][1] > 0.0


def test_build_working_set_seed_packs_bm25_matched_python_span(tmp_path: Path) -> None:
    mod = tmp_path / "logic.py"
    mod.write_text(
        "def alpha_unrelated():\n"
        "    return 'nothing here'\n\n"
        "def retry_backoff_delay(attempt):\n"
        "    return 2 ** attempt\n",
        encoding="utf-8",
    )
    seed = build_working_set_seed(tmp_path, ("logic.py",), prompt="fix backoff delay calculation")
    assert "retry_backoff_delay" in seed
    assert "return 2 ** attempt" in seed
    assert "return 'nothing here'" not in seed


def test_build_working_set_seed_packs_bm25_matched_text_window(tmp_path: Path) -> None:
    notes = tmp_path / "notes.md"
    filler = [f"line {i}: ordinary background note" for i in range(1, 55)]
    filler.append("line 55: calibration threshold is 12000 tokens for light tier")
    notes.write_text("\n".join(filler), encoding="utf-8")
    seed = build_working_set_seed(tmp_path, ("notes.md",), prompt="calibration threshold tokens")
    assert "calibration threshold is 12000 tokens" in seed
    assert "line 1:" not in seed


def test_escalate_instruction_packed_evidence_restricts_search() -> None:
    plain = escalate_instruction()
    packed = escalate_instruction(packed_evidence=True)
    assert "do not search the whole repo" in packed
    assert "ESCALATE:" in packed
    assert "Otherwise do the task normally" in plain
    assert "SELF_VERIFY:" in plain
    assert "SELF_VERIFY:" in packed


def _row(tier: str, completed: bool, burn: int):
    return SimpleNamespace(task_tier=tier, completed=completed, billable_tokens=burn, tokens=burn, est_tokens=burn)


def test_fit_stopping_policies_finds_profitable_cutoff_and_persists(tmp_path: Path) -> None:
    # 8 quick successes around 4k-6k tokens, 4 runaway failures at 60k-80k tokens.
    rows = [_row("routine", True, 4_000 + i * 250) for i in range(8)]
    rows += [_row("routine", False, 60_000 + i * 5_000) for i in range(4)]

    policies = fit_stopping_policies(rows, escalate_cost_ratio=4.0, min_samples=10)
    assert "routine" in policies
    pol = policies["routine"]
    assert pol.max_burn_tokens <= 10_000
    assert pol.expected_cost < pol.baseline_cost
    assert pol.expected_saving_ratio > 0.0

    stop, reason = should_stop_early("routine", pol.max_burn_tokens + 100, policies)
    assert stop
    assert "optimal stopping cutoff" in reason
    stop_no, _ = should_stop_early("routine", pol.max_burn_tokens - 1, policies)
    assert not stop_no

    fp = tmp_path / "stopping.json"
    save_stopping_policies(fp, policies)
    loaded = load_stopping_policies(fp)
    assert loaded == policies


def test_fit_stopping_policies_skips_when_insufficient_samples() -> None:
    rows = [_row("light", True, 2_000), _row("light", False, 50_000)]
    assert fit_stopping_policies(rows, min_samples=10) == {}


def test_apply_stopping_cap_only_tightens() -> None:
    rows = [_row("routine", True, 5_000) for _ in range(8)] + [_row("routine", False, 80_000) for _ in range(4)]
    policies = fit_stopping_policies(rows, min_samples=10)
    plan = LadderPlan(
        tier="routine",
        rung=0,
        ceiling=2,
        lane="agy-gemini",
        model="gemini-4-neon-low",
        cap_tokens=120_000,
        max_model_calls=15,
        reason="ladder neon-low",
    )
    capped = apply_stopping_cap(plan, policies)
    assert capped.cap_tokens < plan.cap_tokens
    assert "stopping cap" in capped.reason

    already_tight = LadderPlan(
        tier="routine",
        rung=0,
        ceiling=2,
        lane="agy-gemini",
        model="gemini-4-neon-low",
        cap_tokens=1_000,
        max_model_calls=15,
        reason="ladder neon-low",
    )
    assert apply_stopping_cap(already_tight, policies).cap_tokens == 1_000


def test_rung0_bypass_tiers_and_plan_turn() -> None:
    rows = [
        SimpleNamespace(task_tier="routine", model="haiku", completed=i < 3)
        for i in range(10)
    ] + [
        SimpleNamespace(task_tier="light", model="haiku", completed=i < 9)
        for i in range(10)
    ]
    bypass = rung0_bypass_tiers(rows, min_samples=10, fail_rate_min=0.60)
    assert bypass == {"routine"}

    small = LadderSettings(enabled=True, profile="small", ceiling=2, ask_above=1)
    p_routine = plan_turn(small, "routine", bypass_tiers=bypass)
    assert p_routine is not None and p_routine.rung == 1
    assert "learned bypass" in p_routine.reason
    p_light = plan_turn(small, "light", bypass_tiers=bypass)
    assert p_light is not None and p_light.rung == 0


def test_offer_after_turn_cache_warm_defers_soft_but_keeps_hard() -> None:
    small = LadderSettings(enabled=True, profile="small", ceiling=2, ask_above=1)
    plan = plan_turn(small, "routine")
    assert plan is not None

    # Soft signal (low self-verify) is deferred when prompt cache is warm.
    assert offer_after_turn(
        plan, "fix bug", "Done.\nSELF_VERIFY: 40 | unsure", "",
        check_failed=False, cap_hit=False, cache_warm=True,
    ) is None
    # Hard signal (failed check or explicit ESCALATE) still escalates even when warm.
    hard_esc = offer_after_turn(
        plan, "fix bug", "ESCALATE: too big", "",
        check_failed=False, cap_hit=False, cache_warm=True,
    )
    assert hard_esc is not None and hard_esc.kind == "escalate"
    hard_chk = offer_after_turn(
        plan, "fix bug", "Done.\nSELF_VERIFY: 90 | ok", "",
        check_failed=True, cap_hit=False, cache_warm=True,
    )
    assert hard_chk is not None and hard_chk.kind == "escalate"


def test_engine_ladder_plan_uses_runlog_bypass_tiers(tmp_path: Path, monkeypatch) -> None:
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.model_ladder import save_ladder
    from rat.outcomes import RuntimeStatus
    from rat.runlog import RunLogEntry, append_entry

    cfg = WakeupConfig(state_dir=tmp_path / "state")
    for _ in range(10):
        append_entry(
            cfg.runlog_file,
            RunLogEntry(
                version="1", task_id="t", agent="claude", budget=1000, seconds=1.0,
                verdict="failed", raw_log_paths=[], model="haiku",
                task_tier="routine", completed=False, tokens=100,
            ),
        )
    eng = WakeupEngine(cfg)
    save_ladder(eng.store, tmp_path, "c1", LadderSettings(enabled=True, profile="small", ceiling=2, ask_above=1))
    monkeypatch.setattr(eng, "probe_runtimes", lambda: (RuntimeStatus("agy-gemini", True, "/x/agy", True, "ready"),))

    plan = eng._ladder_plan("fix the parser bug", tmp_path, "c1", "k1", None, None, "primary", False, False)
    assert plan is not None and plan.rung == 1
    assert "learned bypass" in plan.reason


def test_engine_ladder_offer_defers_soft_when_cache_warm(tmp_path: Path) -> None:
    from rat.adapters.base import AgentResult
    from rat.outcomes import TurnOutcome
    from rat.turn_plan import ladder_offer
    from rat.verifier import VerificationReport

    small = LadderSettings(enabled=True, profile="small", ceiling=2, ask_above=1)
    plan = plan_turn(small, "routine")
    assert plan is not None
    warm_res = AgentResult(stdout="", stderr="", exit_code=0, diff="", agent_name="agy-gemini", cache_read_tokens=500)
    outcome = TurnOutcome("t", warm_res, VerificationReport(status="verified"), tmp_path / "raw", "Done.\nSELF_VERIFY: 40 | unsure")

    assert ladder_offer(plan, "fix bug", outcome, cache_warm=warm_res.cache_read_tokens > 0) is None
    assert ladder_offer(plan, "fix bug", outcome, cache_warm=False) is not None
