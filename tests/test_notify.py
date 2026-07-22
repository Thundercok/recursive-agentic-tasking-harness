"""Desktop banner: per-event switches, long-turn threshold, terminal-focus check, dock ✓/✗ names."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from rat import notify
from rat.store import WakeupState
from rat.ui import dock
from rat.ui.theme import _ANSI_VIS_RE


@pytest.fixture
def spawned(monkeypatch):
    calls: list[tuple[str, str]] = []
    monkeypatch.setattr(notify, "_spawn", lambda title, body: calls.append((title, body)))
    monkeypatch.setattr(notify.sys, "platform", "darwin")
    return calls


def test_every_event_on_by_default():
    st = WakeupState()
    assert all(on for _, on in notify.describe(st))
    assert notify.min_seconds(st) == notify.DEFAULT_MIN_SECONDS


def test_switched_off_event_never_notifies():
    st = WakeupState()
    notify.set_event(st, "done", False)
    assert not notify.should_notify(st, "done", duration=999)
    assert notify.should_notify(st, "failed", duration=999)


def test_long_turn_threshold_applies_to_turn_events_only():
    st = WakeupState()
    notify.set_min_seconds(st, 60)
    assert not notify.should_notify(st, "done", duration=59.9)
    assert notify.should_notify(st, "done", duration=60)
    assert notify.should_notify(st, "job_finished", duration=1)  # a job is not a turn
    assert notify.should_notify(st, "done", duration=None)  # unknown length: let it through


def test_threshold_zero_means_any_length():
    st = WakeupState()
    notify.set_min_seconds(st, 0)
    assert notify.should_notify(st, "done", duration=0.1)


def test_settings_survive_a_state_round_trip_as_plain_dict():
    st = WakeupState()
    notify.set_event(st, "quota_low", False)
    notify.set_min_seconds(st, 12)
    assert isinstance(st.notify, dict)
    assert not notify.event_on(st, "quota_low")
    assert notify.min_seconds(st) == 12


def test_bad_threshold_in_state_falls_back_to_default():
    st = WakeupState(notify={"min_seconds": "soon"})
    assert notify.min_seconds(st) == notify.DEFAULT_MIN_SECONDS


def test_banner_skipped_when_terminal_is_frontmost(monkeypatch, spawned):
    monkeypatch.delenv("__CFBundleIdentifier", raising=False)
    monkeypatch.setenv("TERM_PROGRAM", "Apple_Terminal")
    monkeypatch.setattr(notify, "_frontmost_app", lambda: "Terminal")
    sent: list[tuple[str, str]] = []
    monkeypatch.setattr(notify, "_banner", lambda t, b: sent.append((t, b)))
    notify._deliver("RAT", "done")
    assert sent == []


def test_banner_sent_when_another_app_is_frontmost(monkeypatch):
    monkeypatch.setattr(notify.sys, "platform", "darwin")
    monkeypatch.delenv("__CFBundleIdentifier", raising=False)
    monkeypatch.setenv("TERM_PROGRAM", "Apple_Terminal")
    monkeypatch.setattr(notify, "_frontmost_app", lambda: "Safari")
    sent: list[tuple[str, str]] = []
    monkeypatch.setattr(notify, "_banner", lambda t, b: sent.append((t, b)))
    notify._deliver("RAT", "done")
    assert sent == [("RAT", "done")]


def test_unknown_terminal_counts_as_not_focused(monkeypatch):
    monkeypatch.delenv("__CFBundleIdentifier", raising=False)
    monkeypatch.setenv("TERM_PROGRAM", "tmux")
    monkeypatch.setattr(notify, "_frontmost_app", lambda: "tmux")
    assert not notify.terminal_focused()


@pytest.mark.parametrize(("front", "focused"), [("com.todesktop.cursor", True), ("com.apple.Safari", False), ("", False)])
def test_focus_uses_the_terminal_bundle_id_when_known(monkeypatch, front, focused):
    monkeypatch.setattr(notify.sys, "platform", "darwin")
    monkeypatch.setenv("__CFBundleIdentifier", "com.todesktop.cursor")
    monkeypatch.setenv("TERM_PROGRAM", "vscode")
    monkeypatch.setattr(notify, "_frontmost_bundle", lambda: front)
    monkeypatch.setattr(notify, "_frontmost_app", lambda: "Code")  # the name guess would wrongly say focused
    assert notify.terminal_focused() is focused


def test_notify_away_only_when_switched_on_and_long_enough(spawned):
    st = WakeupState()
    notify.set_min_seconds(st, 30)
    assert not notify.notify_away(st, "done", "RAT", "short", duration=5)
    assert notify.notify_away(st, "done", "RAT", "long", duration=45)
    assert spawned == [("RAT", "long")]


def test_nothing_is_sent_off_macos(monkeypatch, spawned):
    monkeypatch.setattr(notify.sys, "platform", "linux")
    assert not notify.notify_away(WakeupState(), "done", "RAT", "x", duration=99)
    assert spawned == []


def test_quota_banner_once_until_usable_again(spawned):
    st = WakeupState()
    notify._quota_blocked.discard("claude")
    notify.quota_blocked(st, "claude", True)
    notify.quota_blocked(st, "claude", True)
    assert len(spawned) == 1
    notify.quota_blocked(st, "claude", False)
    notify.quota_blocked(st, "claude", True)
    assert len(spawned) == 2


def test_applescript_strings_are_escaped(monkeypatch):
    seen: list[list[str]] = []
    monkeypatch.setattr(notify.subprocess, "run", lambda args, **k: seen.append(args))
    notify._banner('say "hi"', "back\\slash")
    script = seen[0][2]
    assert 'with title "say \\"hi\\""' in script
    assert "back\\\\slash" in script


def _plain(text: str) -> str:
    return _ANSI_VIS_RE.sub("", text)


def test_dock_names_finished_chats_with_check_or_cross():
    row = _plain(dock._dock_sessions_row(unread_items=[("api/fix", "done"), ("web/ui", "failed")]))
    assert "✓ api/fix" in row
    assert "✗ web/ui" in row
    assert "(^O)" in row
    assert "more" not in row


def test_dock_shows_three_names_then_how_many_more():
    items = [(f"p/c{i}", "done") for i in range(5)]
    row = _plain(dock._dock_sessions_row(unread_items=items))
    assert "p/c2" in row and "p/c3" not in row
    assert "+2 more" in row


def test_dock_long_names_are_cut():
    row = _plain(dock._dock_sessions_row(unread_items=[("x" * 60, "done")]))
    assert "x" * 60 not in row
    assert "…" in row


def test_settings_notify_summary_counts_events():
    from rat.commands import cmd_settings

    st = WakeupState()
    notify.set_event(st, "done", False)
    assert cmd_settings._notify_summary(st) == "5 of 6 on · turns over 30s"
    assert cmd_settings._notify_summary(None) == "6 of 6 on · turns over 30s"


def test_notify_command_sets_event_and_threshold(capsys):
    from rat.commands import cmd_settings

    st = WakeupState()
    saves: list[int] = []
    ctx = SimpleNamespace(
        sessions=SimpleNamespace(state=st),
        engine=SimpleNamespace(store=SimpleNamespace(save_state=lambda s: saves.append(1))),
    )
    cmd_settings._cmd_notify("/notify failed off", ctx)
    cmd_settings._cmd_notify("/notify long 90", ctx)
    assert not notify.event_on(st, "failed")
    assert notify.min_seconds(st) == 90
    assert len(saves) == 2
    cmd_settings._cmd_notify("/notify nonsense", ctx)
    assert "usage" in capsys.readouterr().out
    assert len(saves) == 2  # a bad command saves nothing



def _view(monkeypatch):
    from rat.ui import events
    from rat.ui.events import ShellEventView

    view = ShellEventView.__new__(ShellEventView)
    view.sessions = SimpleNamespace(state=WakeupState())
    view.runtime = SimpleNamespace(chats_with_running_jobs=lambda: set())
    sent: list[tuple[str, str, float | None]] = []
    monkeypatch.setattr(notify, "notify_away", lambda st, event, title, text, duration=None: sent.append((event, text, duration)) or True)
    monkeypatch.setattr(events, "_was_blocked", lambda e: False)
    return view, sent


def _ev(error=None, check=None, stopped_reason=""):
    outcome = SimpleNamespace(check=check, response_text="", result=SimpleNamespace(stopped_reason=stopped_reason))
    return SimpleNamespace(error=error, outcome=outcome, cancelled=False, session_key="proj::chat")


@pytest.mark.parametrize(("ev_kwargs", "want"), [
    ({}, "done"),
    ({"error": "boom"}, "failed"),
    ({"check": SimpleNamespace(passed=False)}, "check_failed"),
    ({"check": SimpleNamespace(passed=True)}, "done"),
])
def test_finished_turn_reason_is_the_most_urgent(monkeypatch, ev_kwargs, want):
    view, sent = _view(monkeypatch)
    from rat.ui import events

    ev = _ev(**ev_kwargs)
    view._notify_finished(ev, "proj/chat", 42.0, events._finish_kind(ev, asks=False))
    assert sent[0][0] == want
    assert sent[0][2] == 42.0


def test_asking_beats_check_failure(monkeypatch):
    from rat.ui import events

    view, sent = _view(monkeypatch)
    ev = _ev(check=SimpleNamespace(passed=False))
    view._notify_finished(ev, "proj/chat", None, events._finish_kind(ev, asks=True))
    assert sent[0][0] == "needs_you"


def test_capped_turn_is_not_done(monkeypatch):
    from rat.ui import events

    monkeypatch.setattr(events, "_was_blocked", lambda e: False)
    assert events._finish_kind(_ev(stopped_reason="turn_cap"), asks=False) == "capped"
    assert events._finish_kind(_ev(), asks=False) == "done"


def test_dock_marks_each_kind_and_puts_attention_first():
    items = [("p/ok", "done"), ("p/cap", "capped"), ("p/ask", "asks"), ("p/bad", "failed")]
    row = _plain(dock._dock_sessions_row(unread_items=items))
    assert "? p/ask" in row and "✗ p/bad" in row and "↻ p/cap" in row
    assert "p/ok" not in row  # only three names shown; attention first
    assert "+1 more" in row


def test_busy_done_chat_shows_ellipsis_not_check():
    class Runtime:
        def is_running(self, skey):
            return skey == "s-run"

    class Sessions:
        def has_queued(self, skey):
            return skey == "s-queue"

    items = [("a", "done", "s-proc"), ("b", "done", "s-run"), ("c", "done", "s-queue"), ("d", "done", "s-free"), ("e", "asks", "s-proc")]
    got = dock._settled_items(items, Runtime(), Sessions(), {"s-proc": 2})
    assert got == [("a", "busy"), ("b", "busy"), ("c", "busy"), ("d", "done"), ("e", "asks")]


def test_chat_standing_by_for_a_job_shows_standby_not_check():
    items = [("a", "done", "s-job"), ("b", "done", "s-free"), ("c", "failed", "s-job")]
    got = dock._settled_items(items, None, None, {}, {"s-job"})
    assert got == [("a", "standby"), ("b", "done"), ("c", "failed")]
    row = _plain(dock._dock_sessions_row(unread_items=got))
    assert "◷ a" in row and "✓ a" not in row


def test_standby_chat_gets_no_done_banner_but_failure_still_does(monkeypatch):
    from rat.ui import events

    view, sent = _view(monkeypatch)
    view.runtime = SimpleNamespace(chats_with_running_jobs=lambda: {"proj::chat"})
    ev = _ev()
    view._notify_finished(ev, "proj/chat", 42.0, events._finish_kind(ev, asks=False))
    assert sent == []
    bad = _ev(error="boom")
    view._notify_finished(bad, "proj/chat", 42.0, events._finish_kind(bad, asks=False))
    assert sent[0][0] == "failed"
