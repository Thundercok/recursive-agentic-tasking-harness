"""^O is the control room: chats that need you first, each with the last line of its reply (control-room goal 2)."""
from __future__ import annotations

import re
from pathlib import Path
from types import SimpleNamespace

from rat.commands.pickers import chat_items
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.session import SessionManager, session_key
from rat.store import SessionTurn
from rat.ui.theme import _vis_len

_ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
_ROW = re.compile(r"^(?:▸ |  )(asks|error|unread|working|ready) +· (.+?) / (.+?) · (.+)$")


def _ctx(tmp_path: Path, runs: dict[str, tuple[str, str]]):
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store)
    proj = (tmp_path / "proj").resolve()
    proj.mkdir()
    eng.store.add_project(proj, sm.state)
    return SimpleNamespace(engine=eng, sessions=sm, cwd=proj, chat_id="ready",
                           runtime=SimpleNamespace(active_statuses=lambda: runs, is_running=lambda k: False))


def _turn(ctx, cid: str, reply: str, ts: str) -> None:
    t = SessionTurn.make("claude", f"do {cid}", reply, "verified")
    t.timestamp = ts
    ctx.engine.store.append_turn(ctx.cwd, t, chat_id=cid)


def _rows(ctx) -> list[tuple[str, str]]:
    return [(k, _ANSI.sub("", lbl)) for k, lbl in chat_items(ctx) if not k.startswith("__")]


def test_needs_you_first(tmp_path):
    runs: dict[str, tuple[str, str]] = {}
    ctx = _ctx(tmp_path, runs)
    for i, cid in enumerate(("ready", "working", "unread", "error", "asks")):  # oldest first: order is not by time
        _turn(ctx, cid, "Done, the tests pass." if cid != "asks" else "I found two ways.\n\nShould I push it?",
              f"2026-12-2{i}T10:00:00+00:00")
    runs[session_key(ctx.cwd, "working")] = ("running", "")
    runs[session_key(ctx.cwd, "error")] = ("error", "exit 1")
    ctx.sessions.mark_unread(ctx.cwd, "unread", True)
    words = [_ROW.match(lbl).group(1) for _, lbl in _rows(ctx)]
    assert words == ["asks", "error", "unread", "working", "ready"]


def test_row_fits_and_shows_last_line(tmp_path):
    ctx = _ctx(tmp_path, {})
    long_title = "a very long chat title that goes on and on and on"
    ctx.engine.store.rename_chat(ctx.cwd, "ready", long_title)
    _turn(ctx, "ready", "## Summary\n\n**Fixed** the login test and the flaky retry in the auth module, all green now.",
          "2026-12-20T10:00:00+00:00")
    _turn(ctx, "asks", "Here is the plan.\n<ask>\nPush to main?\n1. Yes *\n2. No\n</ask>", "2026-12-21T10:00:00+00:00")
    rows = dict(_rows(ctx))
    for lbl in rows.values():
        assert _vis_len(lbl) <= 79, lbl
        assert _ROW.match(lbl), lbl
    ready = _ROW.match(rows[session_key(ctx.cwd, "ready")])
    assert ready.group(2) == "proj" and ready.group(4).startswith("Summary")
    asks = _ROW.match(rows[session_key(ctx.cwd, "asks")])
    assert asks.group(1) == "asks" and asks.group(4) == "Push to main?"


def test_empty_reply_says_so(tmp_path):
    ctx = _ctx(tmp_path, {})
    _turn(ctx, "ready", "", "2026-12-20T10:00:00+00:00")
    (lbl,) = [lbl for _, lbl in _rows(ctx)]
    assert lbl.endswith("· (no reply yet)")


def test_list_has_no_number_keys_or_group_headers(tmp_path):
    ctx = _ctx(tmp_path, {})
    _turn(ctx, "ready", "ok", "2026-12-20T10:00:00+00:00")
    keys = [k for k, _ in chat_items(ctx)]
    assert not any(k.startswith("__HDR") for k in keys)


def test_rejected_last_turn_is_failed(tmp_path):
    ctx = _ctx(tmp_path, {})
    t = SessionTurn.make("claude", "fix it", "Tried, the check still fails.", "rejected")
    ctx.engine.store.append_turn(ctx.cwd, t, chat_id="ready")
    (lbl,) = [lbl for _, lbl in _rows(ctx)]
    assert _ROW.match(lbl).group(1) == "error"


def _tab_ctx(tmp_path: Path, monkeypatch, working: bool):
    import rat.commands.pickers as pickers

    runs: dict[str, tuple[str, str]] = {}
    ctx = _ctx(tmp_path, runs)
    _turn(ctx, "ready", "Done here.", "2026-12-20T10:00:00+00:00")
    _turn(ctx, "other", "Should I go on with part two?", "2026-12-21T10:00:00+00:00")
    other = session_key(ctx.cwd, "other")
    if working:
        runs[other] = ("running", "editing")
    sent: list[tuple[Path, str, str]] = []

    def submit(proj, cid, prompt, **kw):
        sent.append((proj, cid, prompt))
        if working:
            ctx.sessions.enqueue(proj, cid, prompt)
            return "queued", None, []
        return "started", None, []

    ctx.runtime.submit = submit
    ctx.view = SimpleNamespace(enter_session=lambda *a: (_ for _ in ()).throw(AssertionError("switched")))
    calls: list[dict] = []
    answers = iter([(other, "tab"), (None, "")])

    async def fake_select(title, items, **kw):
        calls.append({"title": title, "items": items, **kw})
        return next(answers)

    async def fake_reply(title):
        return "continue"

    monkeypatch.setattr(pickers, "inline_select_async", fake_select)
    monkeypatch.setattr(pickers, "_ask_reply", fake_reply)
    return ctx, other, sent, calls


def test_tab_replies_without_switching(tmp_path, monkeypatch, capsys):
    import asyncio

    import rat.commands.pickers as pickers

    ctx, other, sent, calls = _tab_ctx(tmp_path, monkeypatch, working=False)
    asyncio.run(pickers.pick_and_switch_session_async(ctx))
    assert sent == [(ctx.cwd, "other", "continue")]
    assert ctx.chat_id == "ready"
    assert "tab" in calls[0]["expect_keys"]
    assert calls[1]["initial_key"] == other  # ^O comes back on the same row
    assert "sent to" in capsys.readouterr().out


def test_tab_on_working_chat_queues(tmp_path, monkeypatch, capsys):
    import asyncio

    import rat.commands.pickers as pickers

    ctx, other, sent, calls = _tab_ctx(tmp_path, monkeypatch, working=True)
    asyncio.run(pickers.pick_and_switch_session_async(ctx))
    assert sent == [(ctx.cwd, "other", "continue")]
    row = dict(calls[1]["items"])[other]
    assert "1 queued" in _ANSI.sub("", row)
    assert "queued" in capsys.readouterr().out


def test_tab_with_empty_reply_sends_nothing(tmp_path, monkeypatch):
    import asyncio

    import rat.commands.pickers as pickers

    ctx, other, sent, calls = _tab_ctx(tmp_path, monkeypatch, working=False)

    async def empty(title):
        return "  "

    monkeypatch.setattr(pickers, "_ask_reply", empty)
    asyncio.run(pickers.pick_and_switch_session_async(ctx))
    assert sent == [] and ctx.chat_id == "ready"
