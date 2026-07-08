"""The prompt keeps the shell's editing keys; Agent-P's actions live in slash commands."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from agent_p_core.commands.cmd_changes import _cmd_steps
from agent_p_core.commands.table import EVERYDAY_HELP, SLASH_COMMANDS
from agent_p_core.ui import dock

READLINE_KEYS = ("c-a", "c-e", "c-p", "c-n", "c-f", "c-g", "c-x")


def _prompter(tmp_path: Path):
    from prompt_toolkit.application import create_app_session
    from prompt_toolkit.input import create_pipe_input
    from prompt_toolkit.output import DummyOutput

    from agent_p_core.ui.prompter import TerminalPrompter

    engine = SimpleNamespace(cfg=SimpleNamespace(state_dir=tmp_path / "state"))
    with create_pipe_input() as inp, create_app_session(input=inp, output=DummyOutput()):
        return TerminalPrompter(engine, SimpleNamespace(), SimpleNamespace(), SimpleNamespace(pending_ask={}), None)


def test_readline_keys_are_not_rebound(tmp_path) -> None:
    from prompt_toolkit.keys import Keys

    prompter = _prompter(tmp_path)
    bound = {b.keys[0] for b in prompter.session.key_bindings.bindings if len(b.keys) == 1}
    for key in READLINE_KEYS:
        assert Keys(key) not in bound, key
    assert {Keys.ControlC, Keys.ControlO, Keys.ControlL, Keys.BackTab} <= bound  # the keys Agent-P keeps


def test_ctrl_x_ctrl_e_opens_the_editor_without_sending(tmp_path) -> None:
    from prompt_toolkit.keys import Keys

    prompter = _prompter(tmp_path)
    found = prompter.session.key_bindings.get_bindings_for_keys((Keys.ControlX, Keys.ControlE))
    assert len(found) == 1
    calls: list[dict] = []
    buf = SimpleNamespace(open_in_editor=lambda **kw: calls.append(kw))
    found[0].handler(SimpleNamespace(current_buffer=buf))
    assert calls == [{}]  # validate_and_handle stays False: the edited text waits at the prompt


def test_moved_actions_have_slash_commands() -> None:
    names = {cmd for cmd, _ in SLASH_COMMANDS}
    assert {"/agent", "/steps", "/p", "/new", "/pin", "/archive", "/ref"} <= names
    help_keys = {key for _, rows in EVERYDAY_HELP for key, _ in rows}
    assert not help_keys & {"^A", "^E", "^G", "^N", "^P", "^F", "^X"}
    assert "^X^E" in help_keys


def _steps_ctx(tmp_path: Path, running: bool):
    return SimpleNamespace(
        cwd=tmp_path, chat_id="default",
        runtime=SimpleNamespace(is_running=lambda _k: running),
        view=SimpleNamespace(last_steps={}),
    )


def test_steps_toggles_the_dock_tree_mid_turn(tmp_path, monkeypatch, capsys) -> None:
    monkeypatch.setenv("WAKEUP_LIVE_STEPS", "0")
    monkeypatch.setattr(dock, "_STEPS_EXPANDED", True)
    _cmd_steps("/steps", _steps_ctx(tmp_path, running=True))
    assert dock._STEPS_EXPANDED is False and "hidden" in capsys.readouterr().out
    _cmd_steps("/steps", _steps_ctx(tmp_path, running=True))
    assert dock._STEPS_EXPANDED is True and "shown" in capsys.readouterr().out


@pytest.mark.parametrize("live, running", [("1", True), ("0", False)])
def test_steps_lists_the_last_turn_otherwise(tmp_path, monkeypatch, capsys, live, running) -> None:
    monkeypatch.setenv("WAKEUP_LIVE_STEPS", live)
    monkeypatch.setattr(dock, "_STEPS_EXPANDED", True)
    _cmd_steps("/steps", _steps_ctx(tmp_path, running=running))
    assert dock._STEPS_EXPANDED is True
    assert "no recorded steps" in capsys.readouterr().out
