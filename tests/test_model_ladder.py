"""Model ladder: pinned model is a ceiling, climbing past neon-medium asks first, and every turn has a live cap."""
from __future__ import annotations

import json
import sys
import textwrap
from dataclasses import replace
from pathlib import Path

import pytest

from rat import model_ladder as ml
from rat.adapters.agy import AgyAdapter
from rat.adapters.base import AgentResult, Budget, billable_tokens_from_usage, turn_cap_hit
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.outcomes import RouteDecision, TurnOutcome
from rat.store import project_slug
from rat.verifier import CheckResult, VerificationReport
from rat.warm_pool import WarmAgySession

ON = ml.LadderSettings(enabled=True)
SMALL = ml.LadderSettings(enabled=True, profile="small")
COMPLEX = "refactor the router across the codebase"


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for name in ("RAT_LADDER", "RAT_ROUTER", "RAT_ESCALATE_CHECK", "RAT_FIX_CHECK"):
        monkeypatch.delenv(name, raising=False)


# ── planning ────────────────────────────────────────────────────────────────


def test_off_by_default_and_outside_pins_leave_routing_alone() -> None:
    assert ml.plan_turn(ml.LadderSettings(), "complex") is None
    assert ml.plan_turn(ON, "complex", "ollama", None) is None            # pinned lane off the ladder
    assert ml.plan_turn(ON, "complex", "agy-gemini", "gemini-4-neon-xhigh") is None  # model off the ladder


def test_lane_ladders_support_agy_claude_and_claude() -> None:
    ac = ml.plan_turn(SMALL, "routine", "agy-claude", None)
    assert ac is not None and ac.lane == "agy-claude" and ac.model == "claude-sonnet-5-5-low"
    cl = ml.plan_turn(SMALL, "routine", "claude", None)
    assert cl is not None and cl.lane == "claude" and cl.model == "haiku"
    cl_c = ml.plan_turn(SMALL, "complex", "claude", None)
    assert cl_c is not None and cl_c.model == "haiku" and cl_c.needs_ask and cl_c.offer_rung == 2
    offer = ml.offer_after_turn(cl, "fix it", "ESCALATE: tricky", "", check_failed=False, cap_hit=False)
    assert offer is not None and offer.label == "sonnet" and offer.from_label == "haiku"


def test_claude_model_calls_count_deduplicates_by_id() -> None:
    from rat.adapters.claude_code import _ModelCalls
    mc = _ModelCalls()
    mc.observe({"id": "m1", "usage": {"input_tokens": 100}})
    mc.observe({"id": "m1", "usage": {"input_tokens": 120}})
    mc.observe({"id": "m2"})
    assert mc.count == 2 and mc.total == 120


def test_big_profile_runs_each_tier_on_its_rung_and_asks_before_neon_high() -> None:
    light, routine, complex_ = (ml.plan_turn(ON, t) for t in ("light", "routine", "complex"))
    assert (light.lane, light.model, light.cap_tokens) == ("agy-gemini", "gemini-4-neon-low", 20_000)
    assert (routine.model, routine.needs_ask, routine.cap_tokens) == ("gemini-4-neon-medium", False, 120_000)
    # complex wants neon-high: without a yes it runs on neon-medium and says what it would need
    assert complex_.model == "gemini-4-neon-medium" and complex_.needs_ask and complex_.offer_rung == 2


def test_a_yes_always_or_ask_off_lets_complex_run_on_neon_high() -> None:
    granted = ml.plan_turn(replace(ON, grant_rung=2), "complex")
    assert granted.model == "gemini-4-neon-high" and granted.granted and granted.cap_tokens == 300_000
    assert ml.plan_turn(replace(ON, always_tiers=("complex",)), "complex").model == "gemini-4-neon-high"
    assert ml.plan_turn(replace(ON, ask=False), "complex").model == "gemini-4-neon-high"


