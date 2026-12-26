"""Slash commands in three groups: listed (help and the `/` menu), unlisted (work when typed), removed (say what to use)."""
from __future__ import annotations

import re
from types import SimpleNamespace

import pytest
from prompt_toolkit.document import Document

from rat.commands import dispatch_command
from rat.commands.helpers import _build_completer
from rat.commands.registry import find_async_handler, find_handler, registered_names
from rat.commands.table import ALL_COMMANDS, DEFAULT_HELP, REMOVED, SLASH_COMMANDS, UNLISTED

# Every command typed in the shell from 3 to 26 December 2026.
TYPED = ("/agent /allow /apply /archive /clear /cost /diet /do /doctor /exit /gh /handoff /help /inbox /ladder /log /model "
         "/open /projects /ps /queue /quit /quota /ref /reload /retry /rewind /settings /status /steps /sub /switch /tree "
         "/trim /unarchive /why").split()


def _names(table) -> set[str]:
    return {c for c, _ in table}


def test_listed_unlisted_and_removed_do_not_overlap_and_cover_every_handler():
    listed, unlisted, removed = _names(SLASH_COMMANDS), _names(UNLISTED), set(REMOVED)
    assert not listed & unlisted and not (listed | unlisted) & removed
    assert len(ALL_COMMANDS) == len(listed) + len(unlisted)
    assert not removed & registered_names()
    known = {find_handler(c) or find_handler(f"{c} x") for c in listed | unlisted} - {None}
    # a name that is in no table is another name for a command that is
    strays = {n for n in registered_names() - listed - unlisted if (find_handler(n) or find_handler(f"{n} x")) not in known}
    assert strays == set()


def test_at_most_42_commands_are_listed():
    assert 30 <= len(SLASH_COMMANDS) <= 42


def test_everyday_help_is_a_subset_of_the_listed():
    assert _names(DEFAULT_HELP) <= _names(SLASH_COMMANDS)


def test_help_word_finds_an_unlisted_command(capsys):
    dispatch_command("/help steps", SimpleNamespace())
    assert "/steps" in capsys.readouterr().out and "/steps" in _names(UNLISTED)


def test_help_all_shows_the_listed_ones_and_how_to_find_the_rest(capsys):
    dispatch_command("/help all", SimpleNamespace())
    rows = re.sub(r"\x1b\[[0-9;]*m", "", capsys.readouterr().out).splitlines()
    assert len(rows) <= 45
    assert {r.split()[0] for r in rows} >= _names(SLASH_COMMANDS)
    assert not any(r.split()[0] in _names(UNLISTED) for r in rows)
    assert any(f"{len(UNLISTED)} more" in r and "/help <word>" in r for r in rows)


def _comps(text: str) -> list[str]:
    return [c.text for c in _build_completer().get_completions(Document(text), None)]


def test_the_menu_lists_the_listed_and_completes_an_unlisted_one_you_start_to_type():
    assert set(_comps("/")) == _names(SLASH_COMMANDS)
    assert "/steps" in _comps("/ste") and "/doctor" in _comps("/doc")


@pytest.mark.parametrize("word", sorted(REMOVED))
def test_a_removed_command_says_what_to_use_and_sends_nothing(tmp_path, capsys, word):
    for line in (word, f"{word} the auth flow"):
        assert find_handler(line) is None and find_async_handler(line) is None
        res = dispatch_command(line, SimpleNamespace(cwd=tmp_path, chat_id="c"))
        out = capsys.readouterr().out
        assert res.handled and not res.inline_prompt and f"{word} is gone" in out and REMOVED[word] in out


def test_every_command_typed_since_3_december_still_has_a_handler():
    assert len(TYPED) == 36
    assert [c for c in TYPED if find_handler(c) is None and find_handler(f"{c} x") is None] == []


def test_no_help_text_names_a_removed_command():
    text = " ".join(d for _, d in (*ALL_COMMANDS, *DEFAULT_HELP))
    assert [c for c in REMOVED if re.search(rf"{c}\b", text)] == []
