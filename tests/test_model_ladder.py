"""Model ladder: starts cheap, climbs one rung on its own on a hard signal, never asks, and every turn has a live cap."""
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
    offer = ml.offer_after_turn(cl, "fix it", "ESCALATE: tricky", "", check_failed=False)
    assert offer is not None and offer.kind == "escalate" and offer.label == "sonnet" and offer.from_label == "haiku"


def test_claude_model_calls_count_deduplicates_by_id() -> None:
    from rat.adapters.claude_code import _ModelCalls
    mc = _ModelCalls()
    mc.observe({"id": "m1", "usage": {"input_tokens": 100}})
    mc.observe({"id": "m1", "usage": {"input_tokens": 120}})
    mc.observe({"id": "m2"})
    assert mc.count == 2 and mc.total == 120


def test_big_profile_runs_each_tier_on_its_rung_up_to_the_ceiling() -> None:
    light, routine, complex_ = (ml.plan_turn(ON, t) for t in ("light", "routine", "complex"))
    assert (light.lane, light.model, light.cap_tokens) == ("agy-gemini", "gemini-4-neon-low", 80_000)
    assert (routine.model, routine.cap_tokens) == ("gemini-4-neon-medium", 300_000)
    # the default ceiling is rung 1: complex runs there, with the complex cap, and nothing asks
    assert complex_.model == "gemini-4-neon-medium" and complex_.ceiling == 1 and complex_.cap_tokens == 300_000
    assert ml.plan_turn(replace(ON, ceiling=2), "complex").model == "gemini-4-neon-high"


def test_a_turn_starts_on_the_pinned_model_and_never_climbs_past_it() -> None:
    p = ml.plan_turn(replace(ON, ceiling=2), "complex", "agy-gemini", "gemini-4-neon-medium")
    assert p.model == "gemini-4-neon-medium" and p.ceiling == 1
    assert ml.plan_turn(ON, "light", "agy-gemini", "gemini-4-neon-high").model == "gemini-4-neon-high"
    for tier in ml.TIERS:  # the pin wins over the cheap first rung and over a lower ceiling
        for model in ("haiku", "sonnet", "opus"):
            p = ml.plan_turn(SMALL, tier, "claude", model)
            assert (p.model, p.rung) == (model, p.ceiling) and "pinned" in p.reason
    assert ml.plan_turn(replace(ON, kept_rung=2, ceiling=2), "complex", None, "neon-medium").model == "gemini-4-neon-medium"
    # a pinned ladder lane with no model leaves the ceiling to the settings
    assert ml.plan_turn(replace(ON, ceiling=1), "complex", "agy-gemini", None).ceiling == 1


def test_small_profile_starts_cheap_but_complex_starts_on_its_rung() -> None:
    assert ml.plan_turn(SMALL, "routine").model == "gemini-4-neon-low"
    assert ml.plan_turn(SMALL, "complex").model == "gemini-4-neon-medium"  # capped at the default ceiling
    assert ml.plan_turn(replace(SMALL, ceiling=2), "complex").model == "gemini-4-neon-high"
    assert ml.plan_turn(SMALL, "routine", bypass_tiers={"routine"}).model == "gemini-4-neon-medium"


def test_a_kept_rung_is_the_floor_until_forgotten() -> None:
    kept = ml.plan_turn(replace(SMALL, kept_rung=1), "light", "claude", None)
    assert kept.model == "sonnet" and "kept after climbing" in kept.reason
    assert kept.cap_tokens == ml.DEFAULT_CAPS["routine"]  # the rung's tier cap, not light's 20k
    assert ml.plan_turn(replace(SMALL, kept_rung=2), "light", "claude", None).model == "sonnet"  # ceiling wins


# ── what the small model says, and the climb after a turn ───────────────────


def test_escalate_line_is_read_from_anywhere_in_the_reply() -> None:
    assert ml.parse_escalate("Looking…\nESCALATE: touches 9 files and a race\n") == "touches 9 files and a race"
    assert ml.parse_escalate("no need to escalate: done") is None


