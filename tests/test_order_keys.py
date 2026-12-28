"""What the user sees of a go-on order: the `0` key, its hint, the running line, the end card, and no questions first."""
from __future__ import annotations

import asyncio
import re
import time
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest
from prompt_toolkit.application import create_app_session
from prompt_toolkit.input import create_pipe_input
from prompt_toolkit.output import DummyOutput

from rat import shell
from rat.ask import Ask, format_ask_box
from rat.flow import FlowResult, Step
from rat.session import SessionConfig, session_key
from rat.ui import dock, prompter as prompter_mod
from rat.ui.blocks import format_turn_footer
from rat.ui.prompter import TerminalPrompter, fit_placeholder
from rat.ui.theme import _vis_len
from rat.verifier import CheckResult
from tests.test_turn_card import _diff, _outcome

_ANSI = re.compile(r"\x1b\[[0-9;]*m")
SAFE = Ask("Build it as planned?", ["Yes, build it", "Change the plan first"], 0)
PUSH = Ask("Push the 3 commits?", ["Yes, push them", "Not yet"], 0)
TOPIC = Ask("Topic shifted mid-chat — keep this context clean?", ["stay here", "/new"], 0, from_agent=False)
ORDER = "go on until done, max 300k"


# ── the key ─────────────────────────────────────────────────────────────────

def _type(tmp_path: Path, monkeypatch, ask: Ask | None, keys: str) -> tuple[str, int, bool, str]:
    """(text, cursor, sent already?, what Enter then sends) after typing `keys` at an empty prompt."""
    monkeypatch.setattr("rat.agy_usage.maybe_sync_async", lambda *a, **k: None)
    monkeypatch.setattr(prompter_mod, "_format_toolbar", lambda *a, **k: "")
    monkeypatch.setattr(prompter_mod.dock, "_short_chat_title", lambda *a, **k: "chat")
    monkeypatch.setattr(prompter_mod.dock, "running_line", lambda *a: "")
    sessions = SimpleNamespace(get_draft=lambda *a: "", set_draft=lambda *a: None, get_config=lambda *a: SessionConfig(),
                               get_last_worktree=lambda *a: None, state=SimpleNamespace(unread_sessions=[]))
    runtime = SimpleNamespace(running_jobs=lambda *a: [], is_running=lambda k: False)
    view = SimpleNamespace(pending_ask={} if ask is None else {session_key(tmp_path.resolve(), "c"): ask},
                           drain_events=lambda *a: False)
    engine = SimpleNamespace(cfg=SimpleNamespace(state_dir=tmp_path / "state"), store=None)

    async def run():
        with create_pipe_input() as inp, create_app_session(input=inp, output=DummyOutput()):
            p = TerminalPrompter(engine, sessions, runtime, view, None)
            task = asyncio.ensure_future(p.prompt_once(tmp_path, "c"))
            await asyncio.sleep(0.1)
            inp.send_text(keys)
            end = time.monotonic() + 5
            while not p.session.default_buffer.text and not task.done() and time.monotonic() < end:
                await asyncio.sleep(0.02)
            await asyncio.sleep(0.05)
            buf = p.session.default_buffer
            got = buf.text, buf.cursor_position, task.done()
            if not task.done():
                inp.send_text("\r")
            return (*got, (await asyncio.wait_for(task, 5)).text)

    return asyncio.run(run())


def test_zero_fills_the_order_and_sends_nothing(tmp_path, monkeypatch):
    assert _type(tmp_path, monkeypatch, SAFE, "0") == (ORDER, len(ORDER), False, ORDER)


def test_the_order_can_be_changed_before_it_is_sent(tmp_path, monkeypatch):
    assert _type(tmp_path, monkeypatch, SAFE, "0\x7f\x7f\x7f\x7f90k")[3] == "go on until done, max 90k"


@pytest.mark.parametrize("ask, keys", [(SAFE, "x0"), (None, "0"), (PUSH, "0"), (TOPIC, "0")])
def test_zero_is_a_plain_digit_otherwise(tmp_path, monkeypatch, ask, keys):
    assert _type(tmp_path, monkeypatch, ask, keys)[0] == keys


