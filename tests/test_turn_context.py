"""turn_context: what a turn sends (context, history, conversation id) and how the thread is settled afterwards."""
from __future__ import annotations

from pathlib import Path

import pytest

from rat import subchat, turn_context as tcx
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.health import evaluate_chat_health
from rat.outcomes import RouteDecision, TurnOutcome
from rat.prompting import DEFAULT_REPLY_STYLE
from rat.store import SessionTurn, WorkspaceStore
from rat.turn_budget import FailStreaks
from rat.verifier import VerificationReport
from rat.warm_pool import WarmProcessPool


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for name in ("RAT_FAIL_STREAK", "WAKEUP_NO_ASSIST", "WAKEUP_REPLY_STYLE", "RAT_GITHUB"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")  # no repo radar: keeps prompts small and deterministic


@pytest.fixture
def store(tmp_path: Path) -> WorkspaceStore:
    return WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))


@pytest.fixture
def proj(tmp_path: Path) -> Path:
    p = tmp_path / "proj"
    p.mkdir()
    return p


def _turn(agent: str, n: int = 1) -> SessionTurn:
    return SessionTurn.make(agent=agent, prompt=f"q{n}", response=f"a{n}", verdict="verified", diff="", tokens=10)


# ── sticky lane ─────────────────────────────────────────────────────────────

def test_sticky_lane_is_the_last_stateful_lane_holding_a_conversation(store, proj) -> None:
    st = store.load_state()
    store.set_conversation_id(proj, "claude", "c-1", st, chat_id="x")
    assert tcx.sticky_lane(store, proj, st, "x", [_turn("claude")], None) == "claude"


def test_sticky_lane_needs_a_history_a_conversation_and_no_pin(store, proj) -> None:
    st = store.load_state()
    assert tcx.sticky_lane(store, proj, st, "x", [], None) is None
    assert tcx.sticky_lane(store, proj, st, "x", [_turn("claude")], None) is None  # no conversation id stored
    store.set_conversation_id(proj, "claude", "c-1", st, chat_id="x")
    assert tcx.sticky_lane(store, proj, st, "x", [_turn("claude")], "agy-gemini") is None  # pinned wins
    store.set_conversation_id(proj, "ollama", "o-1", st, chat_id="x")
    assert tcx.sticky_lane(store, proj, st, "x", [_turn("ollama")], None) is None  # local lanes never stick


# ── settle_conversation ─────────────────────────────────────────────────────

def _outcome(conv: str | None = "conv-new", stopped: str | None = None, exit_code: int = 0, verdict: str = "verified") -> TurnOutcome:
    res = AgentResult(stdout="ok", stderr="", exit_code=exit_code, diff="", agent_name="claude",
                      conversation_id=conv, stopped_reason=stopped)
    return TurnOutcome("t", res, VerificationReport(status=verdict), Path("raw"), "ans")


def _settle(store, proj, outcome, *, streaks=None, cancelled=False, conv_id="conv-old", lean=False, agent="claude", on_reset=None):
    st = store.load_state()
    return tcx.settle_conversation(
        store, proj, st, "x", "key", agent, outcome,
        conv_id=conv_id, cancelled=cancelled, lean=lean, fail_streaks=streaks or FailStreaks(),
        ledger_state_block="", proj_instructions="", r_hits=[], on_reset=on_reset,
    ), st


def test_a_good_turn_stores_the_new_conversation_id(store, proj) -> None:
    eff, st = _settle(store, proj, _outcome("conv-new"))
    assert eff == "conv-new"
    assert store.get_conversation_id(proj, "claude", st, chat_id="x") == "conv-new"


def test_a_stateless_lane_stores_nothing(store, proj) -> None:
    eff, st = _settle(store, proj, _outcome("conv-new"), agent="ollama")
    assert store.get_conversation_id(proj, "ollama", st, chat_id="x") is None


def test_a_cap_stop_keeps_the_conversation_so_the_continue_resumes_it(store, proj) -> None:
    st = store.load_state()
    store.set_conversation_id(proj, "claude", "conv-old", st, chat_id="x")
    eff, st = _settle(store, proj, _outcome("conv-new", stopped="turn_cap"))
    assert eff == "conv-new"
    assert store.get_conversation_id(proj, "claude", st, chat_id="x") == "conv-new"


def test_three_failures_in_a_row_clear_the_conversation(store, proj) -> None:
    streaks = FailStreaks()
    for i in range(3):
        eff, st = _settle(store, proj, _outcome("conv-new", exit_code=1), streaks=streaks)
        assert (eff is None) == (i == 2)
    assert store.get_conversation_id(proj, "claude", st, chat_id="x") is None


def test_a_cancelled_turn_neither_resets_nor_counts(store, proj) -> None:
    streaks = FailStreaks()
    eff, _ = _settle(store, proj, _outcome("conv-new", stopped="turn_cap", exit_code=1), streaks=streaks, cancelled=True)
    assert eff == "conv-new"
    assert streaks.count("key:claude") == 0


def test_falls_back_to_the_old_conversation_when_the_turn_returned_none(store, proj) -> None:
    eff, _ = _settle(store, proj, _outcome(None), conv_id="conv-old")
    assert eff == "conv-old"


# ── prepare_turn_context ────────────────────────────────────────────────────

