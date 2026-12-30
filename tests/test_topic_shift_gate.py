from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path

from rich.console import Console

from rat import shell
from rat.commands.types import CommandContext
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.store import SessionTurn
from rat.ui import ShellEventView


def _make_ctx(tmp_path: Path, turns_spec: list[tuple[str, int, float]]) -> CommandContext:
    """Create a CommandContext with synthetic turns: (prompt, context_tokens, age_seconds)."""
    tmp_path.mkdir(parents=True, exist_ok=True)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store)
    rt = ExecutionManager(eng, sm)
    view = ShellEventView(eng, sm, rt)
    now = datetime.now(timezone.utc)
    for idx, (prompt, ctx_tok, age_s) in enumerate(turns_spec, start=1):
        ts = (now - timedelta(seconds=age_s)).isoformat()
        turn = SessionTurn.make(
            "claude",
            prompt,
            f"ok {idx}",
            "verified",
            model="sonnet",
            context_tokens=ctx_tok,
        )
        eng.store.append_turn(tmp_path, replace(turn, timestamp=ts), chat_id="c1")
    return CommandContext(eng, sm, rt, view, Console(), tmp_path, "c1")


def test_topic_shift_gate_skips_short_warm_same_topic_or_dismissed(tmp_path: Path, monkeypatch) -> None:
    asked: list[str] = []

    async def _boom(title, items, **kw):
        asked.append(title)
        return "cancel", None

    monkeypatch.setattr(shell, "inline_select_async", _boom)

    # Fewer than 2 turns
    ctx1 = _make_ctx(tmp_path / "a", [("fix router bug in routing.py", 50_000, 10)])
    assert asyncio.run(shell._topic_shift_gate(ctx1, "completely unrelated database migration script")) is True

    # Warm chat, same topic (high keyword overlap)
    ctx2 = _make_ctx(
        tmp_path / "b",
        [
            ("fix router bug in routing.py", 50_000, 20),
            ("update router tests in test_routing.py", 55_000, 10),
        ],
    )
    assert asyncio.run(shell._topic_shift_gate(ctx2, "check router bug and update routing.py tests")) is True

    # Warm chat, short follow-up (< 3 keywords)
    assert asyncio.run(shell._topic_shift_gate(ctx2, "yes do it")) is True

    # Warm chat, small context (< 20k) and recent (< TTL)
    ctx3 = _make_ctx(
        tmp_path / "c",
        [
            ("fix router bug in routing.py", 8_000, 20),
            ("update router tests in test_routing.py", 9_000, 10),
        ],
    )
    assert asyncio.run(shell._topic_shift_gate(ctx3, "completely unrelated database migration script")) is True

    assert asked == []


def test_topic_shift_gate_triggers_on_warm_new_topic_and_handles_choices(tmp_path: Path, monkeypatch) -> None:
    turns = [
        ("fix router bug in routing.py", 50_000, 30),
        ("update router tests in test_routing.py", 52_000, 15),
    ]
    new_topic = "write postgres migration schema for billing invoices"

    # 1. "new": creates fresh chat and returns True so prompt sends there
    ctx_new = _make_ctx(tmp_path / "new", turns)

    async def _pick_new(title, items, **kw):
        assert "new topic" in title and "52k ctx" in title
        return "new", None

    monkeypatch.setattr(shell, "inline_select_async", _pick_new)
    assert asyncio.run(shell._topic_shift_gate(ctx_new, new_topic)) is True
    assert ctx_new.chat_id != "c1"

    # 2. "sub": dispatches /sub and returns False (no double-send)
    ctx_sub = _make_ctx(tmp_path / "sub", turns)
    dispatched: list[str] = []

    async def _pick_sub(title, items, **kw):
        return "sub", None

    monkeypatch.setattr(shell, "inline_select_async", _pick_sub)
    monkeypatch.setattr(shell, "dispatch_command", lambda cmd, _ctx: dispatched.append(cmd))
    assert asyncio.run(shell._topic_shift_gate(ctx_sub, new_topic)) is False
    assert dispatched == [f"/sub {new_topic}"]

    # 3. "stay": dismisses this chat and returns True; next check skips silently
    ctx_stay = _make_ctx(tmp_path / "stay", turns)
    seen = 0

    async def _pick_stay(title, items, **kw):
        nonlocal seen
        seen += 1
        return "stay", None

    monkeypatch.setattr(shell, "inline_select_async", _pick_stay)
    assert asyncio.run(shell._topic_shift_gate(ctx_stay, new_topic)) is True
    assert asyncio.run(shell._topic_shift_gate(ctx_stay, new_topic)) is True
    assert seen == 1

    # 4. "cancel": saves draft and returns False
    ctx_cancel = _make_ctx(tmp_path / "cancel", turns)

    async def _pick_cancel(title, items, **kw):
        return "cancel", None

    monkeypatch.setattr(shell, "inline_select_async", _pick_cancel)
    assert asyncio.run(shell._topic_shift_gate(ctx_cancel, new_topic)) is False
    assert ctx_cancel.sessions.get_draft(ctx_cancel.cwd, "c1") == new_topic


