"""^O ^P opens the project list (^P stays readline at the prompt); Browse folders works inside the shell's loop."""
from __future__ import annotations

import asyncio
import os
from pathlib import Path
from types import SimpleNamespace

import pytest

from agent_p_core.commands import pickers
from agent_p_core.commands.helpers import _browse_items, _browse_step
from agent_p_core.config import WakeupConfig
from agent_p_core.engine import WakeupEngine
from agent_p_core.picker import _pt_key
from agent_p_core.session import SessionManager


@pytest.fixture
def ctx(tmp_path: Path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sessions = SessionManager(eng.store)
    for name in ("a", "b", "c"):
        (tmp_path / name).mkdir()
    for name in ("a", "b"):
        eng.store.add_project(tmp_path / name, sessions.state)
    cwd = (tmp_path / "a").resolve()
    return SimpleNamespace(
        engine=eng, sessions=sessions, cwd=cwd, chat_id=eng.store.get_active_chat(cwd, sessions.state),
        runtime=SimpleNamespace(active_statuses=lambda: {}, is_running=lambda _k: False),
        view=SimpleNamespace(enter_session=lambda *_a: None),
    )


def _script(monkeypatch, answers: list[tuple[str | None, str]], seen: list) -> None:
    async def fake_select(title, items, expect_keys=(), **_kw):
        seen.append((title, [k for k, _ in items], expect_keys))
        return answers.pop(0)

    monkeypatch.setattr(pickers, "inline_select_async", fake_select)
    monkeypatch.setattr(pickers, "_fzf_pick", lambda *_a, **_k: pytest.fail("fzf/pt_prompt cannot run inside the loop"))


def test_ctrl_o_then_ctrl_p_opens_projects_and_switches(ctx, monkeypatch) -> None:
    seen: list = []
    target = str((ctx.cwd.parent / "b").resolve())
    _script(monkeypatch, [(None, "ctrl-p"), (target, "")], seen)
    asyncio.run(pickers.pick_and_switch_session_async(ctx))
    assert seen[0][0].startswith("chats") and "ctrl-p" in seen[0][2] and "ctrl-x" in seen[0][2]
    assert seen[1][0] == "project"
    assert ctx.cwd == Path(target) and Path.cwd().resolve() == Path(target)


def test_browse_folders_runs_in_the_loop_and_switches(ctx, monkeypatch) -> None:
    seen: list = []
    c = (ctx.cwd.parent / "c").resolve()
    _script(monkeypatch, [("__BROWSE__", ""), ("__UP__", ""), (str(c), ""), ("__SELECT__", "")], seen)
    asyncio.run(pickers.pick_project_async(ctx))
    assert [t.split(" ·")[0] for t, _, _ in seen] == ["project", "browse", "browse", "browse"]
    assert ctx.cwd == c and os.getcwd() == str(c)


def test_browse_cancel_leaves_the_project(ctx, monkeypatch) -> None:
    before = ctx.cwd
    _script(monkeypatch, [("__BROWSE__", ""), (None, "")], [])
    asyncio.run(pickers.pick_project_async(ctx))
    assert ctx.cwd == before


def test_browse_rows_and_steps(tmp_path: Path) -> None:
    (tmp_path / "repo" / ".git").mkdir(parents=True)
    (tmp_path / "plain").mkdir()
    (tmp_path / ".hidden").mkdir()
    keys = [k for k, _ in _browse_items(tmp_path)]
    assert keys == ["__SELECT__", "__UP__", str(tmp_path / "repo"), str(tmp_path / "plain")]
    assert _browse_step(tmp_path, None) == (None, True)
    assert _browse_step(tmp_path, "__SELECT__") == (tmp_path, True)
    assert _browse_step(tmp_path, "__UP__") == (tmp_path.parent, False)
    assert _browse_step(tmp_path, str(tmp_path / "plain")) == (tmp_path / "plain", False)


def test_expect_keys_map_to_prompt_toolkit_keys() -> None:
    assert _pt_key("ctrl-x") == "c-x" and _pt_key("ctrl-p") == "c-p" and _pt_key("y") == "y"
