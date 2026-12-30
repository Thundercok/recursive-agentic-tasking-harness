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
    "try again",  # alone it asks for the same run again, after a crash or a used-up limit
    "Try again.",
    "ok, try again please",
])
def test_ordinary_requests_are_not_corrections(text: str) -> None:
    assert is_correction(text) is False


@pytest.mark.parametrize("text", [
    "van sai roi “cai nut” kia",
    "van sai roi 😡",
    "Cảm ơn nhưng van sai roi",
    "Không đúng đâu, sửa lại",
    "That's wrong, try again",
    "still red, try again",
    "not what i'd want",
    "you broke the build",
    "I said use tabs",
    "you fucked this up pretty bad",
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


def test_claude_1m_context_model_infers_1m_window(tmp_path) -> None:
    rows = [
        {"type": "user", "message": {"role": "user", "content": "audit the workspace"}},
        {
            "type": "assistant",
            "message": {
                "role": "assistant",
                "model": "claude-opus-5-6",
                "content": [],
                "usage": {
                    "input_tokens": 5424,
                    "cache_read_input_tokens": 350000,
                    "cache_creation_input_tokens": 0,
                },
            },
        },
    ]
    fp = tmp_path / "opus1m.jsonl"
    fp.write_text("\n".join(json.dumps(r) for r in rows) + "\n")
    v = inspect_claude_session(fp)
    assert v.context_limit == 1_000_000
    assert v.context_tokens == 355_424
    assert 64.0 <= v.remaining_pct <= 65.0
    assert v.level == "green"
