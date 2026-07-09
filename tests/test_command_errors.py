"""A slash command that raises must print an error and leave the session running."""
from __future__ import annotations

import asyncio

from rat.commands import registry
from rat.commands.dispatch import dispatch_command, dispatch_command_async


def _boom(line, ctx):
    raise FileNotFoundError(2, "No such file or directory: 'git'")


async def _aboom(line, ctx):
    raise RuntimeError("picker broke")


def test_failing_command_does_not_end_the_session(monkeypatch, capsys):
    monkeypatch.setitem(registry._EXACT, "/__boom", _boom)
    res = dispatch_command("/__boom", ctx=None)
    assert res.handled is True and res.exit_code is None
    assert "/__boom failed" in capsys.readouterr().out


def test_failing_async_command_does_not_end_the_session(monkeypatch, capsys):
    monkeypatch.setitem(registry._ASYNC_EXACT, "/__aboom", _aboom)
    res = asyncio.run(dispatch_command_async("/__aboom", ctx=None))
    assert res.handled is True
    assert "picker broke" in capsys.readouterr().out


def test_keyboard_interrupt_still_propagates(monkeypatch):
    def _ki(line, ctx):
        raise KeyboardInterrupt

    monkeypatch.setitem(registry._EXACT, "/__ki", _ki)
    try:
        dispatch_command("/__ki", ctx=None)
    except KeyboardInterrupt:
        return
    raise AssertionError("KeyboardInterrupt was swallowed")
