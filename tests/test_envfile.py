"""Project .env from inside Agent-P: keys are set at a hidden prompt, written only to <project>/.env, kept out of git,
and handed to agent CLIs, the project check and `!` commands, never to a prompt or a log."""
from __future__ import annotations

import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest

from agent_p_core import envfile, lifeline


def test_parse_handles_export_quotes_and_comments() -> None:
    text = '# c\nexport A=1\nB="two words"\nC=\'lit $x\'\nD=val # note\nE="a\\"b"\nbad line\n'
    assert envfile.parse(text) == {"A": "1", "B": "two words", "C": "lit $x", "D": "val", "E": 'a"b'}


def test_set_key_keeps_other_lines_and_is_private(tmp_path: Path) -> None:
    (tmp_path / ".env").write_text("# keep me\nOTHER=1\nKEY=old\n")
    envfile.set_key(tmp_path, "KEY", "new value#1")
    envfile.set_key(tmp_path, "ADDED", "x")
    text = (tmp_path / ".env").read_text()
    assert text.startswith("# keep me\nOTHER=1\n")
    assert envfile.read(tmp_path) == {"OTHER": "1", "KEY": "new value#1", "ADDED": "x"}
    assert stat.S_IMODE((tmp_path / ".env").stat().st_mode) == 0o600


def test_set_key_refuses_bad_names_and_newlines(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        envfile.set_key(tmp_path, "1BAD", "x")
    with pytest.raises(ValueError):
        envfile.set_key(tmp_path, "OK", "a\nb")


def test_remove_key(tmp_path: Path) -> None:
    envfile.set_key(tmp_path, "A", "1")
    envfile.set_key(tmp_path, "B", "2")
    assert envfile.remove_key(tmp_path, "A") is True
    assert envfile.remove_key(tmp_path, "A") is False
    assert envfile.read(tmp_path) == {"B": "2"}


def test_ensure_ignored_adds_env_to_gitignore_once(tmp_path: Path) -> None:
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    assert envfile.ensure_ignored(tmp_path) is True
    assert envfile.ensure_ignored(tmp_path) is False
    assert (tmp_path / ".gitignore").read_text().splitlines().count(".env") == 1


def test_ensure_ignored_skips_folders_outside_git(tmp_path: Path) -> None:
    assert envfile.ensure_ignored(tmp_path) is False
    assert not (tmp_path / ".gitignore").exists()


def test_child_env_lets_the_project_file_win(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENT_P_T_KEY", "from-shell")
    envfile.set_key(tmp_path, "AGENT_P_T_KEY", "from-file")
    env = envfile.child_env(tmp_path)
    assert env["AGENT_P_T_KEY"] == "from-file" and env["PATH"] == os.environ["PATH"]


def test_spawns_inside_a_project_get_its_env(tmp_path: Path) -> None:
    envfile.set_key(tmp_path, "AGENT_P_T_SECRET", "s3cret")
    probe = [sys.executable, "-c", "import os; print(os.environ.get('AGENT_P_T_SECRET', '-'))"]
    with envfile.use_project(tmp_path):
        p = lifeline.popen(probe, stdout=subprocess.PIPE, text=True)
        inside = p.communicate()[0].strip()
    p2 = lifeline.popen(probe, stdout=subprocess.PIPE, text=True)
    outside = p2.communicate()[0].strip()
    assert (inside, outside) == ("s3cret", "-")
    assert "AGENT_P_T_SECRET" not in os.environ


def test_engine_turns_run_inside_their_project(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import agent_p_core.engine as engine_mod
    from agent_p_core.adapters import AgentAdapter, AgentResult
    from agent_p_core.config import WakeupConfig

    envfile.set_key(tmp_path, "AGENT_P_T_SECRET", "s3cret")
    seen: dict = {}

    class Recorder(AgentAdapter):
        name = "ollama"

        def version(self) -> str:
            return "t"

        def run(self, task, workdir, budget, **hooks):  # type: ignore[override]
            seen["env"] = envfile.current_env()
            return AgentResult(stdout="", stderr="", exit_code=0, diff="", agent_name="ollama")

    monkeypatch.setattr(engine_mod, "get_adapter", lambda *a, **k: Recorder())
    eng = engine_mod.WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng.execute_once("ollama", "hi", tmp_path, use_worktree=False)
    assert seen["env"]["AGENT_P_T_SECRET"] == "s3cret"
    assert "s3cret" not in "".join(p.read_text() for p in (tmp_path / "state").rglob("*") if p.is_file())
