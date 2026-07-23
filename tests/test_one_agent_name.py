"""One name per agent: runs log the adapter's name (`claude_code`), but a chat is saved, compared and shown as `claude`.

The raw name used to be saved into the chat ("switch back to claude_code"), where /model and /agent did not know it."""
from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path
from types import SimpleNamespace

from rat import shell
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.models import get_model_effort, model_effort_key
from rat.outcomes import TurnOutcome
from rat.runtime import ExecutionManager
from rat.session import SessionConfig, SessionManager, session_key
from rat.store import SessionTurn, WorkspaceStore
from rat.ui import ShellEventView
from rat.verifier import VerificationReport


def _plain(s: str) -> str:
    return re.sub(r"\x1b\[[0-9;]*m", "", s)


def _proj(tmp_path: Path) -> Path:
    p = (tmp_path / "p").resolve()
    p.mkdir(parents=True, exist_ok=True)
    return p


def _old_state(tmp_path: Path) -> tuple[WorkspaceStore, Path]:
    """A state file as an older RAT left it: the default, one chat and one queued message on `claude_code`."""
    proj = _proj(tmp_path)
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    store.cfg.state_file.parent.mkdir(parents=True, exist_ok=True)
    store.cfg.state_file.write_text(json.dumps({
        "pinned_agent": "claude_code", "pinned_model": "sonnet", "effort": "high",
        "session_configs": {
            session_key(proj, "old"): {"agent": "claude_code", "model": "sonnet", "mode": "build", "effort": "high"},
            session_key(proj, "auto"): {"agent": None, "model": None, "mode": "build", "effort": "auto"},
            session_key(proj, "agy"): {"agent": "agy-gemini", "model": None, "mode": "build", "effort": "low"},
        },
        "queued_messages": [{"id": "q1", "project": str(proj), "chat_id": "old", "prompt": "go", "agent": "claude_code",
                             "model": "sonnet", "mode": "build", "effort": "high", "created_at": ""}],
        "model_efforts": {"claude:sonnet": "medium"},
    }))
    return store, proj


def test_an_old_state_file_loads_with_the_lane_name(tmp_path: Path) -> None:
    store, proj = _old_state(tmp_path)
    sm = SessionManager(store, store.load_state())
    assert sm.get_config(proj, "old") == SessionConfig("claude", "sonnet", "build", "high")
    assert sm.get_config(proj, "new chat").agent == "claude"  # from the default
    assert sm.get_config(proj, "auto").agent is None          # auto stays auto
    assert sm.get_config(proj, "agy").agent == "agy-gemini"
    assert sm.list_queue(proj, "old")[0].agent == "claude"


def test_the_next_save_repairs_the_file(tmp_path: Path) -> None:
    """The save merges with the file on disk; the old name there must not come back as another process's change."""
    store, _ = _old_state(tmp_path)
    state = store.load_state()
    store.save_state(state)
    text = store.cfg.state_file.read_text()
    assert "claude_code" not in text
    saved = json.loads(text)
    assert saved["pinned_agent"] == "claude" and saved["pinned_model"] == "sonnet"
    assert len(saved["session_configs"]) == 3 and len(saved["queued_messages"]) == 1
    assert state.pinned_agent == "claude"


def test_a_chat_is_never_saved_under_the_adapter_name(tmp_path: Path) -> None:
    store, proj = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state")), _proj(tmp_path)
    sm = SessionManager(store, store.load_state())
    sm.set_config(proj, "c", SessionConfig("claude_code", "haiku", "build", "low"))
    assert sm.get_config(proj, "c").agent == "claude"
    sm.enqueue(proj, "c", "go", SessionConfig("claude_code", "haiku", "build", "low"))
    assert "claude_code" not in store.cfg.state_file.read_text()


def test_saved_effort_is_found_under_either_name() -> None:
    state = SimpleNamespace(model_efforts={"claude:sonnet": "low"})
    assert model_effort_key("claude_code", "sonnet") == "claude:sonnet"
    assert get_model_effort(state, "claude_code", "sonnet", "high") == "low"