# ── the hint ────────────────────────────────────────────────────────────────

def _box(ask: Ask, **kw) -> str:
    return _ANSI.sub("", format_ask_box(ask, 80, **kw))


def test_the_hint_shows_zero_only_when_it_works():
    from rat.order import offers_order

    assert [offers_order(a) for a in (SAFE, PUSH, TOPIC)] == [True, False, False]
    assert "press 1–2 to answer · 0 goes on by itself · or type a reply" in _box(SAFE, order=True)
    assert "0 goes on" not in _box(SAFE)
    assert max(len(ln) for ln in _box(SAFE, order=True).splitlines()) <= 80
    for ask in (SAFE, PUSH):
        text = prompter_mod.ask_placeholder(ask)
        assert ("0 goes on" in text) is (ask is SAFE) and "press 1–2" in text
        assert _vis_len(fit_placeholder(text, "chat ❯ ", 80)) <= 79


def test_the_box_after_a_turn_has_the_hint():
    from rat.ui.events import ShellEventView

    shown = []
    view = ShellEventView.__new__(ShellEventView)
    view.runtime = SimpleNamespace(queued_count=lambda *a: 0)
    view.pending_ask = {}
    view._footer = lambda *a: ""
    out = replace(_outcome(), response_text="Planned.\n<ask>\nBuild it as planned?\n1. Yes, build it *\n2. No\n</ask>")
    ev = SimpleNamespace(cancelled=False, error=None, outcome=out, session_key="s", had_streamed_output=True,
                         project_dir=Path("."))
    view._emit_finished(ev, shown.append)
    assert any("0 goes on by itself" in _ANSI.sub("", s) for s in shown)


# ── the running line ────────────────────────────────────────────────────────

def test_the_running_line_shows_the_order():
    from rat.runtime import ActiveRunSnapshot

    fields = ActiveRunSnapshot.__dataclass_fields__
    base = {"agent": "claude", "started_at": time.monotonic() - 190, "tokens": 42_000, "step": 7,
            "node": "order 1/3 · 84k of 300k · check"}
    snap = _snapshot(ActiveRunSnapshot, fields, base)
    line = _ANSI.sub("", dock.running_line(SimpleNamespace(get_snapshot=lambda k: snap), "s", 80))
    assert "order 1/3 · 84k of 300k · check" in line and "42k" not in line and len(line) <= 79
    assert "^C stop" in line


def _snapshot(cls, fields, given):
    import dataclasses

    empty = {"str": "", "int": 0, "float": 0.0, "bool": False}
    kw = {}
    for name, f in fields.items():
        if name in given:
            kw[name] = given[name]
        elif f.default is dataclasses.MISSING and f.default_factory is dataclasses.MISSING:
            kw[name] = empty.get(str(f.type).split(" ")[0], None)
    return cls(**kw)


# ── the end card ────────────────────────────────────────────────────────────

def _card(end: str, proof: str = "", reason: str = "", *, changed: bool = True, width: int = 80, **kw) -> list[str]:
    path = (Step("do"), Step("check"), Step("ask", "go"), Step("go_on"), Step("check"), Step("ask"))
    out = replace(_outcome(_diff(("a.py", 3, 1)) if changed else ""), changed=changed,
                  flow=FlowResult(end, reason, path, changed, True, proof), **kw)
    return _ANSI.sub("", format_turn_footer(out, width=width)).splitlines()


@pytest.mark.parametrize("end, proof, reason, want", [
    ("done", "proven", "nothing is left to do", "done: proven"),
    ("done", "passed", "nothing is left to do", "done: check passed"),
    ("done", "not checked", "the goal is reached", "done: not checked"),
    ("needs you", "passed", "this question is yours", "needs you: this question is yours"),
    ("stopped", "", "branch old is gone", "stopped: branch old is gone"),
])
def test_the_end_card_of_an_order(end, proof, reason, want):
    check = None if proof == "not checked" else CheckResult("pytest", 0, 2.0, "ok")
    card = _card(end, proof, reason, check=check, check_note="none" if check is None else "")
    assert card[0].endswith(want) and len(card[0]) <= 80  # a path that does not fit is in /graph
    assert "a.py" in card[1]


