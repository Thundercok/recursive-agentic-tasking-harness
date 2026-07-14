"""Regression tests: an unchanged attachment is only replaced by a back-reference the model can still see."""
from __future__ import annotations

from rat.prompt_cache import clear_session_fingerprints, deduplicate_attachment_blocks

_BODY = "\n".join(f"L{i}: def f{i}(): return {i}" for i in range(1, 80))
_ATT = f"look at @big.py\n\nAttached files:\n--- File: big.py ---\n{_BODY}"


def test_back_reference_only_within_recent_turn_window() -> None:
    clear_session_fingerprints("win:c1")
    deduplicate_attachment_blocks("win:c1", _ATT, turn_index=1, max_turn_gap=8)

    near = deduplicate_attachment_blocks("win:c1", _ATT, turn_index=9, max_turn_gap=8)
    assert "unchanged since turn #1" in near.text

    far = deduplicate_attachment_blocks("win:c1", _ATT, turn_index=10, max_turn_gap=8)
    assert "def f40" in far.text and "unchanged since" not in far.text
    assert far.saved_tokens == 0

    # The resent copy is the new reference point.
    nxt = deduplicate_attachment_blocks("win:c1", _ATT, turn_index=11, max_turn_gap=8)
    assert "unchanged since turn #10" in nxt.text
    clear_session_fingerprints("win:c1")
