"""How a turn's way through the graph is shown and kept: the card's row, the dock, the log, /graph."""
from __future__ import annotations

import re
import time
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat.adapters.base import AgentResult
from rat.commands.cmd_changes import _cmd_graph
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.flow import EDGES, FlowResult, Step
from rat.outcomes import RouteDecision, TurnOutcome
from rat.runtime import ActiveRunSnapshot
from rat.store import WorkspaceStore
from rat.ui.blocks import format_turn_footer
from rat.ui.dock import _run_meter
from rat.verifier import CheckResult, VerificationReport

_ANSI = re.compile(r"\x1b\[[0-9;]*m")
DIFF = "diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -1,1 +1,1 @@\n+x\n"
GREEN = CheckResult("pytest -q", 0, 3.2, "1 passed")
RED = CheckResult("pytest -q", 1, 3.2, "E   assert 1 == 2\n1 failed")
DO, RULES = Step("do", "changed", note="claude"), Step("rules", "fine")
PASS, FAIL = Step("check", "green", note="3.2s"), Step("check", "red", ok=False, note="3.2s")
FIX = Step("fix", "changed", note="claude")
PROVEN = FlowResult("proven", "a test fails without this change",
                    (DO, RULES, FAIL, FIX, RULES, PASS, Step("prove", "old_fails")), True)


def _out(flow, check=GREEN, status="verified", **kw):
    res = AgentResult(stdout="", stderr="", exit_code=0, diff=DIFF if flow.changed else "", agent_name="claude",
                      wall_seconds=42.0)
    return TurnOutcome("t", res, VerificationReport(status=status, check=check), Path("raw"), "ok", check=check,
                       flow=flow, changed=flow.changed, **kw)


def _card(out, width=100):
    return [_ANSI.sub("", r) for r in format_turn_footer(out, width=width).splitlines()]


def test_the_card_shows_path_and_ending_on_one_row():
    row = next(r for r in _card(_out(PROVEN)) if "do ✓" in r)
    assert "do ✓ → check ✗ → fix ✓ → check ✓ → prove ✓" in row and "proven" in row


@pytest.mark.parametrize("flow, check", [
    (replace(PROVEN, end="passed", reason="cannot tell what the old code does"), GREEN),
    (FlowResult("failed", "the check failed after 2 fixes · /tree can split the task",
                (DO, FAIL, FIX, FAIL, FIX, FAIL), True), RED),
    (FlowResult("passed", "no test covers it", (DO, FAIL, FIX, FAIL, FIX, PASS, Step("prove", "old_passes_bug", ok=False),
                Step("add_test", "changed"), PASS, Step("prove", "old_passes_bug", ok=False)), True), GREEN),
])
def test_a_narrow_terminal_keeps_the_ending_and_drops_the_path(flow, check):
    path = " → ".join(f"{s.node} {'✓' if s.ok else '✗'}" for s in flow.path if s.node != "rules")
    for width in (60, 80):
        rows = _card(_out(flow, check), width=width)
        assert max(len(r) for r in rows) < width and len(rows) <= 3
        assert f"{flow.end}: {flow.reason[:40]}" in rows[0]
        assert path in rows[0] or "→" not in rows[0]  # whole or not at all: /graph has it


def test_a_long_check_command_does_not_push_out_the_reason(monkeypatch):
    monkeypatch.setattr("rat.ui.blocks.find_check", lambda cwd: "uv run --no-sync python -m pytest -q && bun run lint && bun run build")
    out = replace(_out(FlowResult("not checked", "none", (DO,), True), None, "low"), check_note="none")
    assert _card(out, 80)[-1].startswith("! this project has no check · /check yes runs uv run --no-sync")


def test_a_proven_turn_shows_its_path_at_80_columns():
    row = _card(replace(_out(PROVEN), model="sonnet"), width=80)[0]
    assert row == "✓ claude · sonnet · 42s · do ✓ → check ✗ → fix ✓ → check ✓ → prove ✓  proven"


def test_an_answer_shows_no_path():
    out = _out(FlowResult("answered", "no file changed", (Step("do", "unchanged"),), False), check=None)
    assert len(_card(out)) == 1


def test_the_card_has_one_line_about_the_check():
    card = "\n".join(_card(_out(PROVEN)))
    assert card.count("proven") == 1 and "pytest -q" not in card
    passed = _out(FlowResult("passed", "no test covers it", (DO, PASS, Step("prove", "old_passes", ok=False)), True),
                  status="low")
    card = "\n".join(_card(passed))
    assert "passed: no test covers it" in card and "\n  │ !" not in card


def test_a_failed_check_keeps_its_output_line():
    flow = FlowResult("failed", "the check failed after 2 fixes · /tree can split the task", (DO, FAIL, FIX, FAIL, FIX, FAIL), True)
    card = "\n".join(_card(_out(flow, RED, status="rejected")))
    assert "✕ check failed (exit 1): pytest -q — 1 failed" in card and "failed: the check failed after 2 fixes" in card