def test_pinned_model_is_the_ceiling_not_the_floor() -> None:
    p = ml.plan_turn(ON, "complex", "agy-gemini", "gemini-4-neon-medium")
    assert p.model == "gemini-4-neon-medium" and not p.needs_ask and p.ceiling == 1
    assert ml.plan_turn(ON, "light", "agy-gemini", "gemini-4-neon-high").model == "gemini-4-neon-low"
    assert ml.plan_turn(replace(ON, grant_rung=2), "complex", None, "neon-medium").model == "gemini-4-neon-medium"
    # a pinned ladder lane with no model leaves the ceiling to the settings
    assert ml.plan_turn(replace(ON, ceiling=1), "complex", "agy-gemini", None).ceiling == 1


def test_small_profile_starts_cheap_and_asks_only_for_complex() -> None:
    assert ml.plan_turn(SMALL, "routine").model == "gemini-4-neon-low"
    c = ml.plan_turn(SMALL, "complex")
    assert c.model == "gemini-4-neon-low" and c.needs_ask and c.offer_rung == 2
    assert ml.plan_turn(replace(SMALL, always_tiers=("complex",)), "complex").model == "gemini-4-neon-high"


# ── what the small model says, and the offer after a turn ───────────────────


def test_escalate_line_is_read_from_anywhere_in_the_reply() -> None:
    assert ml.parse_escalate("Looking…\nESCALATE: touches 9 files and a race\n") == "touches 9 files and a race"
    assert ml.parse_escalate("no need to escalate: done") is None


def test_escalation_reason_order() -> None:
    assert ml.escalation_reason("p", "ESCALATE: too big", check_failed=True).startswith("model asked")
    assert ml.escalation_reason("p", "partial", cap_hit=True, check_failed=True) == "hit the turn cap before finishing"
    assert ml.escalation_reason("p", "Done, edited io.py.", check_failed=True) == "project check still fails"
    assert ml.escalation_reason("p", "Done.\nSELF_VERIFY: 45 | unsure about edge case") == (
        "self-verify 45/100: unsure about edge case"
    )
    assert ml.escalation_reason("p", "Done.\nSELF_VERIFY: 85 | all checks covered") is None
    assert "uncertainty" in ml.escalation_reason("p", "I'm not sure this compiles, I cannot see your files")
    assert ml.escalation_reason("p", "Done, edited io.py and added a test.") is None


def test_self_verify_parser_and_offer() -> None:
    assert ml.parse_self_verify("ok\nSELF_VERIFY: 120 | over max") == (100, "over max")
    assert ml.parse_self_verify("SELF_VERIFY: 55") == (55, "")
    assert ml.parse_self_verify("self_verify: 40 | missed null check") == (40, "missed null check")
    assert ml.parse_self_verify("no grade here") is None
    assert "SELF_VERIFY:" in ml.escalate_instruction()
    assert "SELF_VERIFY:" in ml.escalate_instruction(packed_evidence=True)
    sv_prompt = ml.self_verify_prompt("fix bug", "patched line 10", "+x = 1")
    assert "SELF_VERIFY:" in sv_prompt and "fix bug" in sv_prompt and "+x = 1" in sv_prompt

    plan = ml.plan_turn(SMALL, "routine")
    offer = ml.offer_after_turn(
        plan, "fix bug", "Done.\nSELF_VERIFY: 50 | might break callers", "",
        check_failed=False, cap_hit=False,
    )
    assert offer is not None and offer.kind == "escalate" and offer.rung == 1
    assert "self-verify 50/100: might break callers" in offer.reason