def test_topic_shift_gate_idle_floor_and_stale_launch_check(tmp_path: Path, monkeypatch) -> None:
    # Small/medium idle chat (< 40k ctx) does NOT nag.
    ctx_tiny = _make_ctx(
        tmp_path / "idle_tiny",
        [
            ("fix router bug in routing.py", 25_000, 7500),
            ("update router tests in test_routing.py", 30_000, 7200),
        ],
    )

    async def _boom(title, items, **kw):
        raise AssertionError(f"should not prompt for small idle chat: {title}")

    monkeypatch.setattr(shell, "inline_select_async", _boom)
    assert asyncio.run(shell._topic_shift_gate(ctx_tiny, "continue router bug fix routing.py")) is True
    asyncio.run(shell._stale_launch_check(ctx_tiny))

    # Idle chat >= 40k ctx triggers both pre-flight gate and launch check.
    turns = [
        ("fix router bug in routing.py", 41_000, 7500),
        ("update router tests in test_routing.py", 42_000, 7200),
    ]
    ctx_idle = _make_ctx(tmp_path / "idle_big", turns)
    titles: list[str] = []

    async def _pick_stay(title, items, **kw):
        titles.append(title)
        return "stay", None

    monkeypatch.setattr(shell, "inline_select_async", _pick_stay)
    assert asyncio.run(shell._topic_shift_gate(ctx_idle, "continue router bug fix routing.py")) is True
    assert len(titles) == 1 and "idle" in titles[0] and "42k ctx" in titles[0]

    # Dismissal persists across SessionManager restart.
    eng2 = WakeupEngine(WakeupConfig(state_dir=tmp_path / "idle_big" / "state"))
    sm2 = SessionManager(eng2.store)
    assert sm2.is_topic_dismissed(ctx_idle.cwd, "c1") is True

    # Launch check: "new" switches to a fresh chat.
    ctx_launch = _make_ctx(tmp_path / "launch_new", turns)

    async def _pick_new(title, items, **kw):
        assert "resumed old chat" in title and "42k ctx" in title
        return "new", None

    monkeypatch.setattr(shell, "inline_select_async", _pick_new)
    asyncio.run(shell._stale_launch_check(ctx_launch))
    assert ctx_launch.chat_id != "c1"


def test_assess_topic_shift_multi_signal() -> None:
    from rat.context_controller import assess_topic_shift

    history = [
        replace(
            SessionTurn.make("claude", "fix router bug", "updated dispatch logic in billing_router.py", "verified"),
            diff="diff --git a/rat/invoice_queue.py b/rat/invoice_queue.py\n+++ b/rat/invoice_queue.py\n",
        ),
        SessionTurn.make("claude", "run tests now", "all router assertions pass", "verified"),
    ]
    # Matches file mentioned only in response (not prompt)
    assert assess_topic_shift("check edge case inside billing_router.py for retries", history).shifted is False
    # Matches file touched only in diff
    assert assess_topic_shift("inspect retry behavior for invoice_queue module", history).shifted is False
    # Continuation cue with partial overlap
    assert assess_topic_shift("also check dispatch retry timeout handling", history).shifted is False
    # Vietnamese follow-ups with continuation / anaphora cues stay in the same thread
    assert assess_topic_shift("ý là nó xử lý retry chỗ đó sai á", history).shifted is False
    assert assess_topic_shift("chưa, kiểm tra lại logic dispatch ở trên", history).shifted is False
    # Truly unrelated topic with 0 shared terms/files
    res = assess_topic_shift("write kubernetes helm chart for prometheus alerting", history)
    assert res.shifted is True
    assert res.file_overlap == 0


