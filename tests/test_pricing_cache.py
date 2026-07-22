"""Per-model prompt-cache prices, checked against Anthropic's price page (rat.pricing.CACHE_PRICES_SOURCE)."""
from __future__ import annotations

import pytest

from rat.pricing import CACHE_PRICES_SOURCE, cache_multipliers


@pytest.mark.parametrize(
    ("model", "read"),
    [
        ("claude-fable-5-2", 0.025),
        ("claude-fable-5-1", 0.025),
        ("claude-fable-5", 0.10),
        ("claude-opus-5-5", 0.05),
        ("claude-opus-5", 0.10),
        ("claude-opus-4-8", 0.10),
        ("claude-sonnet-5-5", 0.05),
        ("claude-sonnet-5", 0.10),
        ("claude-sonnet-4-6", 0.10),
        ("claude-haiku-5-5", 0.10),
        ("claude-haiku-4-5", 0.10),
        ("claude-opus-4-5-20251101", 0.10),  # dated ids match their family
        ("CLAUDE-SONNET-5-5", 0.05),
    ],
)
def test_listed_models_carry_the_page_prices(model: str, read: float) -> None:
    m = cache_multipliers(model)
    assert m is not None
    assert (m.write_5m, m.write_1h, m.read) == (1.25, 2.0, read)


@pytest.mark.parametrize("model", ["", None, "haiku", "sonnet", "opus", "gemini-3-pro", "claude-next-9"])
def test_models_the_page_does_not_list_are_unknown(model) -> None:
    assert cache_multipliers(model) is None


def test_the_source_is_the_provider_price_page() -> None:
    assert CACHE_PRICES_SOURCE.startswith("https://platform.claude.com/docs/en/about-claude/pricing")