def test_offer_climbs_with_the_original_prompt_and_diff() -> None:
    plan = ml.plan_turn(SMALL, "routine")
    offer = ml.offer_after_turn(plan, "fix the parser", "ESCALATE: grammar is ambiguous", "+x = 1",
                                check_failed=False, cap_hit=False)
    assert offer.kind == "escalate" and offer.rung == 1 and offer.label == "neon-medium"
    assert offer.prompt.startswith("fix the parser") and "neon-low: model asked" in offer.prompt
    assert "+x = 1" in offer.prompt
    # complex on the small profile jumps straight to its tier's rung
    big = ml.offer_after_turn(ml.plan_turn(SMALL, "complex"), "p", "ESCALATE: x", "", check_failed=False, cap_hit=False)
    assert big.rung == 2


def test_cap_hit_offers_to_continue_and_the_ceiling_offers_nothing_else() -> None:
    top = ml.plan_turn(replace(ON, grant_rung=2), "complex")
    cont = ml.offer_after_turn(top, "p", "half done", "", check_failed=False, cap_hit=True)
    assert cont.kind == "continue" and cont.rung == 2 and cont.prompt == ml.CONTINUE_PROMPT
    assert ml.offer_after_turn(top, "p", "I'm not sure", "", check_failed=True, cap_hit=False) is None


# ── settings file ───────────────────────────────────────────────────────────


class _Store:
    def __init__(self, root: Path) -> None:
        self.root = root

    def _project_dir(self, project_dir: Path) -> Path:
        return self.root


def test_settings_round_trip_and_a_yes_is_used_once(tmp_path: Path, monkeypatch) -> None:
    st = _Store(tmp_path)
    assert ml.load_ladder(st, tmp_path, "c") == ml.LadderSettings(enabled=True, profile="small")
    ml.save_ladder(st, tmp_path, "c", replace(SMALL, caps={**ml.DEFAULT_CAPS, "routine": 50_000}))
    ml.allow_tier(st, tmp_path, "c", "complex")
    ml.grant_once(st, tmp_path, "c", 2)
    got = ml.take_grant(st, tmp_path, "c")
    assert got.profile == "small" and got.caps["routine"] == 50_000 and got.always_tiers == ("complex",)
    assert got.grant_rung == 2 and ml.load_ladder(st, tmp_path, "c").grant_rung is None
    (tmp_path / "bad.ladder.json").write_text("{nope")
    assert ml.load_ladder(st, tmp_path, "bad") == ml.LadderSettings(enabled=True, profile="small")
    monkeypatch.setenv("RAT_LADDER", "0")
    assert ml.load_ladder(st, tmp_path, "bad") == ml.LadderSettings()


