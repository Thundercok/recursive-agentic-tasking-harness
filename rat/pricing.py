"""Optional blended $/million-token table for lanes whose CLI reports no dollars (AGY).

No prices ship with rat: provider prices change and AGY bills in quota, not dollars. Put your own in
`<state_dir>/prices.json`, e.g. {"gemini": 0.40, "claude-sonnet": 4.50}. Keys match as substrings of the model slug
(else the lane name); the longest key wins. A turn the CLI itself priced (Claude) keeps the CLI's figure.
"""
from __future__ import annotations

import json
from pathlib import Path


def load_prices(path: Path) -> dict[str, float]:
    """{key: usd per million tokens}; {} when the file is missing or unreadable, bad entries skipped."""
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(raw, dict):
        return {}
    return {
        str(k).lower(): float(v)
        for k, v in raw.items()
        if isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0
    }


def estimate_cost(prices: dict[str, float], model: str, agent: str, billable_tokens: int | None) -> float | None:
    """Blended-rate dollars for `billable_tokens`, or None when no key matches or the token count is unknown."""
    if not prices or not billable_tokens:
        return None
    for name in (model or "", agent or ""):
        name = name.lower()
        keys = [k for k in prices if name and k in name]
        if keys:
            return round(prices[max(keys, key=len)] * billable_tokens / 1_000_000, 6)
    return None
