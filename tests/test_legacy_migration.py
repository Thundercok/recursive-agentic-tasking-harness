"""Agent-P-era data (Dec 11-14 2026): env bridge and state-dir migration, run only on temp fixtures."""
import os
import subprocess
import sys
from pathlib import Path

from rat_core import legacy


def test_bridge_copies_agent_p_env_when_rat_name_is_unset():
    env = {"AGENT_P_HOTKEY": "h", "AGENT_P_STATE_DIR": "/old"}
    copied = legacy.bridge_legacy_env(env)
    assert sorted(copied) == ["RAT_HOTKEY", "RAT_STATE_DIR"]
    assert env["RAT_HOTKEY"] == "h" and env["RAT_STATE_DIR"] == "/old"
    assert env["AGENT_P_HOTKEY"] == "h"  # the legacy name is kept


def test_bridge_never_overrides_an_explicit_rat_value():
    env = {"AGENT_P_HOTKEY": "old", "RAT_HOTKEY": "new"}
    assert legacy.bridge_legacy_env(env) == []
    assert env["RAT_HOTKEY"] == "new"


def test_agent_p_dir_moves_back_and_replaces_the_old_symlink(tmp_path):
    # State left by the Agent-P build: real ~/.agent-p, and ~/.rat as a symlink to it.
    agent_p = tmp_path / ".agent-p"
    rat = tmp_path / ".rat"
    agent_p.mkdir()
    (agent_p / "rat_index.db").write_text("data", encoding="utf-8")
    rat.symlink_to(agent_p)

    assert legacy.migrate_state_dir(agent_p, rat) == "moved"
    assert rat.is_dir() and not rat.is_symlink()
    assert (rat / "rat_index.db").read_text(encoding="utf-8") == "data"
    assert agent_p.is_symlink() and agent_p.resolve() == rat.resolve()
    assert (agent_p / "rat_index.db").read_text(encoding="utf-8") == "data"

    # Second run is a no-op.
    assert legacy.migrate_state_dir(agent_p, rat) == "current"


def test_agent_p_dir_moves_when_rat_path_is_absent(tmp_path):
    agent_p = tmp_path / ".agent-p"
    rat = tmp_path / ".rat"
    agent_p.mkdir()
    (agent_p / "a.txt").write_text("x", encoding="utf-8")
    assert legacy.migrate_state_dir(agent_p, rat) == "moved"
    assert (rat / "a.txt").read_text(encoding="utf-8") == "x"
    assert agent_p.is_symlink()


def test_rat_symlink_to_somewhere_else_is_a_conflict(tmp_path):
    agent_p = tmp_path / ".agent-p"
    other = tmp_path / "other"
    rat = tmp_path / ".rat"
    agent_p.mkdir()
    other.mkdir()
    rat.symlink_to(other)
    assert legacy.migrate_state_dir(agent_p, rat) == "conflict"
    assert agent_p.is_dir() and not agent_p.is_symlink()
    assert rat.is_symlink() and rat.resolve() == other.resolve()


def test_rat_path_that_is_a_file_is_a_conflict(tmp_path):
    agent_p = tmp_path / ".agent-p"
    rat = tmp_path / ".rat"
    agent_p.mkdir()
    rat.write_text("not a dir", encoding="utf-8")
    assert legacy.migrate_state_dir(agent_p, rat) == "conflict"
    assert agent_p.is_dir() and rat.is_file()


def test_interrupted_migration_repairs_the_missing_symlink(tmp_path):
    agent_p = tmp_path / ".agent-p"
    rat = tmp_path / ".rat"
    rat.mkdir()
    assert legacy.migrate_state_dir(agent_p, rat) == "linked"
    assert agent_p.is_symlink() and agent_p.resolve() == rat.resolve()


def test_two_real_directories_are_reported_not_merged(tmp_path):
    agent_p = tmp_path / ".agent-p"
    rat = tmp_path / ".rat"
    agent_p.mkdir()
    rat.mkdir()
    (agent_p / "a.txt").write_text("old", encoding="utf-8")
    assert legacy.migrate_state_dir(agent_p, rat) == "conflict"
    assert (agent_p / "a.txt").exists() and not (rat / "a.txt").exists()


def test_absent_legacy_dir_is_a_no_op(tmp_path):
    assert legacy.migrate_state_dir(tmp_path / ".agent-p", tmp_path / ".rat") == "absent"
    assert not (tmp_path / ".rat").exists() and not (tmp_path / ".agent-p").exists()


def test_startup_migration_is_skipped_under_pytest(tmp_path):
    # Real user state must never move during a test run.
    assert "PYTEST_CURRENT_TEST" in os.environ
    (tmp_path / ".agent-p").mkdir()
    assert legacy.run_startup_migrations(home=tmp_path) == []
    assert (tmp_path / ".agent-p").is_dir() and not (tmp_path / ".agent-p").is_symlink()
    assert not (tmp_path / ".rat").exists()


def test_package_import_is_passive_and_does_not_touch_legacy_state(tmp_path):
    (tmp_path / ".agent-p").mkdir()
    wakeup_legacy = tmp_path / ".local" / "state" / "agent-p"
    wakeup_legacy.mkdir(parents=True)

    env = os.environ.copy()
    for key in ("PYTEST_CURRENT_TEST", "RAT_STATE_DIR", "WAKEUP_STATE_DIR", "RAT_HOTKEY"):
        env.pop(key, None)
    env["HOME"] = str(tmp_path)
    env["AGENT_P_HOTKEY"] = "ctrl+x"
    env["PYTHONPATH"] = str(Path(__file__).resolve().parents[1])

    script = """
import os
from pathlib import Path
import rat_core
home = Path.home()
assert "RAT_HOTKEY" not in os.environ
assert (home / ".agent-p").is_dir() and not (home / ".agent-p").is_symlink()
assert (home / ".local" / "state" / "agent-p").is_dir()
assert not (home / ".rat").exists()
assert not (home / ".local" / "state" / "rat").exists()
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
    from rat_core.bootstrap import initialize

    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    monkeypatch.delenv("RAT_STATE_DIR", raising=False)
    monkeypatch.delenv("WAKEUP_STATE_DIR", raising=False)
    monkeypatch.delenv("RAT_HOTKEY", raising=False)
    monkeypatch.setenv("AGENT_P_HOTKEY", "ctrl+shift+x")

    (tmp_path / ".agent-p").mkdir()
    (tmp_path / ".rat").symlink_to(tmp_path / ".agent-p")
    wakeup_legacy = tmp_path / ".local" / "state" / "agent-p"
    wakeup_legacy.mkdir(parents=True)

    statuses = initialize(home=tmp_path)

    assert os.environ["RAT_HOTKEY"] == "ctrl+shift+x"
    assert "state:moved" in statuses
    assert "wakeup:moved" in statuses
    assert (tmp_path / ".rat").is_dir() and not (tmp_path / ".rat").is_symlink()
    assert (tmp_path / ".agent-p").is_symlink()
    assert (tmp_path / ".local" / "state" / "rat").is_dir()
    assert wakeup_legacy.is_symlink()
