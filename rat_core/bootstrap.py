"""Explicit process bootstrap for legacy RAT Core compatibility.

Call this from application entry points before loading runtime configuration.
Importing the rat_core package itself intentionally performs no initialization.
"""
from __future__ import annotations

from pathlib import Path

from rat_core.legacy import bridge_legacy_env, run_startup_migrations


def initialize(*, home: Path | None = None) -> list[str]:
    """Apply legacy environment compatibility and state migrations for a process."""
    bridge_legacy_env()
    return run_startup_migrations(home=home)