def test_an_option_the_last_reply_offered_is_never_a_topic_shift() -> None:
    from rat.context_controller import assess_topic_shift

    # The options sit past the part of the reply the word check reads, as in a long answer.
    long_reply = (
        "Router retries now back off. " * 100
        + "<ask>\nWhat next?\n1. Draft `kubernetes` helm chart for **prometheus** alerting *\n2. Stop here\n</ask>"
    )
    history = [
        SessionTurn.make("claude", "fix router bug", "updated dispatch logic", "verified"),
        SessionTurn.make("claude", "run tests now", long_reply, "verified"),
    ]
    pick = "Draft kubernetes helm chart for prometheus alerting"
    res = assess_topic_shift(pick, history)
    assert res.shifted is False
    assert res.reason == "offered option"
    # Only the last reply's options count, and other new subjects still shift.
    later = [*history, SessionTurn.make("claude", "run tests again", "all router assertions pass", "verified")]
    assert assess_topic_shift(pick, later, window=1).shifted is True
    assert assess_topic_shift("write terraform module for postgres backups", history).shifted is True


def test_rats_own_prompts_are_never_a_topic_shift() -> None:
    from rat.context_controller import assess_topic_shift
    from rat.model_ladder import CONTINUE_PROMPT, escalation_prompt
    from rat.prompting import CHECK_FIX_HEAD

    history = [
        SessionTurn.make("claude", "format the Word report like the sample", "Changed the margins of report.docx.", "verified"),
        SessionTurn.make("claude", "add page numbers to the footer", "Page numbers added in the footer.", "verified"),
    ]
    check_fix = f"{CHECK_FIX_HEAD} Correct the cause inside the code; never change or skip this check.\n\n$ pytest   (exit 1)\n1 failed"
    climbed = escalation_prompt("write terraform module for postgres backups", "haiku", "model asked: several modules")
    for prompt in (CONTINUE_PROMPT, check_fix, climbed):
        res = assess_topic_shift(prompt, history)
        assert (res.shifted, res.reason) == (False, "RAT's own prompt")
    assert assess_topic_shift("write terraform module for postgres backups", history).shifted is True


def test_topic_shift_gate_short_followup_idle_grace(tmp_path: Path, monkeypatch) -> None:
    def _make_gemini_ctx(name: str, ctx_tok: int, age_s: float) -> CommandContext:
        ctx = _make_ctx(tmp_path / name, [])
        now = datetime.now(timezone.utc)
        for idx, (prompt, resp) in enumerate(
            [
                ("analyze yourself and push", "pushed 3 repos; kirkification-omdp conflict"),
                ("Resolve kirkification-omdp README.md conflict and push", "Remaining blocked: archetype and wip"),
            ],
            start=1,
        ):
            ts = (now - timedelta(seconds=age_s + (2 - idx) * 20)).isoformat()
            turn = SessionTurn.make(
                "agy-gemini",
                prompt,
                resp,
                "verified",
                model="gemini-helium-medium",
                context_tokens=ctx_tok,
            )
            ctx.engine.store.append_turn(ctx.cwd, replace(turn, timestamp=ts), chat_id="c1")
        return ctx

    async def _boom(title, items, **kw):
        raise AssertionError(f"should not interrupt short follow-up within grace window: {title}")

    monkeypatch.setattr(shell, "inline_select_async", _boom)

    # 10m idle (600s > 300s TTL, <= 900s grace) at 67k and 45k ctx: skip gate
    ctx_67k = _make_gemini_ctx("grace_67k", 67_337, 600)
    assert asyncio.run(shell._topic_shift_gate(ctx_67k, "we forgone those, we are refocusing")) is True

    ctx_45k = _make_gemini_ctx("grace_45k", 45_000, 600)
    assert asyncio.run(shell._topic_shift_gate(ctx_45k, "we forgone those, we are refocusing")) is True

    # Past 15m grace (20m idle): still prompts
    asked: list[str] = []

    async def _pick_stay(title, items, **kw):
        asked.append(title)
        return "stay", None

    monkeypatch.setattr(shell, "inline_select_async", _pick_stay)
    ctx_stale = _make_gemini_ctx("grace_stale", 67_337, 1200)
    assert asyncio.run(shell._topic_shift_gate(ctx_stale, "we forgone those, we are refocusing")) is True
    assert len(asked) == 1 and "old chat" in asked[0]

    # New topic at 10m idle: still prompts
    asked.clear()
    ctx_shift = _make_gemini_ctx("grace_shift", 67_337, 600)
    assert asyncio.run(shell._topic_shift_gate(ctx_shift, "write postgres migration schema for billing invoices")) is True
    assert len(asked) == 1 and "new topic" in asked[0]
