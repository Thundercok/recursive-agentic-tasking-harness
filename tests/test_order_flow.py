"""A go-on order through the turn graph. The agent is scripted; asserted are the calls and how the order ends."""
from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path

import pytest

from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.order import parse_order
from rat.outcomes import RouteDecision, TurnOutcome
from rat.store import SessionTurn
from rat.verifier import VerificationReport
from tests.test_permissions import _DENIED_STEP
from tests.test_turn_flow import GREEN, RED, Run, _out

ORDER = "go on until done, max 300k"
SAFE = "Step done.\n<ask>\nDo the next step?\n1. Yes, do it *\n2. Stop here\n</ask>"
PUSH = "Done.\n<ask>\nPush the 3 commits?\n1. Yes, push them *\n2. Not yet\n</ask>"
TURBO = "Hm.\n<ask>\nDid you enable Full Disk Access?\n1. Yes, I did it and it still fails *\n2. No\n</ask>"
NEXT = "All done.\n<ask>\nWhat next?\n1. Add a dark theme *\n2. Nothing\n</ask>"
DONE = "All steps are done."


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    for name in ("RAT_FIX_CHECK", "RAT_ESCALATE_CHECK", "RAT_AUTO_CONTINUE", "RAT_LOOP_TOKEN_BUDGET", "RAT_CLAUDE_DEFAULT_MODEL"):
        monkeypatch.delenv(name, raising=False)


class Order(Run):
    """One order in a chat whose last typed request is "add a --json flag"."""

    def __init__(self, tmp_path, replies, history=(("add a --json flag", SAFE),), low="", **kw):
        super().__init__(tmp_path, replies, **kw)
        for prompt, reply in history:
            self.eng.store.append_turn(self.work, SessionTurn.make("claude", prompt, reply, "verified"), chat_id="c")
        self.eng._no_go_on = lambda *a: low

    def go(self, prompt=ORDER, **kw):
        return super().go(prompt, **kw)


def _step(check=GREEN, text=SAFE, **kw):
    return _out(check, text=text, diff="+x", **kw)


def test_goes_on_until_no_question_is_left(tmp_path):
    r = Order(tmp_path, [_step(), _step(text=DONE)])
    flow = r.go()
    assert (flow.end, flow.proof, flow.order) == ("done", "passed", True) and r.roles == ["primary", "go_on"]
    first, second = (prompt for prompt, _ in r.calls)
    assert first.startswith("You have an order. Goal: add a --json flag. It is finished when: done.")
    assert second.startswith("The order already covers safe steps.") and "Goal: add a --json flag." in second
    assert [s.node for s in flow.path if s.node in ("do", "ask", "go_on")] == ["do", "ask", "go_on", "ask"]


@pytest.mark.parametrize("text", [PUSH, TURBO, "Which colour do you like?"])
def test_a_question_that_is_yours_is_left_to_you(tmp_path, text):
    r = Order(tmp_path, [_step(text=text)])
    flow = r.go()
    assert (flow.end, flow.reason, flow.proof) == ("needs you", "this question is yours", "passed") and len(r.calls) == 1


def test_what_next_is_done(tmp_path):
    r = Order(tmp_path, [_step(text=NEXT)])
    assert r.go().end == "done" and len(r.calls) == 1


def test_asking_twice_without_a_change_stops(tmp_path):
    r = Order(tmp_path, [_step(), _out(text=SAFE)])
    flow = r.go()
    assert (flow.end, flow.reason) == ("needs you", "it asked again without changing a file") and len(r.calls) == 2


def test_a_plan_that_asks_before_it_starts_is_gone_on_with(tmp_path):
    r = Order(tmp_path, [_out(text=SAFE), _step(text=DONE)])  # the first step changed nothing: that is no second asking
    assert r.go().end == "done" and len(r.calls) == 2


def test_three_go_ons_at_most(tmp_path):
    r = Order(tmp_path, [_step()] * 5)
    flow = r.go()
    assert (flow.end, flow.reason) == ("needs you", "3 go-ons are used") and len(r.calls) == 4


def test_the_token_limit_stops_it(tmp_path):
    r = Order(tmp_path, [_step(tokens=250_000)])
    flow = r.go("go on until done, max 200k")
    assert (flow.end, flow.reason) == ("stopped", "the order's limit is used up") and len(r.calls) == 1


def test_the_orders_limit_replaces_the_loop_limit(tmp_path, monkeypatch):
    monkeypatch.setenv("RAT_LOOP_TOKEN_BUDGET", "500")
    r = Order(tmp_path, [_step(RED, "Hm."), _step(RED, "Hm."), _step(text=DONE)])
    assert r.go().end == "done" and r.roles == ["primary", "check_fix", "check_escalation"]


