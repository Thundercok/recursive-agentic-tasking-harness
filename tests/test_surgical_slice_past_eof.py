"""Regression tests: @file:start-end past the end of the file says so instead of an empty, reversed block."""
from __future__ import annotations

from pathlib import Path

from rat.token_diet_surgical import expand_surgical_attachments


def test_line_slice_past_eof_attaches_a_notice_and_books_no_savings(tmp_path: Path) -> None:
    (tmp_path / "a.py").write_text("\n".join(f"x{i} = {i}" for i in range(100)) + "\n")

    res = expand_surgical_attachments("check @a.py:150-160 please", tmp_path)

    assert "--- File: a.py:150-160 ---" in res.expanded_prompt
    assert "a.py has 100 lines" in res.expanded_prompt
    assert "150-100" not in res.expanded_prompt
    assert res.tokens_saved == 0
    assert not res.events


def test_line_slice_inside_file_still_slices(tmp_path: Path) -> None:
    (tmp_path / "a.py").write_text("\n".join(f"x{i} = {i}" for i in range(100)) + "\n")

    res = expand_surgical_attachments("check @a.py:95-160 please", tmp_path)

    assert "--- File: a.py:95-100 ---" in res.expanded_prompt
    assert "L100: x99 = 99" in res.expanded_prompt
