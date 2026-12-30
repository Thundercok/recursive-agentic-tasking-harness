"""/effort draws what the chat's effort means: one bar per task size, and whether the ladder ignores the pick."""
from __future__ import annotations

import re
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.session import SessionConfig, SessionManager
from rat.store import WorkspaceStore

ANSI = re.compile(r"\x1b\[[0-9;]*m")


@pytest.fixture
def effort(tmp_path: Path, monkeypatch, capsys):
    """Runs one /effort line in a chat on (agent, model, effort); returns (printed rows, effort afterwards)."""
    monkeypatch.setenv("RAT_LADDER", "off")
    monkeypatch.delenv("RAT_CLAUDE_DEFAULT_EFFORT", raising=False)
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(store, store.load_state())
    ctx = CommandContext(engine=SimpleNamespace(store=store), sessions=sm, runtime=SimpleNamespace(),
                         view=SimpleNamespace(), console=None, cwd=tmp_path, chat_id="c-1")

    def run(line: str, agent: str | None = "claude", model: str | None = "haiku", level: str = "auto"):
        sm.set_config(tmp_path, "c-1", SessionConfig(agent, model, "auto", level))
        dispatch_command(line, ctx)
        out = ANSI.sub("", capsys.readouterr().out)
        return [" ".join(ln.split()) for ln in out.splitlines() if ln.strip()], sm.get_config(tmp_path, "c-1").effort

    return run


def test_auto_shows_a_bar_for_each_task_size(effort):
    rows, _ = effort("/effort auto", level="high")
    assert rows == ["Effort · auto · haiku", "light █░░░░ low", "routine / complex ██░░░ medium"]


@pytest.mark.parametrize("level, bar", [("low", "█░░░░"), ("high", "███░░"), ("xhigh", "████░"), ("max", "█████")])
def test_a_picked_level_is_one_bar_for_every_task(effort, level, bar):
    assert effort(f"/effort {level}")[0] == [f"Effort · {level} · haiku", f"every task {bar} {level}"]


def test_the_ladder_row_says_a_pick_is_ignored(effort, monkeypatch):
    monkeypatch.setenv("RAT_LADDER", "small")
    assert effort("/effort high")[0][-1] == "ladder ignores your pick, goes by the task"
    assert effort("/effort auto")[0][-1] == "ladder goes by the task too"


def test_effort_alone_shows_the_view_and_changes_nothing(effort):
    rows, after = effort("/effort", level="high")
    assert rows[:2] == ["Effort · high · haiku", "every task ███░░ high"]
    assert after == "high"


def test_auto_shows_what_the_env_switch_really_sends(effort, monkeypatch):
    monkeypatch.setenv("RAT_CLAUDE_DEFAULT_EFFORT", "high")
    assert effort("/effort auto")[0][1:] == ["every task ███░░ high"]
    monkeypatch.setenv("RAT_CLAUDE_DEFAULT_EFFORT", "cli")
    assert effort("/effort auto")[0][1:] == ["every task left to the claude CLI"]


def test_a_routed_chat_says_the_rows_are_for_claude(effort):
    rows, _ = effort("/effort auto", agent=None, model=None)
    assert rows[0] == "Effort · auto"
    assert rows[-1] == "on Claude; other lanes use their model's own level"


def test_a_lane_without_effort_levels_says_so(effort):
    assert effort("/effort high", agent="ollama", model=None)[0] == ["Effort · high", "ollama has no effort levels"]


def test_agy_shows_the_level_it_really_runs_not_the_one_it_lacks(effort, monkeypatch):
    """agy models stop at their own top level: `max` on its Sonnet runs the -high model."""
    monkeypatch.setattr("rat.models.get_agy_catalog", lambda: [
        (f"claude-sonnet-5-5-{t}", t) for t in ("low", "medium", "high")])
    for model in (None, "claude-sonnet-5-5-medium"):
        assert effort("/effort max", agent="agy-claude", model=model)[0][1:] == [
            "every task ███░░ high · this model's closest to max"]
        assert effort("/effort low", agent="agy-claude", model=model)[0][1:] == ["every task █░░░░ low"]


def test_an_agy_model_without_levels_says_so(effort, monkeypatch):
    monkeypatch.setattr("rat.models.get_agy_catalog", lambda: [("gpt-oss-120b", "GPT-OSS")])
    assert effort("/effort high", agent="agy-claude", model="gpt-oss-120b")[0][1:] == ["gpt-oss-120b has no effort levels"]
    assert effort("/effort high", agent="agy-orch", model=None)[0][1:] == ["agy-orch has no effort levels"]
