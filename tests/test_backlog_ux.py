"""Tests for auto-continue status line, streamed reply lane label, and lane-drift confirmation."""
from __future__ import annotations

import asyncio
import queue
from pathlib import Path
from types import SimpleNamespace

from rat import shell
from rat.config import WakeupConfig
from rat.runtime import AutoContinueEvent, ParagraphEvent, RouteEvent, ToolEvent, TurnStartedEvent
from rat.session import SessionConfig, SessionManager, session_key
from rat.store import SessionTurn, WorkspaceStore
from rat.ui.events import ShellEventView


def _make_view():
    q: queue.Queue = queue.Queue()
    runtime = SimpleNamespace(event_queue=q, is_running=lambda sk: False, chats_with_running_jobs=lambda: set())
    view = ShellEventView(engine=SimpleNamespace(), sessions=SimpleNamespace(), runtime=runtime)
    view.live_steps = True
    return view, q


def test_streamed_reply_shows_answered_by_once_above_first_answer_block():
    view, q = _make_view()
    skey = "proj:c1"
    q.put(TurnStartedEvent(skey, Path("/tmp"), "c1", "t", "hi", "claude", "build"))
    q.put(RouteEvent(skey, "claude", "sonnet"))
    # Short narration followed by a tool should not trigger the reply header prematurely.
    q.put(ParagraphEvent(skey, "Let me check that file."))
    q.put(ToolEvent(skey, 1, "read", "foo.py", 10, True, 0.1))
    q.put(ParagraphEvent(skey, "Here is the full explanation of what happened in the repository."))
    q.put(ParagraphEvent(skey, "And here is a second paragraph of the same answer."))

    chunks: list[str] = []
    view.drain_events(skey, chunks.append)
    joined = "\n".join(chunks)
    assert joined.count("answered by claude · sonnet") == 1
    assert joined.index("answered by claude · sonnet") < joined.index("Here is the full explanation")


def test_streamed_reply_relabels_after_route_change():
    view, q = _make_view()
    skey = "proj:c1"
    q.put(TurnStartedEvent(skey, Path("/tmp"), "c1", "t", "hi", "ollama", "build"))
    q.put(RouteEvent(skey, "ollama", "qwen"))
    q.put(ParagraphEvent(skey, "First answer from local model with enough detail to emit.\nSecond line of local answer."))
    q.put(RouteEvent(skey, "claude", "opus"))
    q.put(ParagraphEvent(skey, "Escalated answer from cloud model with enough detail to emit.\nSecond line of cloud answer."))

    chunks: list[str] = []
    view.drain_events(skey, chunks.append)
    joined = "\n".join(chunks)
    assert "answered by ollama · qwen" in joined
    assert "answered by claude · opus" in joined


def test_auto_continue_event_renders_status_line():
    view, q = _make_view()
    skey = "proj:c1"
    q.put(TurnStartedEvent(skey, Path("/tmp"), "c1", "t", "hi", "claude", "build"))
    q.put(AutoContinueEvent(skey, 1, 3))

    chunks: list[str] = []
    view.drain_events(skey, chunks.append)
    joined = "\n".join(chunks)
    assert "hit turn cap" in joined
    assert "auto-continuing (1/3)" in joined


def _ctx_with_last_turn(tmp_path: Path, pinned: str | None, last_agent: str | None, last_model: str = ""):
    proj = (tmp_path / "p").resolve()
    proj.mkdir(parents=True)
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(store, store.load_state())
    sm.set_config(proj, "c1", SessionConfig(pinned, None, "build", "medium"))
    if last_agent is not None:
        store.append_turn(proj, SessionTurn.make(last_agent, "q", "a", "verified", model=last_model), chat_id="c1")
    return SimpleNamespace(
        cwd=proj,
        chat_id="c1",
        sessions=sm,
        engine=SimpleNamespace(store=store),
    )


def test_lane_drift_gate_skips_when_matching_or_auto_or_new(tmp_path: Path, monkeypatch):
    asked: list[str] = []

    async def _boom(title, items, **kw):
        asked.append(title)
        return "cancel", None

    monkeypatch.setattr(shell, "inline_select_async", _boom)

    # Auto mode (pinned=None)
    ctx1 = _ctx_with_last_turn(tmp_path / "a", None, "claude", "sonnet")
    assert asyncio.run(shell._lane_drift_gate(ctx1)) is True
    # Matching pinned lane
    ctx2 = _ctx_with_last_turn(tmp_path / "b", "claude", "claude", "sonnet")
    assert asyncio.run(shell._lane_drift_gate(ctx2)) is True
    # New chat (no turns)
    ctx3 = _ctx_with_last_turn(tmp_path / "c", "claude", None)
    assert asyncio.run(shell._lane_drift_gate(ctx3)) is True
    # Synthetic handoff turn
    ctx4 = _ctx_with_last_turn(tmp_path / "d", "claude", "handoff")
    assert asyncio.run(shell._lane_drift_gate(ctx4)) is True
    assert asked == []


def test_lane_drift_gate_prompts_and_handles_choices(tmp_path: Path, monkeypatch):
    # Switch back to last lane
    ctx = _ctx_with_last_turn(tmp_path / "s1", "agy-gemini", "claude", "sonnet")

    async def _pick_last(title, items, **kw):
        assert "claude · sonnet" in title and "agy-gemini" in title
        return "last", None

    monkeypatch.setattr(shell, "inline_select_async", _pick_last)
    assert asyncio.run(shell._lane_drift_gate(ctx)) is True
    cfg = ctx.sessions.get_config(ctx.cwd, "c1")
    assert (cfg.agent, cfg.model) == ("claude", "sonnet")

    # Keep pinned lane
    ctx2 = _ctx_with_last_turn(tmp_path / "s2", "agy-gemini", "claude", "sonnet")

    async def _pick_pinned(title, items, **kw):
        return "pinned", None

    monkeypatch.setattr(shell, "inline_select_async", _pick_pinned)
    assert asyncio.run(shell._lane_drift_gate(ctx2)) is True
    assert ctx2.sessions.get_config(ctx2.cwd, "c1").agent == "agy-gemini"

    # Cancel
    ctx3 = _ctx_with_last_turn(tmp_path / "s3", "agy-gemini", "claude", "sonnet")

    async def _pick_cancel(title, items, **kw):
        return "cancel", None

    monkeypatch.setattr(shell, "inline_select_async", _pick_cancel)
    assert asyncio.run(shell._lane_drift_gate(ctx3)) is False
