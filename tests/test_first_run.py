"""A new user's first commands: no agent CLI installed, a fresh state dir, typos in flags and settings."""
from __future__ import annotations

import os
from pathlib import Path

import pytest

from rat import cli


@pytest.fixture
def no_agents(tmp_path, monkeypatch):
    """PATH holds no agent CLI, and the state dir is fresh."""
    empty = tmp_path / "_empty_bin"
    empty.mkdir()
    monkeypatch.setenv("PATH", str(empty))
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    return tmp_path


def test_status_without_any_agent_lists_lanes_and_says_what_to_install(no_agents, capsys):
    assert cli.main(["status"]) == 0
    out = capsys.readouterr()
    assert "Traceback" not in out.out + out.err
    assert "claude" in out.out and "off" in out.out
    assert "install" in out.out.lower()
    for binary in ("agy", "claude", "ollama"):
        assert binary in out.out


def test_run_without_any_agent_is_one_line_with_a_hint(no_agents, capsys, monkeypatch):
    monkeypatch.setattr("sys.stdin", open(os.devnull))
    assert cli.main(["run", "--no-worktree", "hello"]) == 2
    err = capsys.readouterr().err
    assert err.startswith("rat: ")
    assert "install" in err.lower() and "rat status" in err


def test_run_with_an_unknown_agent_names_the_known_ones(no_agents, agent_bins, capsys, monkeypatch):
    monkeypatch.setattr("sys.stdin", open(os.devnull))
    assert cli.main(["run", "--agent", "bogus", "hello"]) == 2
    err = capsys.readouterr().err
    assert err.startswith("rat: ") and "bogus" in err and "claude" in err


def test_run_with_a_missing_workdir_says_so(no_agents, agent_bins, capsys, monkeypatch):
    monkeypatch.setattr("sys.stdin", open(os.devnull))
    missing = no_agents / "nope"
    assert cli.main(["run", "--workdir", str(missing), "hello"]) == 2
    err = capsys.readouterr().err
    assert "rat: " in err and str(missing) in err and "Traceback" not in err


def test_race_rejects_an_unknown_lane_before_running(no_agents, agent_bins, capsys, monkeypatch):
    monkeypatch.setattr("sys.stdin", open(os.devnull))
    ran = []
    monkeypatch.setattr(cli.WakeupEngine, "execute_race", lambda *a, **k: ran.append(a))
    assert cli.main(["run", "--race", "claude,bogus", "hello"]) == 2
    assert not ran
    assert "bogus" in capsys.readouterr().err


def test_race_outside_git_does_not_promise_worktrees(no_agents, agent_bins, capsys, monkeypatch):
    monkeypatch.setattr("sys.stdin", open(os.devnull))
    monkeypatch.chdir(no_agents)

    class _Out:
        def __init__(self, name):
            from types import SimpleNamespace as NS
            self.verdict = NS(status="verified", unsupported_claims=[])
            self.result = NS(agent_name=name, exit_code=0, wall_seconds=0.1, stderr="", diff="")
            self.task_id, self.response_text, self.raw_path = f"t-{name}", "ok", Path("x")

    outs = [_Out("claude"), _Out("ollama")]
    monkeypatch.setattr(cli.WakeupEngine, "execute_race", lambda self, *a, **k: (outs, outs[0]))
    assert cli.main(["run", "--race", "claude,ollama", "hello"]) == 0
    out = capsys.readouterr().out
    assert "isolated worktrees" not in out
    assert "not a git repo" in out