def test_env_turns_the_ladder_on_where_no_chat_file_exists(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_LADDER", "small")
    s = ml.load_ladder(_Store(tmp_path), tmp_path, "c")
    assert s.enabled and s.profile == "small"


# ── live caps ───────────────────────────────────────────────────────────────


def test_turn_cap_hit() -> None:
    assert turn_cap_hit(Budget(), 10**9, 999) == ""  # no caps: never
    assert "token cap" in turn_cap_hit(Budget(turn_token_cap=1000), 1000, 0)
    assert "model call cap" in turn_cap_hit(Budget(max_model_calls=3), 0, 3)


def _fake_agy(tmp_path: Path, warm: bool) -> Path:
    """A stand-in agy that never finishes on its own: one model call with 10k tokens per step."""
    body = textwrap.dedent(f"""\
        import json, sys, time
        if "--version" in sys.argv:
            print("agy 0.0-test"); sys.exit(0)
        if {warm!r}:
            sys.stdin.readline()
        def out(ev):
            sys.stdout.write(json.dumps(ev) + "\\n"); sys.stdout.flush()
        out({{"event": "init", "conversation_id": "conv-7"}})
        for i in range(400):
            out({{"event": "step_update", "step_update": {{"step_type": "agent_response", "text_delta": "x",
                 "usage": {{"input_tokens": 10000}}}}}})
            out({{"event": "step_update", "step_update": {{"step_type": "tool", "tool_name": "read_file",
                 "state": "ACTIVE", "args": {{"path": f"step_{{i}}.py"}}}}}})
            time.sleep(0.01)
        out({{"event": "result", "result": {{"response": "finished", "conversation_id": "conv-7"}}}})
        """)
    script = tmp_path / ("agy_warm" if warm else "agy_fake")
    script.write_text(f"#!{sys.executable}\n{body}")
    script.chmod(0o755)
    return script


@pytest.mark.parametrize("budget, want_reason, want_detail", [
    (Budget(max_seconds=30, turn_token_cap=50_000), "turn_cap", "turn token cap 50,000 reached"),
    (Budget(max_seconds=30, max_model_calls=4), "turn_cap", "model call cap 4 reached"),
])
def test_agy_run_stops_at_the_cap_and_keeps_the_conversation(tmp_path: Path, budget, want_reason, want_detail) -> None:
    adp = AgyAdapter(binary=str(_fake_agy(tmp_path, warm=False)), model="gemini-4-neon-low")
    res = adp.run("go", tmp_path, budget, on_delta=lambda _d: None)
    assert res.stopped_reason == want_reason
    assert want_detail in res.stopped_detail
    assert res.conversation_id == "conv-7" and res.response_text != "finished"
    assert res.wall_seconds < 10


def test_agy_run_without_caps_finishes(tmp_path: Path) -> None:
    adp = AgyAdapter(binary=str(_fake_agy(tmp_path, warm=False)))
    res = adp.run("go", tmp_path, Budget(max_seconds=60), on_delta=lambda _d: None)
    assert res.stopped_reason == "" and res.response_text == "finished"


def test_warm_session_stops_at_the_cap(tmp_path: Path) -> None:
    sess = WarmAgySession(str(_fake_agy(tmp_path, warm=True)), "agy-gemini", tmp_path, None, None, "auto", True)
    try:
        res, _ = sess.run_turn("go", tmp_path, Budget(max_seconds=30, turn_token_cap=50_000))
    finally:
        sess.close()
    assert res.stopped_reason == "turn_cap" and res.exit_code != 0 and not sess.alive
    assert "turn token cap 50,000 reached" in res.stopped_detail
    assert res.conversation_id == "conv-7"


def test_billable_tokens_weights_cache_reads() -> None:
    u = {"input_tokens": 2_000, "output_tokens": 500, "cache_read_tokens": 100_000}
    assert billable_tokens_from_usage(u) == 12_500
    assert billable_tokens_from_usage({"input_tokens": 10_000}) == 10_000
    assert billable_tokens_from_usage(None) is None


@pytest.mark.parametrize("warm", [False, True])
def test_cached_reads_do_not_falsely_trip_turn_cap(tmp_path: Path, warm: bool) -> None:
    """6 steps x (100k cache_read + 2k input) = 612k context sum, but only 72k billable -> finishes under 100k cap."""
    body = textwrap.dedent(f"""\
        import json, sys
        if "--version" in sys.argv:
            print("agy 0.0-test"); sys.exit(0)
        if {warm!r}:
            sys.stdin.readline()
        def out(ev):
            sys.stdout.write(json.dumps(ev) + "\\n"); sys.stdout.flush()
        out({{"event": "init", "conversation_id": "conv-cache"}})
        for _ in range(6):
            out({{"event": "step_update", "step_update": {{"step_type": "agent_response", "text_delta": "x",
                 "usage": {{"input_tokens": 2000, "output_tokens": 0, "cache_read_tokens": 100000, "total_tokens": 2000}}}}}})
        out({{"event": "result", "result": {{"response": "done", "conversation_id": "conv-cache",
             "usage": {{"total_tokens": 12000, "cache_read_tokens": 600000}}}}}})
        """)
    script = tmp_path / ("agy_cache_warm" if warm else "agy_cache")
    script.write_text(f"#!{sys.executable}\n{body}")
    script.chmod(0o755)
    budget = Budget(max_seconds=30, turn_token_cap=100_000)
    if warm:
        sess = WarmAgySession(str(script), "agy-gemini", tmp_path, None, None, "auto", True)
        try:
            res, _ = sess.run_turn("go", tmp_path, budget)
        finally:
            sess.close()
    else:
        res = AgyAdapter(binary=str(script)).run("go", tmp_path, budget, on_delta=lambda _d: None)
    assert res.stopped_reason == "" and res.response_text == "done"
    assert res.context_tokens == 102_000


# ── engine ──────────────────────────────────────────────────────────────────


def _engine(tmp_path: Path, monkeypatch, replies: list[dict], calls: list[dict]) -> WakeupEngine:
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setenv("RAT_AUTO_CONTINUE", "0")  # these tests look at the single capped turn
    monkeypatch.setenv("RAT_ROUTER", "order")
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))

    def fake_choose(prompt="", preferred=None, **_kw):
        return RouteDecision(preferred or "agy-claude", "t", (), task_tier="routine")

    def fake_once(agent, prompt, **kw):
        calls.append({"agent": agent, "prompt": prompt, **kw})
        spec = replies.pop(0) if replies else {}
        res = AgentResult(stdout="", stderr="", exit_code=spec.get("exit", 0), diff=spec.get("diff", ""),
                          agent_name=agent, conversation_id="conv-1", tokens=1000,
                          stopped_reason=spec.get("stopped", ""))
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", spec.get("text", "Done."))

    monkeypatch.setattr(eng, "choose_agent", fake_choose)
    monkeypatch.setattr(eng, "execute_once", fake_once)
    monkeypatch.setattr("shutil.which", lambda _: None)
    from rat.outcomes import RuntimeStatus

    monkeypatch.setattr(eng, "probe_runtimes", lambda: (RuntimeStatus("agy-gemini", True, "/x/agy", True, "ready"),))
    return eng


