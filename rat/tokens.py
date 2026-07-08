"""The one rough token estimate (len/4). An estimate only, never a provider count."""
from __future__ import annotations


def estimate_tokens(text: str) -> int:
    if not text:
        return 0
    return max(1, (len(text) + 3) // 4)
