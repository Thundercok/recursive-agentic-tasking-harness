"""Completion after a command's first word completes its argument, never the command name again."""
from __future__ import annotations

from prompt_toolkit.document import Document

from rat.commands.helpers import _build_completer


def _comps(text: str) -> list[tuple[str, int]]:
    return [(c.text, c.start_position) for c in _build_completer().get_completions(Document(text), None)]


def test_typing_an_argument_does_not_offer_command_names() -> None:
    for text in ("/agent cl", "/effort hi", "/mode pl", "/turbo o"):
        assert not any(t.startswith("/") for t, _ in _comps(text)), text


def test_known_arguments_are_completed_in_place() -> None:
    assert ("plan", -2) in _comps("/mode pl")
    assert ("high", -2) in _comps("/effort hi")
    assert ("claude", -2) in _comps("/agent cl")
    assert ("off", -1) in _comps("/turbo o")


def test_command_names_still_complete() -> None:
    assert ("/model", -4) in _comps("/mod")


def test_at_file_completes_inside_a_command_prompt(tmp_path, monkeypatch) -> None:
    (tmp_path / "login_page.py").write_text("x = 1\n")
    monkeypatch.chdir(tmp_path)
    for text in ("/plan fix @login", "/ask why does @login", "/raw @login"):
        assert any(t == "@login_page.py" for t, _ in _comps(text)), text
