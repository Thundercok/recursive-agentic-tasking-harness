"""Carry-over from the Agent-P period (Dec 2026): env names and state directories.

RAT was renamed to Agent-P on Dec 11 2026 and back to RAT on Dec 14 2026. The Agent-P build moved
``~/.rat`` to ``~/.agent-p`` (and ``~/.local/state/rat`` to ``~/.local/state/agent-p``) and left a
symlink at each old path. This module moves the data home again.

- Env: an ``AGENT_P_*`` variable is copied to ``RAT_*`` when the RAT name is unset.
  Nothing is removed and an explicit ``RAT_*`` value always wins.
- State: the Agent-P directory is renamed back to its RAT name, and a symlink is left at the
  Agent-P path so older binaries and scripts still resolve it. A symlink at the RAT path that
  points at the Agent-P directory (left by the earlier move) is replaced. Nothing is copied
  and nothing is deleted. Two real directories are never merged; that is reported as a conflict.

Migrations are skipped when the state location is overridden by env or when running
under pytest, so tests never touch the real user state.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path

logger = logging.getLogger("rat.legacy")

LEGACY_ENV_PREFIX = "AGENT_P_"
ENV_PREFIX = "RAT_"


def bridge_legacy_env(environ: dict | None = None) -> list[str]:
    """Copy ``AGENT_P_*`` to ``RAT_*`` where the RAT name is unset. Returns the names set."""
    env = os.environ if environ is None else environ
    copied: list[str] = []
    for key in list(env):
        if not key.startswith(LEGACY_ENV_PREFIX):
            continue
        new_key = ENV_PREFIX + key[len(LEGACY_ENV_PREFIX):]
        if new_key not in env:
            env[new_key] = env[key]
            copied.append(new_key)
    return copied


def _points_to(link: Path, target: Path) -> bool:
    try:
        return link.is_symlink() and link.resolve() == target.resolve()
    except OSError:
        return False


def migrate_state_dir(legacy: Path, current: Path) -> str:
    """Rename ``legacy`` to ``current`` and leave a symlink at ``legacy``.

    Returns one of:
      ``moved``     renamed now, symlink created
      ``linked``    current dir already present, legacy path was missing: symlink created
      ``current``   nothing to do (current dir present, legacy path is a symlink or absent)
      ``conflict``  both are real directories, or ``current`` is a symlink to somewhere else; left untouched
      ``absent``    no legacy data
    """
    legacy_real = legacy.is_dir() and not legacy.is_symlink()
    current_real = current.is_dir() and not current.is_symlink()

    if legacy_real and current_real:
        return "conflict"
    if legacy_real:
        if current.is_symlink():
            if not _points_to(current, legacy):
                return "conflict"
            current.unlink()  # the symlink the RAT -> Agent-P move left behind
        elif current.exists():
            return "conflict"
        current.parent.mkdir(parents=True, exist_ok=True)
        os.rename(legacy, current)
        legacy.symlink_to(current)
        return "moved"
    if current_real and not legacy.exists() and not legacy.is_symlink():
        legacy.symlink_to(current)
        return "linked"
    if current_real:
        return "current"
    return "absent"


def run_startup_migrations(home: Path | None = None) -> list[str]:
    """Migrate the default state dirs once. Returns the status per directory."""
    if "PYTEST_CURRENT_TEST" in os.environ:
        return []
    home = home or Path.home()
    results: list[str] = []
    targets = []
    if not os.environ.get("RAT_STATE_DIR"):
        targets.append(("state", home / ".agent-p", home / ".rat"))
    if not os.environ.get("WAKEUP_STATE_DIR"):
        targets.append(("wakeup", home / ".local" / "state" / "agent-p", home / ".local" / "state" / "rat"))
    for label, legacy, current in targets:
        try:
            status = migrate_state_dir(legacy, current)
        except OSError as exc:
            logger.error("state migration failed for %s (%s -> %s): %s", label, legacy, current, exc)
            status = f"error:{exc}"
        if status == "conflict":
            logger.warning("both %s and %s exist; not merged. Check them by hand.", legacy, current)
        elif status in ("moved", "linked"):
            logger.info("state dir %s -> %s (%s); old path kept as symlink", legacy, current, status)
        results.append(f"{label}:{status}")
    return results