def test_not_checked_is_the_ending(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    (tmp_path / "Cargo.toml").write_text("")
    out = _out(FlowResult("not checked", "none", (DO, Step("check", "unchecked", note="none")), True), None, "low",
               check_note="none")
    card = "\n".join(_card(out, 120))
    assert card.count("not checked") == 1 and "do ✓" in card and "/check yes runs cargo test" in card
    rows = _card(out, 80)  # the command that helps is never cut off
    assert rows[0].endswith("do ✓  not checked") and rows[-1] == "! this project has no check · /check yes runs cargo test"
    rows = _card(replace(out, check_note="off"), 80)  # switched off by the user: said once, no advice
    assert rows[0].endswith("do ✓  not checked") and not any(r.startswith("!") for r in rows)


def test_the_meter_names_the_node_after_do():
    now = time.monotonic()
    snap = ActiveRunSnapshot("k", "claude", "build", now - 190, 0, False, 0, "")
    assert _run_meter(replace(snap, node="check"), now) == "check · 3m 10s"
    assert _run_meter(replace(snap, node="do"), now) == _run_meter(snap, now) == "3m 10s"


@pytest.fixture
def ctx(tmp_path):
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    return SimpleNamespace(cwd=tmp_path, chat_id="c1", engine=SimpleNamespace(store=store))


def test_flow_round_trip_and_a_broken_line_is_skipped(ctx):
    store = ctx.engine.store
    assert store.last_flow(ctx.cwd, "c1") is None
    store.append_flow(ctx.cwd, "c1", PROVEN, tokens=1200, check_seconds=3.2)
    with store.flow_file(ctx.cwd).open("a") as fh:
        fh.write('{"chat": "c1", "end": \n[1]\n')
    row = store.last_flow(ctx.cwd, "c1")
    assert (row["end"], row["reason"], row["changed"], row["tokens"], row["check_seconds"]) == \
        ("proven", PROVEN.reason, True, 1200, 3.2)
    assert row["path"][2] == {"node": "check", "fact": "red", "ok": False, "note": "3.2s"} and row["at"] > 0


def test_last_flow_is_per_chat_and_the_log_is_not_a_chat(ctx):
    store = ctx.engine.store
    store.append_flow(ctx.cwd, "c1", PROVEN, tokens=1, check_seconds=None)
    before = store.list_chats(ctx.cwd)
    store.append_flow(ctx.cwd, "c2", replace(PROVEN, end="failed"), tokens=1, check_seconds=None)
    assert store.last_flow(ctx.cwd, "c1")["end"] == "proven" and store.last_flow(ctx.cwd, "c2")["end"] == "failed"
    assert store.list_chats(ctx.cwd) == before


def test_graph_shows_each_step_with_its_reason(ctx, capsys):
    ctx.engine.store.append_flow(ctx.cwd, "c1", PROVEN, tokens=1, check_seconds=3.2)
    _cmd_graph("/graph", ctx)
    out = _ANSI.sub("", capsys.readouterr().out)
    assert "check ✗" in out and "the check failed" in out and "proven" in out and "a test fails without this change" in out


def test_graph_without_a_flow_says_so(ctx, capsys):
    _cmd_graph("/graph", ctx)
    assert "no turn" in capsys.readouterr().out


def test_graph_map_has_every_node(ctx, capsys):
    _cmd_graph("/graph map", ctx)
    out = capsys.readouterr().out
    assert all(e.node in out and e.to in out for e in EDGES)


def _turn(tmp_path, **kw):
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng._execute_chat_turn = lambda *a, **k: _out(FlowResult("", "", (), True), start_tree="")
    return eng, lambda: eng.execute_chat_turn("add a flag", tmp_path, "c1", None, **kw)


def test_a_turn_is_logged(tmp_path):
    eng, go = _turn(tmp_path)
    go()
    row = eng.store.last_flow(tmp_path, "c1")
    assert row["end"] == "passed" and row["check_seconds"] == 3.2


def test_a_flow_that_cannot_be_written_does_not_fail_the_turn(tmp_path, monkeypatch):
    eng, go = _turn(tmp_path)

    def full(*a, **kw):
        raise OSError("disk full")
    monkeypatch.setattr(eng.store, "append_flow", full)
    assert go().flow.end == "passed"


def test_a_running_chat_knows_its_node(tmp_path):
    from rat.runtime import ExecutionManager, TurnFinishedEvent
    from rat.session import SessionManager

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    rt = ExecutionManager(eng, SessionManager(eng.store, eng.store.load_state()))
    seen = []

    def turn(*a, on_node, **kw):
        on_node("check")
        until = time.monotonic() + 5  # the turn may run in its own process: the dock hears of it by event
        while time.monotonic() < until and [s.node for s in rt.snapshots()] != ["check"]:
            time.sleep(0.01)
        seen.extend(s.node for s in rt.snapshots())
        return _out(PROVEN)

    eng.execute_chat_turn = turn
    eng.choose_agent = lambda **_kw: RouteDecision("claude", "t", ())  # also where no agent CLI is installed
    rt.submit(tmp_path, "c1", "go")
    while not isinstance(rt.event_queue.get(timeout=5), TurnFinishedEvent):
        pass
    assert seen == ["check"]


def test_the_json_answer_has_path_and_end():
    from rat.application import serialize_outcome

    data = serialize_outcome(_out(PROVEN))
    assert data["end"] == "proven" and data["end_reason"] == PROVEN.reason and data["path"][0]["node"] == "do"
    assert serialize_outcome(replace(_out(PROVEN), flow=None))["path"] == []


def test_the_engine_says_when_its_check_starts(tmp_path):
    from rat.turn_verify import verify_outcome

    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    store.set_check_cmd(tmp_path, "true")
    seen = []
    verify_outcome(store, tmp_path, _out(PROVEN, check=None), "claude", "build", None, cancelled=False, timeout=5.0,
                   on_node=seen.append)
    assert seen == ["check"]


def test_a_broken_rule_shows_the_first_line_and_how_many_more():
    flow = FlowResult("failed", "the change breaks a rule after 1 fix", (DO, Step("rules", "broken", ok=False)), True)
    card = _card(_out(flow, None, "rejected", rule_hits=("a.py:1: no print", "a.py:2: no print")))
    row = next(r for r in card if "✕ rule" in r)
    assert "a.py:1: no print" in row and "1 more" in row and any("rules ✗" in r for r in card)
