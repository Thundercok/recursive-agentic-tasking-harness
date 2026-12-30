"""Optional blended $/million-token table for lanes whose CLI reports no dollars (AGY).

No prices ship with rat: provider prices change and AGY bills in quota, not dollars. Put your own in
`<state_dir>/prices.json`, e.g. {"gemini": 0.40, "claude-sonnet": 4.50}. Keys match as substrings of the model slug
(else the lane name); the longest key wins. A turn the CLI itself priced (Claude) keeps the CLI's figure.
"""
from __future__ import annotations

import json
import statistics
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from rat.adapters.base import TokenSplit
    from rat.runlog import RunLogEntry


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


MIN_PRICED = 5  # fewer priced runs of a model say too little about its rate
# Commit 721087e (2026-12-30 11:46 +07:00): until then a Claude row's output_tokens was the figure a message starts
# with, a few tokens, so its rate per weight is too high. No field of a row tells it apart, so its time does. A row
# written later by a checkout that had not pulled that commit yet still counts: the time is the best there is.
OUTPUT_TOKENS_FIXED = datetime(2026, 12, 30, 4, 46, 14, tzinfo=timezone.utc)


def _counts_output_in_full(timestamp: str) -> bool:
    """The row was logged after Claude's output tokens were counted to the end of each message; False when undated."""
    try:
        when = datetime.fromisoformat(timestamp)
    except (TypeError, ValueError):
        return False
    return (when if when.tzinfo else when.replace(tzinfo=timezone.utc)) >= OUTPUT_TOKENS_FIXED


def _weight(uncached: int | None, output: int | None, cache_write: int | None, cache_read: int | None) -> int:
    """A run's tokens on one scale: what each kind costs next to a cache read (docs/EXPERIMENTS.md)."""
    return 32 * (uncached or 0) + 100 * (output or 0) + 40 * (cache_write or 0) + (cache_read or 0)


def estimate_from_split(split: TokenSplit, model: str, priced: Iterable[RunLogEntry]) -> float | None:
    """Dollars of a run that reported none (RAT stopped it before the CLI's last event), at the median rate of the runs
    of `model` that the CLI priced since OUTPUT_TOKENS_FIXED; None with fewer than MIN_PRICED of those."""
    weight = _weight(split.input, split.output, split.cache_write, split.cache_read)
    rates = []
    for e in priced:
        if (model and e.model == model and e.cost_usd and e.cost_source not in ("estimated", "table")
                and _counts_output_in_full(e.timestamp)):
            if w := _weight(e.input_tokens, e.output_tokens, e.cache_write_tokens, e.cache_read_tokens):
                rates.append(e.cost_usd / w)
    if not weight or len(rates) < MIN_PRICED:
        return None
    return round(statistics.median(rates) * weight, 6)


# Prompt-cache prices as multiples of a model's base input price, from Anthropic's price page
# (https://platform.claude.com/docs/en/about-claude/pricing, "Prompt caching", read 2026-12-22).
# Every Claude model writes the 5-minute cache at 1.25x and the 1-hour cache at 2x; the read (hit) multiple
# depends on the model. Keys match as substrings of the model slug, longest first. A model not listed here,
# a bare CLI alias ("haiku", "sonnet", "opus") or a non-Claude model is unknown: cache_multipliers returns None.
CACHE_PRICES_SOURCE = "https://platform.claude.com/docs/en/about-claude/pricing#prompt-caching"
_CLAUDE_WRITE_5M = 1.25
_CLAUDE_WRITE_1H = 2.0
_CACHE_READ: dict[str, float] = {
    "claude-fable-5-2": 0.025, "claude-mythos-5-2": 0.025,
    "claude-fable-5-1": 0.025, "claude-mythos-5-1": 0.025,
    "claude-fable-5": 0.10, "claude-mythos-5": 0.10,
    "claude-opus-5-6": 0.05, "claude-opus-5-5": 0.05, "claude-opus-5": 0.10,
    "claude-opus-4-8": 0.10, "claude-opus-4-7": 0.10, "claude-opus-4-6": 0.10, "claude-opus-4-5": 0.10,
    "claude-opus-4-1": 0.10, "claude-opus-4": 0.10,
    "claude-sonnet-5-6": 0.05, "claude-sonnet-5-5": 0.05, "claude-sonnet-5": 0.10,
    "claude-sonnet-4-6": 0.10, "claude-sonnet-4-5": 0.10, "claude-sonnet-4": 0.10,
    "claude-haiku-5-5": 0.10, "claude-haiku-4-5": 0.10,
}


@dataclass(frozen=True)
class CacheMultipliers:
    write_5m: float
    write_1h: float
    read: float


def cache_multipliers(model: str | None) -> CacheMultipliers | None:
    """Cache write/read prices as multiples of base input for `model`, or None when the page does not list it."""
    name = (model or "").strip().lower()
    keys = [k for k in _CACHE_READ if name and k in name]
    if not keys:
        return None
    return CacheMultipliers(_CLAUDE_WRITE_5M, _CLAUDE_WRITE_1H, _CACHE_READ[max(keys, key=len)])
