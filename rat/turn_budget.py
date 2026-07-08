"""Spend knobs and reset rules for a turn: env switches, default model/effort, loop budget, fresh-thread triggers.

No engine state is needed here, so the engine only asks. Env names are documented in docs/CONFIG.md.
"""
from __future__ import annotations

import os

FIX_DIFF_CAP = 6000  # chars of this turn's diff sent with a check-fix retry
LOOP_TOKEN_BUDGET = 400_000  # RAT_LOOP_TOKEN_BUDGET: no escalation once the attempts so far spent this many tokens


def env_on(name: str) -> bool:
    """A switch that is on unless set to 0/false/no/off."""
    return os.environ.get(name, "1").strip().lower() not in ("0", "false", "no", "off")


def env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


def claude_default_model() -> str | None:
    """Model for a Claude turn nobody pinned. RAT_CLAUDE_DEFAULT_MODEL overrides; "" or "cli" leaves it to the CLI (Opus)."""
    v = os.environ.get("RAT_CLAUDE_DEFAULT_MODEL", "sonnet").strip()
    return None if v.lower() in ("", "cli", "default") else v


def claude_default_effort() -> str | None:
    """Effort for a Claude turn nobody set (output + thinking are ~20% of spend). RAT_CLAUDE_DEFAULT_EFFORT overrides; "cli" leaves it to the CLI."""
    v = os.environ.get("RAT_CLAUDE_DEFAULT_EFFORT", "medium").strip()
    return None if v.lower() in ("", "cli", "default") else v


def loop_token_budget() -> int:
    return env_int("RAT_LOOP_TOKEN_BUDGET", LOOP_TOKEN_BUDGET)


def turn_failed(exit_code: int, verdict_status: str) -> bool:
    """A failed turn: non-zero exit, or a verdict of low or rejected."""
    return exit_code != 0 or verdict_status in ("low", "rejected")


def cap_reset_due(stopped_reason: str, *, stateful: bool, cancelled: bool) -> bool:
    """A turn that stopped on its cap leaves a bloated thread; the next one starts fresh. RAT_CAP_RESET=0 disables."""
    return (
        not cancelled
        and stateful
        and stopped_reason == "turn_cap"
        and os.environ.get("RAT_CAP_RESET", "1") != "0"
    )


class FailStreaks:
    """Consecutive failed turns per lane key. After RAT_FAIL_STREAK (default 3; 0 disables) in a row, a fresh thread is due."""

    def __init__(self) -> None:
        self._counts: dict[str, int] = {}

    def count(self, key: str) -> int:
        return self._counts.get(key, 0)

    def note(self, key: str, failed: bool) -> bool:
        """Record one turn; True when the streak hit the limit (the counter then restarts)."""
        n = self._counts.get(key, 0) + 1 if failed else 0
        limit = env_int("RAT_FAIL_STREAK", 3)
        if limit > 0 and n >= limit:
            n = 0
            self._counts[key] = n
            return True
        self._counts[key] = n
        return False
