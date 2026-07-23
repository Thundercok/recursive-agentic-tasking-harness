"""An API key never reaches the agent through /plan-style commands, path-led prompts or piped input."""
from __future__ import annotations

import asyncio
import io
from pathlib import Path
from types import SimpleNamespace

from rat import shell
from rat.commands import CommandContext
from rat.config import WakeupConfig
from rat.session import SessionManager
from rat.store import WakeupState, WorkspaceStore
from rat.ui.prompter import PromptAction

KEY = "sk-ant-api03-" + "Abc123XyZ" * 4


def _ctx(tmp_path: Path, sent: list) -> CommandContext:
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    runtime = SimpleNamespace(
        submit=lambda cwd, cid, p, **kw: (sent.append(p), ("queued", None, []))[1],
        working_count=lambda: 0, is_running=lambda k: False, cancel_all=lambda: None,
        register_inbox_target=lambda proj, cid: sent.append(("inbox", proj, cid)), start_job_delivery=lambda: None,
    )
    view = SimpleNamespace(enter_session=lambda *a, **k: None, drain_events=lambda *a, **k: None,
                           pending_ask={}, pending_ladder={}, pending_allow=set())
    engine = SimpleNamespace(store=store, cfg=store.cfg, assess_chat_health=lambda *a, **k: None)
    return CommandContext(engine=engine, sessions=SessionManager(store, WakeupState()), runtime=runtime,
                          view=view, console=None, cwd=proj, chat_id="c-1")


def test_piped_prompt_is_guarded(tmp_path, monkeypatch):
    sent: list = []
    ctx = _ctx(tmp_path, sent)
    monkeypatch.setattr(shell.sys, "stdin", io.StringIO(f"call the api with {KEY} and list models\n"))
    shell._run_noninteractive(ctx)
    assert sent and not any(KEY in p for p in sent)


def test_command_and_path_led_prompts_are_guarded(tmp_path, monkeypatch):
    sent: list = []
    ctx = _ctx(tmp_path, sent)
    lines = [f"/plan call the api with {KEY} and list models", f"/usr/bin/python3 fails with key {KEY}, why?"]
    actions = [PromptAction(kind="submit", text=t) for t in lines] + [PromptAction(kind="eof")]

    class FakePrompter:
        def __init__(self, *a, **k):
            pass

        async def prompt_once(self, *a, **k):
            return actions.pop(0)

    async def fake_assist(c, prompt):
        sent.append(prompt)

    monkeypatch.setattr(shell, "TerminalPrompter", FakePrompter)
    monkeypatch.setattr(shell, "_assist_and_submit_async", fake_assist)
    monkeypatch.setattr(shell, "note_session", lambda c: None)
    monkeypatch.setattr(shell.sys, "stdin", io.StringIO("n\nn\n"))  # "drop" at each save-to-.env question
    asyncio.run(shell._run_interactive(ctx))
    prompts = [p for p in sent if isinstance(p, str)]
    assert len(prompts) == 2 and not any(KEY in p for p in prompts)
    assert "call the api" in prompts[0] and "fails with key" in prompts[1]


def test_idle_shell_owns_its_chat_inbox_before_any_turn(tmp_path, monkeypatch):
    """`/send` to a chat whose terminal has not run a turn yet still drains there: the shell registers it."""
    sent: list = []
    ctx = _ctx(tmp_path, sent)

    class FakePrompter:
        def __init__(self, *a, **k):
            pass

        async def prompt_once(self, *a, **k):
            return PromptAction(kind="eof")

    monkeypatch.setattr(shell, "TerminalPrompter", FakePrompter)
    monkeypatch.setattr(shell, "note_session", lambda c: None)
    asyncio.run(shell._run_interactive(ctx))
    assert ("inbox", ctx.cwd, "c-1") in sent