def test_only_hard_signals_climb() -> None:
    assert ml.escalation_reason("ESCALATE: too big", check_failed=True).startswith("model asked")
    assert ml.escalation_reason("Done, edited io.py.", check_failed=True) == "project check still fails"
    assert ml.escalation_reason("", failed=True) == "the run failed"
    assert ml.escalation_reason("Done.\nSELF_VERIFY: 20 | unsure") is None
    assert ml.escalation_reason("I'm not sure this compiles, I cannot see your files") is None
    assert "SELF_VERIFY" not in ml.escalate_instruction()
    assert "do not search" not in ml.escalate_instruction() and "Read files" in ml.escalate_instruction()


def test_offer_climbs_one_rung_with_the_original_prompt_and_diff() -> None:
    plan = ml.plan_turn(replace(SMALL, ceiling=2), "routine")
    offer = ml.offer_after_turn(plan, "fix the parser", "ESCALATE: grammar is ambiguous", "+x = 1",
                                check_failed=False)
    assert offer.kind == "escalate" and offer.rung == 1 and offer.label == "neon-medium"
    assert offer.prompt.startswith("fix the parser") and "neon-low: model asked" in offer.prompt
    assert "+x = 1" in offer.prompt
    # the escalated task never climbs again
    up = ml.plan_turn(replace(SMALL, ceiling=2, kept_rung=1), "routine")
    assert ml.offer_after_turn(up, offer.prompt, "ESCALATE: still hard", "", check_failed=False) is None


def test_a_cap_stop_is_not_a_signal_and_the_ceiling_only_notes() -> None:
    plan = ml.plan_turn(SMALL, "routine")
    assert ml.offer_after_turn(plan, "p", "half done", "", check_failed=False) is None
    top = ml.plan_turn(replace(ON, kept_rung=1), "routine")
    note = ml.offer_after_turn(top, "p", "ESCALATE: x", "", check_failed=False)
    assert note.kind == "at_ceiling" and note.prompt == "" and note.from_label == "neon-medium"


# ── settings file ───────────────────────────────────────────────────────────


class _Store:
    def __init__(self, root: Path) -> None:
        self.root = root

    def _project_dir(self, project_dir: Path) -> Path:
        return self.root


def test_settings_round_trip_and_the_kept_rung(tmp_path: Path, monkeypatch) -> None:
    st = _Store(tmp_path)
    assert ml.load_ladder(st, tmp_path, "c") == ml.LadderSettings(enabled=True, profile="big")
    ml.save_ladder(st, tmp_path, "c", replace(SMALL, caps={**ml.DEFAULT_CAPS, "routine": 50_000}))
    ml.keep_rung(st, tmp_path, "c", 1)
    got = ml.load_ladder(st, tmp_path, "c")
    assert got.profile == "small" and got.caps["routine"] == 50_000 and got.kept_rung == 1
    assert ml.load_ladder(st, tmp_path, "c").kept_rung == 1  # reading does not use it up
    ml.forget_rung(st, tmp_path, "c")
    assert ml.load_ladder(st, tmp_path, "c").kept_rung is None
    (tmp_path / "bad.ladder.json").write_text("{nope")
    assert ml.load_ladder(st, tmp_path, "bad") == ml.LadderSettings(enabled=True, profile="big")
    monkeypatch.setenv("RAT_LADDER", "0")
    assert ml.load_ladder(st, tmp_path, "bad") == ml.LadderSettings()


def test_an_old_asking_file_turns_its_ask_line_into_the_ceiling(tmp_path: Path) -> None:
    old = {"enabled": True, "profile": "small", "ceiling": 2, "ask_above": 1, "ask": True,
           "always_tiers": ["complex"], "grant_rung": 2, "caps": {"light": 20000}, "max_model_calls": 15}
    (tmp_path / "c.ladder.json").write_text(json.dumps(old))
    got = ml.load_ladder(_Store(tmp_path), tmp_path, "c")
    assert got.ceiling == 1 and got.kept_rung is None and got.profile == "small" and got.caps["light"] == 80_000
    old["ask"] = False  # it already climbed without asking: its ceiling stands
    (tmp_path / "c.ladder.json").write_text(json.dumps(old))
    assert ml.load_ladder(_Store(tmp_path), tmp_path, "c").ceiling == 2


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

    monkeypatch.setattr(eng, "probe_runtimes", lambda: (
        RuntimeStatus("agy-gemini", True, "/x/agy", True, "ready"),
        RuntimeStatus("claude", True, "/x/claude", True, "ready"),
    ))
    return eng


