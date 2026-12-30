"""A chat where nobody picked an effort is on "auto": the turn picks it from the lane and the task's tier."""
from __future__ import annotations

import re
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import turn_adapter
from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.session import SessionConfig, SessionManager
from rat.store import WorkspaceStore
from rat.ui import dock
from rat.ui.prompter import prompt_label

ANSI = re.compile(r"\x1b\[[0-9;]*m")


@pytest.fixture
def chat(tmp_path: Path):
    """(session manager, command context) for one new chat in an empty state dir."""
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    sm = SessionManager(store, store.load_state())
    ctx = CommandContext(engine=SimpleNamespace(store=store), sessions=sm, runtime=SimpleNamespace(),
                         view=SimpleNamespace(), console=None, cwd=proj, chat_id="c-1")
    return sm, ctx


def _resolve(tmp_path, agent, model, tier):
    return turn_adapter.resolve_model_effort(WakeupConfig(state_dir=tmp_path / "s"), agent, model, "auto",
                                             lambda: "gemini-4-hydrogen-low", task_tier=tier)[1]


@pytest.mark.parametrize("tier, effort", [("light", "low"), ("routine", "medium"), ("complex", "medium"), ("", "medium")])
def test_auto_effort_follows_the_tier_on_claude(tmp_path, monkeypatch, tier, effort):
    monkeypatch.delenv("RAT_CLAUDE_DEFAULT_EFFORT", raising=False)
    assert _resolve(tmp_path, "claude", "haiku", tier) == effort


@pytest.mark.parametrize("agent, model, effort", [
    ("ollama", None, "medium"), ("agy-gemini", None, "medium"), ("agy-gemini", "gemini-4-neon-high", "high"),
    ("agy-cheap", None, "low"),
])
def test_auto_effort_on_other_lanes_is_the_models_own_tier_or_medium(tmp_path, agent, model, effort):
    assert _resolve(tmp_path, agent, model, "routine") == effort


def test_a_new_chat_is_on_auto(chat):
    sm, ctx = chat
    assert sm.get_config(ctx.cwd, "c-1").effort == "auto"


def test_a_picked_effort_carries_over_to_new_chats(chat):
    sm, ctx = chat
    dispatch_command("/effort high", ctx)
    assert sm.get_config(ctx.cwd, "c-1").effort == "high"
    assert sm.get_config(ctx.cwd, "c-new").effort == "high"


def test_changing_only_the_mode_does_not_make_that_chats_effort_the_default(chat):
    sm, ctx = chat
    sm.set_config(ctx.cwd, "c-old", SessionConfig("claude", "haiku", "auto", "medium"), as_default=False)
    sm.set_config(ctx.cwd, "c-old", replace(sm.get_config(ctx.cwd, "c-old"), mode="plan"))
    new = sm.get_config(ctx.cwd, "c-new")
    assert (new.mode, new.effort) == ("plan", "auto")


def test_picking_a_model_keeps_auto_unless_that_model_has_a_saved_effort(chat):
    sm, ctx = chat
    sm.state.model_efforts = {"None:opus": "high", "auto:opus": "high"}
    dispatch_command("/model haiku", ctx)
    assert sm.get_config(ctx.cwd, "c-1").effort == "auto"
    dispatch_command("/model opus", ctx)
    assert sm.get_config(ctx.cwd, "c-1").effort == "high"


def test_effort_auto_undoes_a_pick_for_the_chat_new_chats_and_the_model(chat):
    sm, ctx = chat
    dispatch_command("/model opus", ctx)
    dispatch_command("/effort high", ctx)
    dispatch_command("/effort auto", ctx)
    assert sm.get_config(ctx.cwd, "c-1").effort == "auto"
    reloaded = SessionManager(ctx.engine.store, ctx.engine.store.load_state())
    assert reloaded.get_config(ctx.cwd, "c-new").effort == "auto"
    assert "auto:opus" not in (reloaded.state.model_efforts or {})


def test_effort_auto_resets_new_chats_even_from_a_chat_already_on_auto(chat):
    sm, ctx = chat
    dispatch_command("/effort high", ctx)
    sm.set_config(ctx.cwd, "c-2", SessionConfig(effort="auto"), as_default=False)
    ctx.chat_id = "c-2"
    dispatch_command("/effort auto", ctx)
    assert sm.get_config(ctx.cwd, "c-new").effort == "auto"


def test_the_prompt_stays_quiet_on_auto_and_medium_effort():
    for effort in ("auto", "medium"):
        assert ANSI.sub("", prompt_label("login fix", "auto", effort, key="k")) == "login fix ❯ "


def test_the_route_row_says_auto_effort_so_it_is_not_read_as_the_mode():
    row = ANSI.sub("", dock._dock_route_row("claude", "haiku", "auto", "auto", "", pinned=True))
    assert row == "claude · haiku · auto · auto effort"


def test_the_run_log_records_the_effort_the_turn_ran_at(tmp_path, monkeypatch):
    from rat import engine as engine_mod
    from rat.adapters.base import AgentResult
    from rat.runlog import read_entries

    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.delenv("RAT_CLAUDE_DEFAULT_EFFORT", raising=False)
    monkeypatch.setattr(engine_mod.turn_adapter, "call_adapter", lambda *_a, **_k: (AgentResult(
        stdout="ok", stderr="", exit_code=0, diff="", agent_name="claude_code"), 0))
    cfg = WakeupConfig(state_dir=tmp_path / "state")
    eng = engine_mod.WakeupEngine(cfg)
    out = eng.execute_once("claude", "hi", workdir=tmp_path, model="haiku", effort="auto",
                           call_meta={"task_tier": "light"})
    assert out.effort == "low"
    assert [e.effort for e in read_entries(cfg.runlog_file)] == ["low"]
