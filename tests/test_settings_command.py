from __future__ import annotations

from types import SimpleNamespace

import pytest

from rat import model_ladder
from rat.commands import cmd_settings
from rat.commands.types import CommandResult
from rat.session import SessionConfig


@pytest.mark.parametrize(("env", "want"), [(None, 3), ("0", 0), ("5", 5), ("", 0), ("nope", 3), ("-2", 0)])
def test_auto_continue_rounds_matches_engine_parse(monkeypatch, env, want):
    if env is None:
        monkeypatch.delenv("RAT_AUTO_CONTINUE", raising=False)
    else:
        monkeypatch.setenv("RAT_AUTO_CONTINUE", env)
    assert cmd_settings.auto_continue_rounds() == want


def test_settings_prints_each_row_with_its_command(monkeypatch, capsys):
    monkeypatch.setenv("RAT_AUTO_CONTINUE", "0")
    monkeypatch.setattr(model_ladder, "load_ladder", lambda *a, **k: model_ladder.LadderSettings())
    cfg = SessionConfig("claude", "sonnet", "plan", "high")
    ctx = SimpleNamespace(
        sessions=SimpleNamespace(get_config=lambda cwd, chat: cfg),
        engine=SimpleNamespace(store=object()),
        cwd="/tmp",
        chat_id="c",
    )
    out = cmd_settings._cmd_settings("/settings", ctx)
    assert isinstance(out, CommandResult)
    text = capsys.readouterr().out
    for needle in ("claude", "sonnet", "high", "plan", "/agent", "/model", "/effort", "/mode", "/ladder", "off"):
        assert needle in text, needle
