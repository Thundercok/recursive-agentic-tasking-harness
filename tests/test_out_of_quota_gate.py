"""A message is not sent to Claude while its usage limit is known to be empty: 8 of 11 runs in one night were refused that way."""
from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path

import pytest
from rich.console import Console

from rat import shell
from rat.commands.types import CommandContext
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.outcomes import RuntimeStatus
from rat.quota_store import claude_usage_from_event
from rat.runtime import ExecutionManager
from rat.session import SessionConfig, SessionManager
from rat.store import SessionTurn
from rat.ui import ShellEventView

REFUSED = "You've hit your monthly spend limit · your 5-hour limit resets 4:20am (Asia/Saigon)"


def _event(used: float, resets_in: float) -> dict:
    """What `claude -p` prints with every run, the refused ones too."""
    now = int(time.time())
    return {"type": "rate_limit_event", "rate_limit_info": {"unifiedWindows": {
        "five_hour": {"utilization": used, "resetsAt": now + int(resets_in)},
        "seven_day": {"utilization": 0.13, "resetsAt": now + 6 * 86400}}}}


def _lane(name: str, healthy: bool = True) -> RuntimeStatus:
    return RuntimeStatus(name, True, f"/bin/{name}", healthy, "ready")


class World:
    def __init__(self, tmp_path: Path, monkeypatch) -> None:
        self.asked: list[tuple[str, list[tuple[str, str]]]] = []
        self.sent: list[tuple[str, str | None, str | None]] = []  # (text, agent, model)
        self.answer: str | None = "switch"
        engine = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
        self.lanes = [_lane("agy-claude"), _lane("agy-gemini"), _lane("claude", healthy=False), _lane("ollama")]
        monkeypatch.setattr(engine, "probe_runtimes", lambda: tuple(self.lanes))
        sessions = SessionManager(engine.store)
        runtime = ExecutionManager(engine, sessions)
        self.ctx = CommandContext(engine, sessions, runtime, ShellEventView(engine, sessions, runtime), Console(), tmp_path, "c1")
        self.pin("claude", "sonnet")

        async def ask(title, items, **kw):
            self.asked.append((title, items))
            return self.answer, None

        def submit(ctx, text, **kw):
            cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
            self.sent.append((text, cfg.agent, cfg.model))

        monkeypatch.setattr(shell, "inline_select_async", ask)
        monkeypatch.setattr(shell, "_submit_prompt", submit)

    def pin(self, agent: str | None, model: str | None = None) -> None:
        self.ctx.sessions.set_config(self.ctx.cwd, self.ctx.chat_id, SessionConfig(agent, model))

    def claude_says(self, used: float, resets_in: float = 3600) -> None:
        self.ctx.engine.store.save_claude_usage(claude_usage_from_event(_event(used, resets_in)))

    def refuse(self) -> None:
        turn = SessionTurn.make("claude_code", "go", REFUSED, "rejected", model="sonnet")
        self.ctx.engine.store.append_turn(self.ctx.cwd, turn, chat_id=self.ctx.chat_id)

    def type(self, text: str) -> None:
        asyncio.run(shell._assist_and_submit_async(self.ctx, text))


@pytest.fixture
def world(tmp_path: Path, monkeypatch) -> World:
    return World(tmp_path, monkeypatch)


def test_after_a_refusal_the_next_message_goes_to_a_lane_with_quota(world: World) -> None:
    world.claude_says(1.02)
    world.refuse()
    world.type("fix the parser")
    assert len(world.asked) == 1
    assert world.sent == [("fix the parser", "agy-claude", None)]  # "sonnet" is Claude Code's name for a model


def test_the_question_says_when_claude_is_back(world: World) -> None:
    world.claude_says(1.02)
    world.type("fix the parser")
    resets_at = json.loads(world.ctx.engine.cfg.claude_limits_file.read_text())["five_hour_resets_at"]
    assert time.strftime("%H:%M", time.localtime(resets_at)) in world.asked[0][0]


def test_a_lane_that_is_short_too_is_not_offered(world: World) -> None:
    world.lanes[0] = _lane("agy-claude", healthy=False)
    world.claude_says(1.02)
    world.type("fix the parser")
    assert world.sent == [("fix the parser", "agy-gemini", None)]


def test_with_no_other_lane_it_can_only_wait_or_be_sent_anyway(world: World) -> None:
    world.lanes = [_lane("claude", healthy=False), _lane("ollama")]
    world.claude_says(1.02)
    world.answer = None
    world.type("fix the parser")
    assert [key for key, _ in world.asked[0][1]] == ["cancel", "anyway"]


def test_closing_the_question_keeps_the_text(world: World) -> None:
    world.claude_says(1.02)
    world.answer = None
    world.type("fix the parser")
    assert world.sent == []
    assert world.ctx.sessions.get_draft(world.ctx.cwd, world.ctx.chat_id) == "fix the parser"


def test_send_anyway_is_asked_once_until_claude_refuses_again(world: World) -> None:
    world.claude_says(1.02)
    world.answer = "anyway"
    world.type("one")
    world.type("two")
    assert (len(world.asked), [s[:2] for s in world.sent]) == (1, [("one", "claude"), ("two", "claude")])
    world.refuse()
    world.type("three")
    assert len(world.asked) == 2


def test_an_order_is_asked_about_too(world: World) -> None:
    world.claude_says(1.02)
    world.type("go on until done, max 300k")
    assert world.sent == [("go on until done, max 300k", "agy-claude", None)]


@pytest.mark.parametrize("used, resets_in", [(0.9, 3600), (1.02, -60)])  # some left; reset time passed
def test_nothing_is_asked_when_claude_can_answer(world: World, used: float, resets_in: float) -> None:
    world.claude_says(used, resets_in)
    world.type("fix the parser")
    assert (world.asked, world.sent) == ([], [("fix the parser", "claude", "sonnet")])


@pytest.mark.parametrize("agent", [None, "agy-gemini"])
def test_nothing_is_asked_for_another_lane(world: World, agent: str | None) -> None:
    world.claude_says(1.02)
    world.pin(agent)
    world.type("fix the parser")
    assert (world.asked, world.sent) == ([], [("fix the parser", agent, None)])