def _ctx(tmp_path: Path, pinned: tuple, last: tuple) -> SimpleNamespace:
    proj = _proj(tmp_path)
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(store, store.load_state())
    sm.set_config(proj, "c", SessionConfig(*pinned, "build", "medium"))
    store.append_turn(proj, SessionTurn.make(last[0], "q", "a", "verified", model=last[1]), chat_id="c")
    return SimpleNamespace(cwd=proj, chat_id="c", sessions=sm, engine=SimpleNamespace(store=store))


def test_the_same_agent_is_not_a_lane_change(tmp_path: Path, monkeypatch) -> None:
    async def _ask(title, items, **kw):
        raise AssertionError(f"asked: {title}")

    monkeypatch.setattr(shell, "inline_select_async", _ask)
    assert asyncio.run(shell._lane_drift_gate(_ctx(tmp_path, ("claude", "sonnet"), ("claude_code", "sonnet")))) is True


def test_switching_back_saves_the_lane_name(tmp_path: Path, monkeypatch, capsys) -> None:
    titles: list[str] = []

    async def _last(title, items, **kw):
        titles.append(title + str(items))
        return "last", None

    monkeypatch.setattr(shell, "inline_select_async", _last)
    ctx = _ctx(tmp_path, ("agy-gemini", None), ("claude_code", "sonnet"))
    assert asyncio.run(shell._lane_drift_gate(ctx)) is True
    cfg = ctx.sessions.get_config(ctx.cwd, "c")
    assert (cfg.agent, cfg.model) == ("claude", "sonnet")
    assert "claude · sonnet" in titles[0] and "claude_code" not in titles[0] + capsys.readouterr().out


def _view(tmp_path: Path):
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    return eng, sm, ShellEventView(eng, sm, ExecutionManager(eng, sm))


def test_opening_a_chat_shows_one_name_and_no_false_lane_note(tmp_path: Path) -> None:
    proj = _proj(tmp_path)
    eng, sm, view = _view(tmp_path)
    sm.set_config(proj, "c", SessionConfig("claude", "sonnet", "build", "medium"))
    eng.store.append_turn(proj, SessionTurn.make("claude_code", "go", "all done", "verified"), chat_id="c")
    out: list[str] = []
    view.enter_session(proj, "c", out.append)
    text = _plain("\n".join(out))
    assert "last (claude): all done" in text
    assert "last ran on" not in text and "claude_code" not in text
    sm.set_config(proj, "c", SessionConfig("agy-gemini", None, "build", "medium"))
    out.clear()
    view.enter_session(proj, "c", out.append)
    assert "last ran on claude, now pinned to agy-gemini (/agent claude to go back)" in _plain("\n".join(out))


def test_the_turn_footer_shows_the_lane_name(tmp_path: Path) -> None:
    from rat.ui.blocks import format_turn_footer

    res = AgentResult(agent_name="claude_code", agent_version="2", exit_code=0, stdout="", stderr="", diff="",
                      wall_seconds=3.0)
    out = TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", "Done.", model="sonnet")
    assert "claude · sonnet" in _plain(format_turn_footer(out, prev=("claude_code", "haiku", out.effort)))
    assert "was claude · haiku" in _plain(format_turn_footer(out, prev=("claude_code", "haiku", out.effort)))


def test_switch_line_and_route_history_show_the_lane_name() -> None:
    from rat import route_control

    line = _plain(route_control.format_switch_line("claude_code", "claude_code", "sonnet", "haiku → sonnet"))
    assert "switching claude → claude · sonnet" in line
    row = SimpleNamespace(timestamp="2026-12-25T01:02:03", role="primary", agent="claude_code", model="sonnet",
                          route_reason="")
    assert "claude_code" not in route_control.format_route_history([row], 5)


def test_the_reports_show_the_lane_name() -> None:
    from rat import cost_report, efficiency
    from rat.runlog import RunLogEntry

    row = RunLogEntry(task_id="t", agent="claude_code", version="", budget={}, tokens=10, seconds=1.0,
                      verdict="verified", raw_log_paths=[], timestamp="2026-12-25T00:00:00+00:00", cost_usd=1.0)
    assert "claude_code" not in efficiency.format_report(efficiency.summarize([row]))
    assert list(cost_report.summarize([row], 10_000)["by_day"].values()) == [{"claude (default)": 1.0}]