def test_low_quota_stops_it(tmp_path):
    r = Order(tmp_path, [_step()], low="claude quota is under the 15% floor")
    flow = r.go()
    assert (flow.end, flow.reason) == ("stopped", "claude quota is under the 15% floor") and len(r.calls) == 1


def test_low_quota_does_not_hide_that_it_is_done(tmp_path):
    assert Order(tmp_path, [_step(text=DONE)], low="low").go().end == "done"


def test_fixes_start_fresh_after_a_go_on(tmp_path):
    r = Order(tmp_path, [_step(RED), _step(), _step(RED, "Hm."), _step(text=DONE)])
    assert r.go().end == "done" and r.roles == ["primary", "check_fix", "go_on", "check_fix"]


def test_a_safe_step_offered_before_a_fix_is_not_forgotten(tmp_path):
    r = Order(tmp_path, [_step(RED), _step(text="Fixed the test."), _step(text=DONE)])
    assert r.go().end == "done" and r.roles == ["primary", "check_fix", "go_on"]


def test_a_failed_step_ends_the_order(tmp_path):
    r = Order(tmp_path, [_step(), _step(RED), _step(RED), _step(RED)])
    flow = r.go()
    assert (flow.end, flow.proof) == ("failed", "") and r.roles == ["primary", "go_on", "check_fix", "check_escalation"]


def test_a_blocked_tool_is_yours(tmp_path):
    out = _step(text=DONE)
    r = Order(tmp_path, [replace(out, result=replace(out.result, stdout=_DENIED_STEP))])
    assert r.go().end == "needs you" and len(r.calls) == 1


def test_an_isolated_turn_stops_after_one_step(tmp_path):
    r = Order(tmp_path, [_step(worktree_path=tmp_path)])
    flow = r.go()
    assert flow.end == "needs you" and "its own copy" in flow.reason and len(r.calls) == 1


def test_a_read_only_order_never_goes_on(tmp_path):
    r = Order(tmp_path, [_out(text=SAFE)])
    flow = r.go(mode="plan")
    assert flow.end == "needs you" and "plan" in flow.reason and len(r.calls) == 1


def test_every_step_is_judged_from_the_start(tmp_path):
    r = Order(tmp_path, [_step(start_tree="aaa"), _step(start_tree="bbb"), _step(text=DONE)])
    r.go()
    assert [kw.get("turn_start") for _, kw in r.calls] == [None, "aaa", "aaa"]


def test_done_with_no_goal_is_a_normal_message(tmp_path):
    r = Order(tmp_path, [_out(text=SAFE)], history=())
    flow = r.go()
    assert (flow.end, flow.order) == ("answered", False) and r.calls[0][0] == ORDER
    assert "route_text" not in r.calls[0][1] and "saved_as" not in r.calls[0][1]


def test_a_finish_line_of_its_own_is_a_goal(tmp_path):
    r = Order(tmp_path, [_step(text=DONE)], history=())
    assert r.go("go on until /quota shows the reset time").end == "done"
    assert "Goal: /quota shows the reset time." in r.calls[0][0]


def test_only_a_primary_turn_is_an_order(tmp_path):
    r = Order(tmp_path, [_step()])
    assert not r.go(role="leaf").order


def test_every_attempt_is_routed_by_the_goal_and_saved_as_the_order(tmp_path):
    r = Order(tmp_path, [_step(RED), _step(), _step(text=DONE)])
    r.go("go on until done, max 200k")
    assert {kw["route_text"] for _, kw in r.calls} == {"add a --json flag"}
    line = "go on until done, max 200k"
    assert [kw["saved_as"] for _, kw in r.calls] == [line, line, f"{line} (step 1)"]


def test_the_running_line_and_the_transcript_say_where_it_is(tmp_path):
    nodes, said = [], []
    r = Order(tmp_path, [_step(tokens=84_000), _step(RED, "Hm."), _step(text=DONE)],
              on_call=lambda n: r.calls[-1][1]["on_node"]("check"))
    r.go(on_node=nodes.append, on_continue=lambda *a: said.append(a))
    assert nodes == ["order · 0k of 300k", "order · 0k of 300k · check",
                     "order 1/3 · 84k of 300k", "order 1/3 · 84k of 300k · check",
                     "order 1/3 · 85k of 300k · fix", "order 1/3 · 85k of 300k · check"]
    assert said == [(1, 3, "order")]


def test_the_log_keeps_the_order(tmp_path):
    r = Order(tmp_path, [_step(), _step(text=DONE)])
    r.go()
    row = json.loads(r.eng.store.flow_file(r.work).read_text())
    assert row["end"] == "done" and row["order"] == {"max": 300_000, "go_ons": 1, "proof": "passed"}


