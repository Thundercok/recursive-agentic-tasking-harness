"""Plain /help is ten commands and a row of keys; `/` at the prompt searches every command, those ten first."""
from __future__ import annotations

from types import SimpleNamespace

from prompt_toolkit.document import Document

from rat.commands import dispatch_command
from rat.commands.helpers import _build_completer
from rat.commands.registry import registered_names
from rat.commands.table import DEFAULT_HELP, HELP_KEYS, SLASH_COMMANDS
from rat.picker import fold, fuzzy_match_score
from rat.ui.theme import _vis_len

TEN = ["/run", "/tree", "/diff", "/undo", "/retry", "/budget", "/model", "/switch", "/settings", "/help"]


def test_the_ten_default_commands_are_listed_and_all_have_handlers():
    assert [c for c, _ in DEFAULT_HELP] == TEN
    assert set(TEN) <= registered_names()
    assert set(TEN) <= {c for c, _ in SLASH_COMMANDS}


def test_plain_help_prints_the_ten_and_the_keys_and_fits_80_columns(capsys):
    dispatch_command("/help", SimpleNamespace())
    out = capsys.readouterr().out
    import re

    plain = re.sub(r"\x1b\[[0-9;]*m", "", out)
    rows = [x for x in plain.splitlines() if x.strip()]
    assert [r.split()[0] for r in rows[1:11]] == TEN  # row 0 is the title
    assert all(_vis_len(r) < 80 for r in rows), [r for r in rows if _vis_len(r) >= 80]
    assert all(k in plain for k, _ in HELP_KEYS)
    assert f"/help all lists all {len(SLASH_COMMANDS)} commands" in plain


def test_slash_alone_lists_every_command_with_the_ten_first():
    comps = list(_build_completer().get_completions(Document("/"), None))
    assert [c.text for c in comps[:10]] == TEN
    assert len(comps) == len(SLASH_COMMANDS)


def test_command_search_ignores_accents():
    assert fold("Ổn định ĐÓNG") == "on dinh dong"
    assert fuzzy_match_score("ổn", "on the fly") is not None
    assert fuzzy_match_score("dong", "đóng chat") is not None
    comps = [c.text for c in _build_completer().get_completions(Document("/cài đặt"), None)]
    assert comps == [] or all(c.startswith("/") for c in comps)


def test_run_sends_one_build_turn_and_bare_run_prints_usage(monkeypatch, capsys):
    from rat.commands import cmd_settings

    seen = []
    monkeypatch.setattr(cmd_settings, "_set_mode", lambda ctx, mode: seen.append(mode))
    res = dispatch_command("/run fix the trim bug", SimpleNamespace())
    assert seen == ["build"] and res.inline_prompt == "fix the trim bug"
    res = dispatch_command("/run", SimpleNamespace())
    assert res.inline_prompt is None and "usage: /run <task>" in capsys.readouterr().out