def _work(tmp_path: Path) -> Path:
    work = tmp_path / "proj"
    work.mkdir(exist_ok=True)
    return work


def test_engine_routes_by_rung_and_caps_the_turn(tmp_path: Path, monkeypatch) -> None:
    calls: list[dict] = []
    eng = _engine(tmp_path, monkeypatch, [], calls)
    work = _work(tmp_path)
    st = eng.store.load_state()
    ml.save_ladder(eng.store, work, "c", ON)
    eng.execute_chat_turn(COMPLEX, work, "c", st, pinned_agent="agy-gemini")
    first = calls[-1]
    assert (first["agent"], first["model"]) == ("agy-gemini", "gemini-4-neon-medium")  # the default ceiling
    assert first["budget"].turn_token_cap == 300_000 and first["budget"].max_model_calls == 40
    assert first["call_meta"]["route_reason"].startswith("ladder neon-medium")
    assert ml.escalate_instruction() not in first["prompt"]  # at the ceiling there is nowhere to climb
    ml.save_ladder(eng.store, work, "c", replace(ON, ceiling=2))
    eng.execute_chat_turn(COMPLEX, work, "c", st, pinned_agent="agy-gemini")
    assert calls[-1]["model"] == "gemini-4-neon-high"


def test_a_pinned_model_runs_first_and_is_not_told_to_escalate(tmp_path: Path, monkeypatch) -> None:
    calls: list[dict] = []
    eng = _engine(tmp_path, monkeypatch, [{}, {"exit": 1, "text": "boom"}], calls)
    work = _work(tmp_path)
    st = eng.store.load_state()
    ml.save_ladder(eng.store, work, "c", SMALL)
    eng.execute_chat_turn("add a --dry-run flag to cli.py", work, "c", st, pinned_agent="claude", model="sonnet")
    assert [c["model"] for c in calls] == ["sonnet"]
    assert ml.escalate_instruction() not in calls[0]["prompt"]
    notes: list[tuple] = []
    eng.execute_chat_turn("now rename it", work, "c", st, pinned_agent="claude", model="sonnet",
                          on_switch=lambda *a: notes.append(a))
    assert [c["model"] for c in calls] == ["sonnet", "sonnet"]  # a failed run does not climb past the pin
    assert "sonnet is the model you pinned (/model)" in notes[-1][3]  # /ladder top cannot lift a pin


def test_escalate_climbs_one_rung_in_the_same_turn_and_keeps_it(tmp_path: Path, monkeypatch) -> None:
    calls: list[dict] = []
    eng = _engine(tmp_path, monkeypatch, [{"text": "ESCALATE: needs a schema change"}, {"text": "Done."}], calls)
    work = _work(tmp_path)
    st = eng.store.load_state()
    ml.save_ladder(eng.store, work, "c", SMALL)
    switches: list[tuple] = []
    out = eng.execute_chat_turn("add a --dry-run flag to cli.py", work, "c", st,
                                on_switch=lambda *a: switches.append(a))
    assert [c["model"] for c in calls] == ["gemini-4-neon-low", "gemini-4-neon-medium"]
    assert ml.escalate_instruction() in calls[0]["prompt"]
    assert calls[1]["prompt"].startswith("add a --dry-run flag to cli.py") and "[Escalated from neon-low" in calls[1]["prompt"]
    assert ml.escalate_instruction() not in calls[1]["prompt"]
    assert calls[1]["budget"].turn_token_cap == 300_000  # the model called it too hard: a big task from here on
    assert out.response_text == "Done." and out.ladder_offer is None
    assert switches and "neon-low → neon-medium: model asked: needs a schema change" in switches[-1][3]
    assert ml.load_ladder(eng.store, work, "c").kept_rung == 1
    eng.execute_chat_turn("add a --dry-run flag to cli.py", work, "c", st)
    assert calls[-1]["model"] == "gemini-4-neon-medium" and len(calls) == 3  # kept: no second haiku-style try


