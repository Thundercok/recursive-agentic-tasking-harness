"""Dropping a picture on the prompt and ^V: a short label while typing, an attached file when sent."""
from __future__ import annotations

import asyncio
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from prompt_toolkit.application import create_app_session
from prompt_toolkit.input import create_pipe_input
from prompt_toolkit.output import DummyOutput

from rat import images
from rat.session import SessionConfig
from rat.ui import prompter as prompter_mod

PIL = pytest.importorskip("PIL.Image")


def _enter(tmp_path: Path, monkeypatch, keys: str) -> tuple[str, str]:
    """(what the prompt shows, what Enter sends) after `keys`."""
    monkeypatch.setattr("rat.agy_usage.maybe_sync_async", lambda *a, **k: None)
    monkeypatch.setattr(prompter_mod, "_format_toolbar", lambda *a, **k: "")
    monkeypatch.setattr(prompter_mod.dock, "_short_chat_title", lambda *a, **k: "chat")
    monkeypatch.setattr(prompter_mod.dock, "running_line", lambda *a: "")
    sessions = SimpleNamespace(get_draft=lambda *a: "", set_draft=lambda *a: None, get_config=lambda *a: SessionConfig(),
                               get_last_worktree=lambda *a: None, state=SimpleNamespace(unread_sessions=[]))
    runtime = SimpleNamespace(running_jobs=lambda *a: [], is_running=lambda k: False)
    view = SimpleNamespace(pending_ask={}, drain_events=lambda *a: False)
    engine = SimpleNamespace(cfg=SimpleNamespace(state_dir=tmp_path / "state"), store=None)

    async def run():
        with create_pipe_input() as inp, create_app_session(input=inp, output=DummyOutput()):
            p = prompter_mod.TerminalPrompter(engine, sessions, runtime, view, None)
            task = asyncio.ensure_future(p.prompt_once(tmp_path, "c"))
            await asyncio.sleep(0.1)
            inp.send_text(keys)
            end = time.monotonic() + 5
            while not p.session.default_buffer.text and time.monotonic() < end:
                await asyncio.sleep(0.02)
            await asyncio.sleep(0.05)
            shown = p.session.default_buffer.text
            inp.send_text("\r")
            return shown, (await asyncio.wait_for(task, 5)).text

    return asyncio.run(run())


def test_a_dropped_screenshot(tmp_path: Path, monkeypatch) -> None:
    shot = tmp_path / "Ảnh màn hình.png"
    PIL.new("RGB", (12, 7), "red").save(shot)
    shown, sent = _enter(tmp_path, monkeypatch, "\x1b[200~" + str(shot).replace(" ", "\\ ") + " \x1b[201~")
    assert shown == "[image #1 · 12×7] "
    assert sent.startswith("@") and "/state/images/" in sent


def test_ctrl_v_takes_a_picture_else_text(tmp_path: Path, monkeypatch) -> None:
    PIL.new("RGB", (12, 7), "red").save(tmp_path / "a.png")
    kept = images.keep(tmp_path / "a.png", tmp_path / "state" / "images")
    monkeypatch.setattr(images, "from_clipboard", lambda d: kept)
    shown, sent = _enter(tmp_path, monkeypatch, "\x16")
    assert shown == "[image #1 · 12×7] " and str(kept) in sent

    monkeypatch.setattr(images, "from_clipboard", lambda d: None)
    monkeypatch.setattr(images, "clipboard_text", lambda: "hello\r\nthere")
    assert _enter(tmp_path, monkeypatch, "\x16")[0] == "hello\nthere"