def test_engine_routes_by_rung_caps_the_turn_and_uses_a_yes_once(tmp_path: Path, monkeypatch) -> None:
    calls: list[dict] = []
    eng = _engine(tmp_path, monkeypatch, [], calls)
    work = tmp_path / "proj"
    work.mkdir()
    st = eng.store.load_state()
    ml.save_ladder(eng.store, work, "c", ON)
    eng.execute_chat_turn(COMPLEX, work, "c", st, pinned_agent="agy-gemini", model="gemini-4-neon-high")
    first = calls[-1]
    assert (first["agent"], first["model"]) == ("agy-gemini", "gemini-4-neon-medium")  # no yes yet
    assert first["budget"].turn_token_cap == 300_000 and first["budget"].max_model_calls == 15
    assert first["call_meta"]["route_reason"].startswith("ladder neon-medium")
    assert ml.escalate_instruction() in first["prompt"]  # neon-high is above: medium may ask to climb
    ml.grant_once(eng.store, work, "c", 2)
    eng.execute_chat_turn(COMPLEX, work, "c", st, pinned_agent="agy-gemini", model="gemini-4-neon-high")
    assert calls[-1]["model"] == "gemini-4-neon-high" and ml.escalate_instruction() not in calls[-1]["prompt"]
    eng.execute_chat_turn(COMPLEX, work, "c", st, pinned_agent="agy-gemini", model="gemini-4-neon-high")
    assert calls[-1]["model"] == "gemini-4-neon-medium"  # the yes covered one turn