def test_a_failed_claude_run_climbs_once_through_the_ladder_only(tmp_path: Path, monkeypatch) -> None:
    calls: list[dict] = []
    eng = _engine(tmp_path, monkeypatch, [{"exit": 1, "text": "boom"}, {"exit": 1, "text": "boom"}], calls)
    work = _work(tmp_path)
    st = eng.store.load_state()
    ml.save_ladder(eng.store, work, "c", replace(SMALL, ceiling=2))
    eng.execute_chat_turn("add a --dry-run flag to cli.py", work, "c", st, pinned_agent="claude")
    # haiku, then the ladder's sonnet; no extra haiku→sonnet retry and no second climb to opus
    assert [c["model"] for c in calls] == ["haiku", "sonnet"]


def test_cap_stop_and_ceiling_never_ask_or_rerun(tmp_path: Path, monkeypatch) -> None:
    calls: list[dict] = []
    eng = _engine(tmp_path, monkeypatch, [{"stopped": "turn_cap", "exit": 1, "text": "half"}], calls)
    work = _work(tmp_path)
    st = eng.store.load_state()
    ml.save_ladder(eng.store, work, "c", SMALL)
    out = eng.execute_chat_turn("add a --dry-run flag to cli.py", work, "c", st)
    assert out.ladder_offer is None and len(calls) == 1

    calls.clear()
    eng2 = _engine(tmp_path, monkeypatch, [{"text": "ESCALATE: x"}], calls)
    ml.save_ladder(eng2.store, work, "c2", ON)
    switches: list[tuple] = []
    out2 = eng2.execute_chat_turn("add a --dry-run flag to cli.py", work, "c2", st,
                                  on_switch=lambda *a: switches.append(a))
    assert len(calls) == 1 and out2.ladder_offer is None
    assert "ceiling" in switches[-1][3]

    # the ladder is off: no climb, routing as before
    calls.clear()
    ml.save_ladder(eng.store, work, "c3", ml.LadderSettings())
    eng3 = _engine(tmp_path, monkeypatch, [{"text": "ESCALATE: x"}], calls)
    out3 = eng3.execute_chat_turn("add a --dry-run flag to cli.py", work, "c3", st)
    assert out3.ladder_offer is None and "budget" not in calls[-1] and len(calls) == 1


def test_a_new_topic_drops_the_kept_rung(tmp_path: Path, monkeypatch) -> None:
    from rat.store import SessionTurn

    eng = _engine(tmp_path, monkeypatch, [], [])
    work = _work(tmp_path)
    ml.save_ladder(eng.store, work, "c", replace(SMALL, kept_rung=1))
    recent = [SessionTurn("t", "agy-gemini", "add a --dry-run flag to the cli parser and its tests",
                          "Added --dry-run to cli.py and tests/test_cli.py.", "verified")] * 3
    same = eng._ladder_plan("make the --dry-run flag in the cli parser print the plan", work, "c", "k", None, None,
                            "primary", False, False, recent)
    assert same.model == "gemini-4-neon-medium"
    other = eng._ladder_plan("write release notes for the macOS installer translations", work, "c", "k", None, None,
                             "primary", False, False, recent)
    assert other.model == "gemini-4-neon-low" and ml.load_ladder(eng.store, work, "c").kept_rung is None


def test_rats_own_continue_keeps_the_rung_a_climb_reached(tmp_path: Path, monkeypatch) -> None:
    from rat.store import SessionTurn

    eng = _engine(tmp_path, monkeypatch, [], [])
    work = _work(tmp_path)
    asked = "format the Word report like the sample"
    recent = [SessionTurn("t", "claude", asked, "ESCALATE: many documents", "verified"),
              SessionTurn("t", "claude", ml.escalation_prompt(asked, "haiku", "model asked: many documents"), "Margins changed.", "rejected")]
    for ceiling in (1, 2):  # with opus allowed too, the task's one climb stays the one it made
        ml.save_ladder(eng.store, work, "c", replace(SMALL, kept_rung=1, ceiling=ceiling))
        plan = eng._ladder_plan(ml.CONTINUE_PROMPT, work, "c", "k", "claude", None, "primary", False, False, recent)
        assert (plan.rung, plan.model, plan.tier) == (1, "sonnet", "complex")
        assert ml.load_ladder(eng.store, work, "c").kept_rung == 1
        climb = eng._ladder_plan(recent[1].prompt, work, "c", "k", "claude", None, "escalation", False, False, recent[:1])
        assert (climb.rung, climb.tier) == (1, "complex")


