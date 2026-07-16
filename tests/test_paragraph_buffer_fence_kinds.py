"""Streamed replies: a ~~~ fence and a ```` fence holding ``` lines stay one block, even with blank lines inside."""
from __future__ import annotations

from rat.runtime import ParagraphBuffer


def _run(chunks: list[str]) -> list[str]:
    pb = ParagraphBuffer()
    out: list[str] = []
    for c in chunks:
        out += pb.feed(c)
    tail = pb.flush()
    if tail:
        out.append(tail)
    return out


def test_tilde_fence_with_blank_line_is_one_block():
    assert _run(["~~~\na\n\nb\n~~~\n\nx"]) == ["~~~\na\n\nb\n~~~", "x"]


def test_four_backtick_fence_holds_three_backtick_lines():
    text = "````md\n```py\nx\n```\n````\n\nafter"
    assert _run([text]) == ["````md\n```py\nx\n```\n````", "after"]


def test_backtick_fence_is_not_closed_by_tildes():
    assert _run(["```\n~~~\n\nstill code\n```\n\nafter"]) == ["```\n~~~\n\nstill code\n```", "after"]


def test_closing_fence_with_info_string_does_not_close():
    assert _run(["```\n```py\n\ncode\n```\n\nafter"]) == ["```\n```py\n\ncode\n```", "after"]


def test_unterminated_tilde_fence_is_closed_with_its_own_marker():
    assert _run(["~~~\ncode\n"]) == ["~~~\ncode\n~~~"]


def test_plain_backticks_still_work_in_pieces():
    assert _run(["Intro\n\n```py\npri", "nt(1)\n\nx = 2\n```\n", "\nEnd"]) == ["Intro", "```py\nprint(1)\n\nx = 2\n```", "End"]
