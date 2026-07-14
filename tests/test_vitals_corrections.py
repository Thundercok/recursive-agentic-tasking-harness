"""is_correction: ordinary requests are not corrections; real ones are caught; compact summaries don't count."""
from __future__ import annotations

import json

import pytest

from rat.vitals import inspect_claude_session, is_correction


@pytest.mark.parametrize("text", [
    "Add a regression test for the parser",
    "Fit a linear regression on the sales data",
    "Fix the broken image link on the homepage",
    "Add a revert button to the settings page",
    "The wiki said to use v2 of the API, set that up",
    "Show a 'try again' button when upload fails",
    "Hãy sửa lại tiêu đề trang chủ cho đẹp hơn",
    "Không dùng thư viện ngoài nhé",
])
def test_ordinary_requests_are_not_corrections(text: str) -> None:
    assert is_correction(text) is False


@pytest.mark.parametrize("text", [
    "van sai roi “cai nut” kia",
    "van sai roi 😡",
    "Cảm ơn nhưng van sai roi",
    "Không đúng đâu, sửa lại",
    "That's wrong, try again",
    "not what i'd want",
    "you broke the build",
    "I said use tabs",
])
def test_real_corrections_are_caught(text: str) -> None:
    assert is_correction(text) is True


def test_compact_summary_is_not_a_user_correction(tmp_path) -> None:
    rows = [
        {"type": "user", "message": {"role": "user", "content": "add a login page"}},
        {"type": "assistant", "message": {"role": "assistant", "content": [], "usage": {"input_tokens": 1000}}},
        {"type": "user", "isCompactSummary": True, "message": {"role": "user", "content":
            "Summary: the user said try again after the first fix; still wrong at first; we had to revert that."}},
    ]
    fp = tmp_path / "s.jsonl"
    fp.write_text("\n".join(json.dumps(r) for r in rows) + "\n")
    v = inspect_claude_session(fp)
    assert v.compactions == 1 and v.corrections == 0