def test_engine_attaches_offers_and_never_switches_lanes_silently(tmp_path: Path, monkeypatch) -> None:
    calls: list[dict] = []
    eng = _engine(tmp_path, monkeypatch, [{"text": "ESCALATE: needs a schema change"}], calls)
    work = tmp_path / "proj"
    work.mkdir()
    st = eng.store.load_state()
    ml.save_ladder(eng.store, work, "c", SMALL)
    out = eng.execute_chat_turn("add a --dry-run flag to cli.py", work, "c", st)
    assert calls[-1]["agent"] == "agy-gemini" and calls[-1]["budget"].turn_token_cap == 120_000
    assert out.ladder_offer.kind == "escalate" and out.ladder_offer.rung == 1
    assert out.ladder_offer.prompt.startswith("add a --dry-run flag to cli.py")

    # a capped run offers to continue on the same rung
    eng2 = _engine(tmp_path, monkeypatch, [{"stopped": "turn_cap", "exit": 1, "text": "half"}], calls)
    out2 = eng2.execute_chat_turn("add a --dry-run flag to cli.py", work, "c", st)
    assert out2.ladder_offer.kind == "continue" and out2.ladder_offer.rung == 0

    # the ladder is off: no offers, routing as before
    ml.save_ladder(eng.store, work, "c", ml.LadderSettings())
    eng3 = _engine(tmp_path, monkeypatch, [{"text": "ESCALATE: x"}], calls)
    out3 = eng3.execute_chat_turn("add a --dry-run flag to cli.py", work, "c", st)
    assert out3.ladder_offer is None and "budget" not in calls[-1]


def test_failed_check_twice_becomes_an_offer_not_a_lane_switch(tmp_path: Path, monkeypatch) -> None:
    fail = CheckResult("pytest -q", 1, 1.0, "1 failed")
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    work = tmp_path / "proj"
    work.mkdir()
    seen: list[str] = []
    plan = ml.plan_turn(SMALL, "routine")
    key_offer = ml.LadderOffer("escalate", 1, "routine", "project check still fails", "p", "neon-low")

    def fake_turn(prompt, workdir, chat_id, state, **kw):
        seen.append(kw.get("role", "primary"))
        eng._ladder_turns()[f"{project_slug(workdir.resolve())}:{chat_id}"] = (plan, prompt)
        res = AgentResult(stdout="", stderr="", exit_code=0, diff="+x", agent_name="agy-cheap", tokens=10)
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", "done",
                           check=fail, ladder_offer=key_offer)

    monkeypatch.setattr(eng, "_execute_chat_turn", fake_turn)
    out = eng.execute_chat_turn("fix it", work, "c", None)
    assert seen == ["primary", "check_fix"]  # no check_escalation turn on another lane
    assert out.ladder_offer is key_offer


def test_ladder_command_and_table(tmp_path: Path) -> None:
    from rat.commands.table import SLASH_COMMANDS

    assert any(name == "/ladder" for name, _ in SLASH_COMMANDS)
    text = ml.format_settings(replace(SMALL, always_tiers=("complex",)))
    assert text.startswith("ladder small") and "neon-high*" in text and "always ok: complex" in text
    assert json.dumps(ml.LadderSettings().__dict__["caps"])  # caps stay JSON-able


# ── shell: one-key asks ─────────────────────────────────────────────────────


def _ctx(tmp_path: Path, agent=None, model=None):
    from types import SimpleNamespace

    from rat.session import SessionConfig

    store = _Store(tmp_path)
    cfg = SessionConfig(agent, model, "build", "medium")
    return SimpleNamespace(engine=SimpleNamespace(store=store), cwd=tmp_path, chat_id="c",
                           sessions=SimpleNamespace(get_config=lambda *_a: cfg))


def _keys(monkeypatch, pressed: str, seen: list):
    from rat import shell

    async def fake_select(title, items, expect_keys=(), **_kw):
        seen.append((title, [k for k, _ in items], expect_keys))
        return None, pressed

    sent: list[str] = []
    monkeypatch.setattr(shell, "inline_select_async", fake_select)
    monkeypatch.setattr(shell, "_submit_prompt", lambda _ctx, text, **_kw: sent.append(text))
    return shell, sent