def test_climb_then_cap_stop_auto_continues_on_climbed_rung(tmp_path: Path, monkeypatch) -> None:
    calls: list[dict] = []
    eng = _engine(
        tmp_path,
        monkeypatch,
        [
            {"text": "ESCALATE: multi-document docx rebuild"},
            {"stopped": "turn_cap", "exit": 1, "text": "halfway"},
            {"text": "Finished docx."},
        ],
        calls,
    )
    monkeypatch.setenv("RAT_AUTO_CONTINUE", "1")
    work = _work(tmp_path)
    st = eng.store.load_state()
    ml.save_ladder(eng.store, work, "c", SMALL)
    out = eng.execute_chat_turn("format the docx files", work, "c", st)
    assert [c["model"] for c in calls] == ["gemini-4-neon-low", "gemini-4-neon-medium", "gemini-4-neon-medium"]
    assert [c["call_meta"]["role"] for c in calls] == ["primary", "escalation", "continue"]
    assert out.response_text == "Finished docx."


def test_failed_check_twice_on_the_ladder_does_not_switch_lanes(tmp_path: Path, monkeypatch) -> None:
    fail = CheckResult("pytest -q", 1, 1.0, "1 failed")
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    work = _work(tmp_path)
    seen: list[str] = []
    plan = ml.plan_turn(SMALL, "routine")

    def fake_turn(prompt, workdir, chat_id, state, **kw):
        seen.append(kw.get("role", "primary"))
        eng._ladder_turns()[f"{project_slug(workdir.resolve())}:{chat_id}"] = (plan, prompt)
        res = AgentResult(stdout="", stderr="", exit_code=0, diff="+x", agent_name="agy-cheap", tokens=10)
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", "done", check=fail)

    monkeypatch.setattr(eng, "_execute_chat_turn", fake_turn)
    eng.execute_chat_turn("fix it", work, "c", None)
    assert seen == ["primary", "check_fix"]  # no check_escalation turn on another lane


def test_ladder_command_and_table(tmp_path: Path, capsys) -> None:
    from rat.commands.cmd_routing import _cmd_ladder
    from rat.commands.table import SLASH_COMMANDS

    assert any(name == "/ladder" for name, _ in SLASH_COMMANDS)
    text = ml.format_settings(replace(SMALL, ceiling=2, kept_rung=1), "claude")
    assert text.startswith("ladder small") and "opus*" in text and "kept on sonnet" in text
    pinned = ml.format_settings(replace(SMALL, kept_rung=1), "claude", "opus")
    assert "opus (pinned)" in pinned and "haiku" not in pinned and "climbs" not in pinned and "kept" not in pinned
    assert "asks" not in text
    assert json.dumps(ml.LadderSettings().__dict__["caps"])  # caps stay JSON-able
    ctx = _ctx(tmp_path, "claude", None)
    _cmd_ladder("/ladder top opus", ctx)
    assert ml.load_ladder(ctx.engine.store, tmp_path, "c").ceiling == 2
    ml.keep_rung(ctx.engine.store, tmp_path, "c", 1)
    _cmd_ladder("/ladder forget", ctx)
    assert ml.load_ladder(ctx.engine.store, tmp_path, "c").kept_rung is None


def _ctx(tmp_path: Path, agent=None, model=None):
    from types import SimpleNamespace

    from rat.session import SessionConfig

    store = _Store(tmp_path)
    cfg = SessionConfig(agent, model, "build", "medium")
    return SimpleNamespace(engine=SimpleNamespace(store=store), cwd=tmp_path, chat_id="c",
                           sessions=SimpleNamespace(get_config=lambda *_a: cfg))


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
