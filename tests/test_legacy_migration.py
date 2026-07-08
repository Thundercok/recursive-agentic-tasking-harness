"""Pre-rebrand RAT data: env bridge and state-dir migration, run only on temp fixtures."""
import os
import subprocess
import sys
from pathlib import Path

import pytest

from agent_p_core import legacy


def test_bridge_copies_legacy_env_when_new_name_is_unset():
    env = {"RAT_HOTKEY": "h", "RAT_STATE_DIR": "/old"}
    copied = legacy.bridge_legacy_env(env)
    assert sorted(copied) == ["AGENT_P_HOTKEY", "AGENT_P_STATE_DIR"]
    assert env["AGENT_P_HOTKEY"] == "h" and env["AGENT_P_STATE_DIR"] == "/old"
    assert env["RAT_HOTKEY"] == "h"  # the legacy name is kept


def test_bridge_never_overrides_an_explicit_new_value():
    env = {"RAT_HOTKEY": "old", "AGENT_P_HOTKEY": "new"}
    assert legacy.bridge_legacy_env(env) == []
    assert env["AGENT_P_HOTKEY"] == "new"


def test_state_dir_moves_once_and_leaves_a_symlink(tmp_path):
    legacy_dir = tmp_path / ".rat"
    current = tmp_path / ".agent-p"
    legacy_dir.mkdir()
    (legacy_dir / "rat_index.db").write_text("data", encoding="utf-8")

    assert legacy.migrate_state_dir(legacy_dir, current) == "moved"
    assert (current / "rat_index.db").read_text(encoding="utf-8") == "data"
    assert legacy_dir.is_symlink()
    assert (legacy_dir / "rat_index.db").read_text(encoding="utf-8") == "data"

    # Second run is a no-op.
    assert legacy.migrate_state_dir(legacy_dir, current) == "current"


def test_interrupted_migration_repairs_the_missing_symlink(tmp_path):
    legacy_dir = tmp_path / ".rat"
    current = tmp_path / ".agent-p"
    current.mkdir()
    assert legacy.migrate_state_dir(legacy_dir, current) == "linked"
    assert legacy_dir.is_symlink() and legacy_dir.resolve() == current.resolve()


def test_two_real_directories_are_reported_not_merged(tmp_path):
    legacy_dir = tmp_path / ".rat"
    current = tmp_path / ".agent-p"
    legacy_dir.mkdir()
    current.mkdir()
    (legacy_dir / "a.txt").write_text("old", encoding="utf-8")
    assert legacy.migrate_state_dir(legacy_dir, current) == "conflict"
    assert (legacy_dir / "a.txt").exists() and not (current / "a.txt").exists()


def test_absent_legacy_dir_is_a_no_op(tmp_path):
    assert legacy.migrate_state_dir(tmp_path / ".rat", tmp_path / ".agent-p") == "absent"
    assert not (tmp_path / ".agent-p").exists()


def test_startup_migration_is_skipped_under_pytest(tmp_path):
    # Real user state must never move during a test run.
    assert "PYTEST_CURRENT_TEST" in os.environ
    (tmp_path / ".rat").mkdir()
    assert legacy.run_startup_migrations(home=tmp_path) == []
    assert (tmp_path / ".rat").is_dir() and not (tmp_path / ".rat").is_symlink()



def test_package_import_is_passive_and_does_not_touch_legacy_state(tmp_path):
    (tmp_path / ".rat").mkdir()
    wakeup_legacy = tmp_path / ".local" / "state" / "rat"
    wakeup_legacy.mkdir(parents=True)

    env = os.environ.copy()
    env.pop("PYTEST_CURRENT_TEST", None)
    env.pop("AGENT_P_STATE_DIR", None)
    env.pop("WAKEUP_STATE_DIR", None)
    env.pop("AGENT_P_HOTKEY", None)
    env["HOME"] = str(tmp_path)
    env["RAT_HOTKEY"] = "ctrl+x"
    env["PYTHONPATH"] = str(Path(__file__).resolve().parents[1])

    script = """
import os
from pathlib import Path
import agent_p_core
home = Path.home()
assert "AGENT_P_HOTKEY" not in os.environ
assert (home / ".rat").is_dir()
assert (home / ".local" / "state" / "rat").is_dir()
assert not (home / ".agent-p").exists()
assert not (home / ".local" / "state" / "agent-p").exists()
"""
    result = subprocess.run(
        [sys.executable, "-c", script],
        cwd=Path(__file__).resolve().parents[1],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr


def test_explicit_bootstrap_bridges_environment_and_migrates_state(tmp_path, monkeypatch):
    from agent_p_core.bootstrap import initialize

    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    monkeypatch.delenv("AGENT_P_STATE_DIR", raising=False)
    monkeypatch.delenv("WAKEUP_STATE_DIR", raising=False)
    monkeypatch.delenv("AGENT_P_HOTKEY", raising=False)
    monkeypatch.setenv("RAT_HOTKEY", "ctrl+shift+x")

    (tmp_path / ".rat").mkdir()
    wakeup_legacy = tmp_path / ".local" / "state" / "rat"
    wakeup_legacy.mkdir(parents=True)

    statuses = initialize(home=tmp_path)

    assert os.environ["AGENT_P_HOTKEY"] == "ctrl+shift+x"
    assert "state:moved" in statuses
    assert "wakeup:moved" in statuses
    assert (tmp_path / ".agent-p").is_dir()
    assert (tmp_path / ".rat").is_symlink()
    assert (tmp_path / ".local" / "state" / "agent-p").is_dir()
    assert wakeup_legacy.is_symlink()