def test_a_turn_without_an_order_logs_none(tmp_path):
    r = Order(tmp_path, [_step()])
    assert r.go("add a flag").end == "passed" and len(r.calls) == 1
    assert "order" not in json.loads(r.eng.store.flow_file(r.work).read_text())


# ── through the real engine ─────────────────────────────────────────────────

def _engine(tmp_path: Path, monkeypatch, replies: list[str]) -> tuple[WakeupEngine, list[str]]:
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setenv("RAT_LADDER", "off")
    monkeypatch.setattr("shutil.which", lambda _: None)
    eng, sent = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state")), []
    eng.chosen = []
    monkeypatch.setattr(eng, "choose_agent", lambda prompt="", preferred=None, **_kw: (
        eng.chosen.append(prompt) or RouteDecision(preferred or "agy-claude", "t", (), task_tier="routine")))

    def once(agent, prompt, **_kw):
        sent.append(prompt)
        res = AgentResult(stdout="ok", stderr="", exit_code=0, diff="", agent_name=agent, conversation_id="conv-1", tokens=1000)
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", replies.pop(0))

    monkeypatch.setattr(eng, "execute_once", once)
    return eng, sent


def test_an_order_saves_a_line_that_can_be_sent_again(tmp_path, monkeypatch):
    eng, sent = _engine(tmp_path, monkeypatch, [SAFE, SAFE, DONE])
    st = eng.store.load_state()
    eng.execute_chat_turn("add a --json flag", tmp_path, "c", st, extract_state=False)
    out = eng.execute_chat_turn(ORDER, tmp_path, "c", st, extract_state=False)
    assert out.flow.end == "done" and out.flow.proof == "answered" and "You have an order" in sent[1]
    saved = [t.prompt for t in eng.store.load_turns(tmp_path, chat_id="c")]
    assert saved == ["add a --json flag", ORDER, f"{ORDER} (step 1)"]
    assert parse_order(saved[-1]) == parse_order(ORDER)


def test_an_order_is_routed_by_its_goal_and_is_no_correction(tmp_path, monkeypatch):
    goal = "no, that is wrong, the flag must be --json"
    eng, _sent = _engine(tmp_path, monkeypatch, [SAFE, DONE])
    eng.store.append_turn(tmp_path, SessionTurn.make("claude", goal, SAFE, "verified"), chat_id="c")
    monkeypatch.setattr(eng.router, "penalize_last", lambda key: pytest.fail("the goal is not a new correction"))
    eng.execute_chat_turn(ORDER, tmp_path, "c", eng.store.load_state(), extract_state=False)
    assert eng.chosen == [goal, goal]


def test_rats_own_text_is_no_new_topic(tmp_path, monkeypatch):
    from rat import turn_context

    eng, _sent = _engine(tmp_path, monkeypatch, ["done", SAFE, DONE])
    st = eng.store.load_state()
    eng.execute_chat_turn("add retries to billing_router.py", tmp_path, "c", st, extract_state=False)
    seen: list[bool] = []
    real = turn_context.assess_topic_shift
    monkeypatch.setattr(turn_context, "assess_topic_shift", lambda *a, **k: seen.append(real(*a, **k).shifted) or real(*a, **k))
    eng.store.append_turn(tmp_path, SessionTurn.make("agy-claude", "also cover timeouts", SAFE, "verified"), chat_id="c")
    eng.execute_chat_turn(ORDER, tmp_path, "c", st, extract_state=False)
    assert seen and not any(seen)


def test_no_go_on_names_the_quota_or_the_chat_budget(tmp_path, monkeypatch):
    from rat import budget_guard, quota_screen

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr(quota_screen, "build_quota_report", lambda *a: [])
    assert eng._no_go_on(tmp_path, "c", "claude", "haiku") == ""
    budget_guard.save_chat_budget(eng.store, tmp_path, "c", budget_guard.ChatBudget(cap_tokens=10, on_exceed="block"))
    eng.store.append_turn(tmp_path, SessionTurn.make("claude", "x", "y", "verified", tokens=50), chat_id="c")
    assert "budget" in eng._no_go_on(tmp_path, "c", "claude", "haiku")
    assert eng._no_go_on(tmp_path, "c", "claude", "haiku", bypass_budget=True) == ""  # the user said yes to that already
    budget_guard.save_chat_budget(eng.store, tmp_path, "c", budget_guard.ChatBudget(cap_tokens=10))
    assert "budget" in eng._no_go_on(tmp_path, "c", "claude", "haiku")  # RAT would ask before the next message