@pytest.mark.parametrize("pressed, grant, always", [("y", 2, ()), ("a", 2, ("complex",)), ("n", None, ())])
def test_pre_turn_gate_asks_once_for_neon_high(tmp_path: Path, monkeypatch, pressed, grant, always) -> None:
    import asyncio

    seen: list = []
    shell, _ = _keys(monkeypatch, pressed, seen)
    ctx = _ctx(tmp_path, "agy-gemini", "gemini-4-neon-high")
    ml.save_ladder(ctx.engine.store, tmp_path, "c", ON)
    assert asyncio.run(shell._ladder_gate(ctx, COMPLEX)) is True
    got = ml.load_ladder(ctx.engine.store, tmp_path, "c")
    assert got.grant_rung == grant and got.always_tiers == always
    assert seen[0][2] == ("y", "n", "a") and "neon-high" in seen[0][0]
    seen.clear()
    assert asyncio.run(shell._ladder_gate(ctx, "fix the typo in io.py")) is True and seen == []  # routine: no ask


def test_offer_yes_grants_the_rung_and_sends_the_escalation(tmp_path: Path, monkeypatch) -> None:
    import asyncio

    seen: list = []
    shell, sent = _keys(monkeypatch, "y", seen)
    ctx = _ctx(tmp_path)
    offer = ml.LadderOffer("escalate", 2, "complex", "model asked: x", "the task\n\n[Escalated…]", "neon-low")
    asyncio.run(shell._ask_ladder_offer(ctx, offer))
    assert sent == ["the task\n\n[Escalated…]"]
    assert ml.load_ladder(ctx.engine.store, tmp_path, "c").grant_rung == 2

    shell, sent = _keys(monkeypatch, "n", seen)
    asyncio.run(shell._ask_ladder_offer(ctx, replace(offer, kind="continue", prompt=ml.CONTINUE_PROMPT)))
    assert sent == [] and seen[-1][2] == ("y", "n")


def test_real_turn_keeps_check_and_worktree_so_the_fix_retry_runs(tmp_path: Path, monkeypatch) -> None:
    """Regression: the chat turn's final outcome used to drop check and worktree_*, so the check-fix retry never ran."""
    monkeypatch.setenv("RAT_ESCALATE_CHECK", "0")
    calls: list[dict] = []
    eng = _engine(tmp_path, monkeypatch, [{"diff": "+x"}, {"diff": "+y"}], calls)
    work = tmp_path / "proj"
    work.mkdir()
    st = eng.store.load_state()
    eng.store.set_check_cmd(work, f'"{sys.executable}" -c "import sys; sys.exit(1)"')
    out = eng.execute_chat_turn("fix the parser", work, "c", st, pinned_agent="agy-claude", mode="build")
    assert out.check is not None and not out.check.passed
    assert len(calls) == 2 and "fix the parser" not in calls[1]["prompt"]  # second call is the check-fix retry

    # a turn run in a worktree keeps its path and branch, and gets no in-place fix retry
    calls.clear()
    wt = tmp_path / "wt"
    wt.mkdir()
    eng2 = _engine(tmp_path, monkeypatch, [], calls)
    real_once = eng2.execute_once

    def once_in_worktree(agent, prompt, **kw):
        return replace(real_once(agent, prompt, **kw), worktree_path=wt, worktree_branch="rat/t")

    monkeypatch.setattr(eng2, "execute_once", once_in_worktree)
    out2 = eng2.execute_chat_turn("fix the parser", work, "c2", st, pinned_agent="agy-claude", mode="build")
    assert (out2.worktree_path, out2.worktree_branch) == (wt, "rat/t")
    assert out2.check is not None and not out2.check.passed and len(calls) == 1


def test_unpinned_claude_lane_runs_haiku_not_cli_default_opus() -> None:
    from rat.adapters import get_adapter  # noqa: PLC0415
    assert get_adapter("claude", None).model == "haiku"
    assert get_adapter("claude", "default").model == "haiku"
    assert get_adapter("claude", "opus").model == "opus"
