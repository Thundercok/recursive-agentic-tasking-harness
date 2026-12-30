"""Spend knobs and reset rules for a turn: env switches, default model/effort, loop budget, fresh-thread triggers.

No engine state is needed here, so the engine only asks. Env names are documented in docs/CONFIG.md.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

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
    v = os.environ.get("RAT_CLAUDE_DEFAULT_MODEL", "haiku").strip()
    return None if v.lower() in ("", "cli", "default") else v


def claude_default_effort(task_tier: str | None = None) -> str | None:
    """Effort for a Claude turn nobody set. RAT_CLAUDE_DEFAULT_EFFORT overrides; "cli" leaves it to the CLI.
    Unset defaults to "low" on light/routine turns (saves output + thinking tokens) and "medium" otherwise."""
    raw = os.environ.get("RAT_CLAUDE_DEFAULT_EFFORT")
    if raw is None:
        t = (task_tier or "").strip().lower()
        return "low" if t in ("light", "routine") else "medium"
    v = raw.strip()
    return None if v.lower() in ("", "cli", "default") else v


def loop_token_budget() -> int:
    return env_int("RAT_LOOP_TOKEN_BUDGET", LOOP_TOKEN_BUDGET)


RAT_STOPS = frozenset({"turn_cap", "loop_guard"})  # rat cut the run off: its budget, or a tool call repeated


def stopped_by_rat(stopped_reason: str | None) -> bool:
    """rat itself stopped the run (a cap or the loop guard), so its kill signal says nothing about the agent."""
    return (stopped_reason or "") in RAT_STOPS


def turn_failed(exit_code: int, verdict_status: str, stopped_reason: str = "") -> bool:
    """A failed turn: non-zero exit or a rejected verdict. A cap or loop-guard stop is not one: rat cut the run off
    (its kill gives a non-zero exit), the agent did not fail, and the thread is kept. "low" is not one either: it only means the answer cites a number
    or path the verifier could not find in the log (135 of tempotec's 497 runs, all exit 0), and counting it cleared
    healthy threads."""
    if stopped_by_rat(stopped_reason):
        return False
    return exit_code != 0 or verdict_status == "rejected"


class FailStreaks:
    """Consecutive failed turns per lane key. After RAT_FAIL_STREAK (default 3; 0 disables) in a row, a fresh thread is due."""

    def __init__(self, path: Path | None = None) -> None:
        """With a `path`, the counts are kept in that JSON file, so a restart does not forget a running streak."""
        self._path = path
        self._counts: dict[str, int] = {}
        if path is not None:
            self._counts = self._read(path)

    @staticmethod
    def _read(path: Path) -> dict[str, int]:
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            return {str(k): int(v) for k, v in raw.items() if int(v) > 0}
        except (OSError, ValueError, AttributeError):
            return {}  # missing or damaged file: start from zero

    def _save(self) -> None:
        if self._path is None:
            return
        try:
            from rat.jsonio import atomic_write_json  # noqa: PLC0415
            atomic_write_json(self._path, {k: v for k, v in self._counts.items() if v > 0})
        except OSError:
            pass  # best effort: never fail a turn over it

    def count(self, key: str) -> int:
        return self._counts.get(key, 0)

    def note(self, key: str, failed: bool) -> bool:
        """Record one turn; True when the streak hit the limit (the counter then restarts). With a file, the counts
        are reloaded under its lock first: another process (a turn host) may have counted turns since."""
        if self._path is None:
            return self._note(key, failed)
        from rat.jsonio import file_lock  # noqa: PLC0415
        with file_lock(self._path):
            if self._path.exists():
                self._counts = self._read(self._path)
            return self._note(key, failed)

    def _note(self, key: str, failed: bool) -> bool:
        n = self._counts.get(key, 0) + 1 if failed else 0
        limit = env_int("RAT_FAIL_STREAK", 3)
        hit = limit > 0 and n >= limit
        self._counts[key] = 0 if hit else n
        self._save()
        return hit