def _prepare(store, proj, *, prompt="fix io.py", agent="claude", conv_id_stored=None, lean=False, history=0):
    st = store.load_state()
    for i in range(history):
        store.append_turn(proj, _turn(agent, i + 1), chat_id="x")
    if conv_id_stored:
        store.set_conversation_id(proj, agent, conv_id_stored, st, chat_id="x")
        store.set_synced_turn_count(proj, agent, history, st, chat_id="x")
    all_turns = store.load_turns(proj, chat_id="x")
    profile = subchat.profile_for(store, proj, "x")
    recent = all_turns[-profile.recent_window:]
    return tcx.prepare_turn_context(
        store, WarmProcessPool(), proj, "x", st, "key", prompt, "build",
        RouteDecision(agent, "t", ()), all_turns, recent, profile,
        evaluate_chat_health(recent, 200_000), lean=lean, eff_bypass=False, ladder_plan=None, role="primary",
    ), st


def test_a_fresh_thread_sends_the_prompt_with_history(store, proj) -> None:
    ctx, _ = _prepare(store, proj, history=2)
    assert ctx.conv_id is None
    assert "fix io.py" in ctx.full_prompt
    assert "q1" in ctx.context_prompt  # earlier turns ride along when there is no upstream thread
    assert ctx.breakdown["total"] >= ctx.breakdown["user_request"] > 0


def test_a_resumed_thread_sends_only_missed_turns(store, proj) -> None:
    ctx, _ = _prepare(store, proj, conv_id_stored="conv-1", history=2)
    assert ctx.conv_id == "conv-1"
    assert "q1" not in ctx.context_prompt  # the thread already holds them
    assert "fix io.py" in ctx.context_prompt
    assert ctx.resumed_thread


def test_lean_sends_the_bare_prompt_and_skips_instructions(store, proj) -> None:
    ctx, _ = _prepare(store, proj, lean=True, history=2)
    assert ctx.context_prompt == "fix io.py"
    assert ctx.proj_instructions == ""
    assert ctx.ctx_decision is None


def test_a_stateless_lane_never_has_a_conversation_id(store, proj) -> None:
    ctx, _ = _prepare(store, proj, agent="ollama", history=1)
    assert ctx.conv_id is None and not ctx.is_stateful


@pytest.fixture
def claude_md(tmp_path, monkeypatch) -> Path:
    """The person's own CLAUDE.md, which the Claude lane already sends with every run."""
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "cfg"))
    monkeypatch.delenv("RAT_CLAUDE_USER", raising=False)
    (tmp_path / "cfg").mkdir()
    return tmp_path / "cfg" / "CLAUDE.md"


def test_claude_turn_skips_the_reply_style_its_claude_md_already_has(store, proj, claude_md, monkeypatch) -> None:
    monkeypatch.setattr(tcx, "load_global_instructions", lambda: "[GLOBAL INSTRUCTIONS]\nCommit at milestones.")
    claude_md.write_text("# Me\n\n## \U0001f9e0 How to Write Replies (short)\n- Answer first.\n", encoding="utf-8")
    text = _prepare(store, proj)[0].full_prompt
    assert DEFAULT_REPLY_STYLE not in text and "Lead with the direct answer" not in text
    assert text.startswith("[REPLY STYLE: When you need the user to decide") and "</ask>" in text  # the 1/2 box needs it
    assert "Commit at milestones." in text  # not in CLAUDE.md, so not a duplicate
    assert DEFAULT_REPLY_STYLE in _prepare(store, proj, agent="agy-gemini")[0].full_prompt


@pytest.mark.parametrize("why", ["no file", "no reply rules", "user settings", "custom style"])
def test_claude_turn_keeps_the_whole_reply_style_otherwise(store, proj, claude_md, monkeypatch, why) -> None:
    style = DEFAULT_REPLY_STYLE
    if why != "no file":
        claude_md.write_text("Use tabs." if why == "no reply rules" else "## How to Write Replies\n", encoding="utf-8")
    if why == "user settings":
        monkeypatch.setenv("RAT_CLAUDE_USER", "1")
    if why == "custom style":
        style = "Talk like a pirate."
        monkeypatch.setenv("WAKEUP_REPLY_STYLE", style)
    assert _prepare(store, proj)[0].full_prompt.startswith(f"[REPLY STYLE: {style}]")


def test_on_reset_names_why_the_thread_was_cleared(store, proj, tmp_path) -> None:
    seen: list[str] = []
    _settle(store, proj, _outcome(stopped="turn_cap"), on_reset=seen.append)
    streaks = FailStreaks()
    for _ in range(3):
        _settle(store, proj, _outcome(exit_code=1), streaks=streaks, on_reset=seen.append)
    _settle(store, proj, _outcome(), on_reset=seen.append)  # a good turn: no reset
    assert seen == ["fail_streak"]  # a cap stop is not a reset


def test_append_reset_writes_one_row(tmp_path) -> None:
    from rat.reset_log import append_reset
    f = tmp_path / "s" / "resets.jsonl"
    append_reset(f, task_id="t1", agent="claude", chat_key="k", reason="turn_cap")
    row = __import__("json").loads(f.read_text())
    assert (row["task_id"], row["reason"]) == ("t1", "turn_cap")