def test_a_wide_card_shows_the_way_through_the_graph():
    assert "do ✓ → check ✓ → go_on ✓ → check ✓  done: proven" in _card("done", "proven", width=120)[0]


def test_an_order_that_changed_nothing_still_says_how_it_ended():
    [line] = _card("done", "answered", "nothing is left to do", changed=False)
    assert line.endswith("done: no file changed")
    [line] = _card("needs you", "answered", "this question is yours", changed=False)
    assert line.endswith("needs you: this question is yours")


def test_a_long_reason_stays_on_one_line():
    why = "the turn ran in its own copy of the project, a next step would start without these edits"
    line = _card("needs you", "passed", why, width=80)[0]
    assert len(line) <= 80 and "needs you: the turn ran in its own copy" in line


# ── sending it ──────────────────────────────────────────────────────────────

def _submit(tmp_path, monkeypatch, *, running: bool, blocked: bool = False) -> tuple[list, list]:
    from rat import budget_guard

    asked, sent = [], []

    async def select(title, *a, **k):
        asked.append(title)
        return None, ""

    async def gate(*a):
        asked.append("gate")
        return False

    monkeypatch.setattr(shell, "inline_select_async", select)
    monkeypatch.setattr(shell, "_topic_shift_gate", gate)
    monkeypatch.setattr(shell, "_lane_drift_gate", gate)
    monkeypatch.setattr(shell, "detect_local_action", lambda t: asked.append("assist"))
    monkeypatch.setattr(shell, "_submit_prompt", lambda ctx, text, **kw: sent.append(text))
    monkeypatch.setattr(shell, "_submit_steer", lambda *a, **k: asked.append("steer"))
    monkeypatch.setattr(budget_guard, "evaluate_chat_budget", lambda *a, **k: SimpleNamespace(
        blocked=blocked, prompt_needed=False, cap_tokens=10, spent_tokens=20))
    monkeypatch.delenv("WAKEUP_NO_ASSIST", raising=False)
    health = SimpleNamespace(level="rot", last_tokens=10**9, token_cap=1, score=1, syndrome="x")
    ctx = SimpleNamespace(
        cwd=tmp_path, chat_id="c", dismissed_rot_chats=set(),
        runtime=SimpleNamespace(is_running=lambda k: running, has_live_steer=lambda k: True),
        sessions=SimpleNamespace(state=SimpleNamespace(assist_mode=True), get_config=lambda *a: SessionConfig()),
        engine=SimpleNamespace(store=SimpleNamespace(load_turns=lambda *a, **k: []), assess_chat_health=lambda *a, **k: health))
    asyncio.run(shell._assist_and_submit_async(ctx, ORDER))
    return asked, sent


def test_an_order_skips_the_new_chat_questions(tmp_path, monkeypatch):
    assert _submit(tmp_path, monkeypatch, running=False) == ([], [ORDER])


def test_an_order_is_queued_never_steered(tmp_path, monkeypatch):
    assert _submit(tmp_path, monkeypatch, running=True) == ([], [ORDER])


def test_the_budget_still_stops_an_order(tmp_path, monkeypatch):
    assert _submit(tmp_path, monkeypatch, running=False, blocked=True) == ([], [])


# ── /turbo is gone: it answered in the user's name ──────────────────────────

def test_a_saved_turbo_state_still_loads(tmp_path):
    import json

    from rat.config import WakeupConfig
    from rat.store import WorkspaceStore

    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    store.cfg.state_file.parent.mkdir(parents=True)
    store.cfg.state_file.write_text(json.dumps({"turbo": True, "lean_mode": False}))
    state = store.load_state()
    assert state.lean_mode is False and not hasattr(state, "turbo")


@pytest.mark.parametrize("line", ["/turbo", "/turbo on", "/TURBO off"])
def test_typing_turbo_costs_nothing(tmp_path, capsys, line):
    from rat.commands import dispatch_command

    res = dispatch_command(line, SimpleNamespace(cwd=tmp_path, chat_id="c"))  # no engine: a turn would fail here
    out = _ANSI.sub("", capsys.readouterr().out)
    assert res.handled and not res.inline_prompt and "/turbo is gone" in out and "press 0" in out
