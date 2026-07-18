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


@pytest.mark.parametrize("args", [["claude", "150"], ["claude", "-5"], ["agy-claude", "50", "120"], ["credits", "-3"]])
def test_quota_rejects_a_value_it_would_not_store(no_agents, capsys, args):
    with pytest.raises(SystemExit) as e:
        cli.main(["quota", *args])
    assert e.value.code == 2
    err = capsys.readouterr().err
    assert "saved" not in err
    assert "0" in err and ("100" in err or "negative" in err or ">= 0" in err)


def test_quota_help_says_the_numbers_are_percent_left(no_agents, capsys):
    with pytest.raises(SystemExit):
        cli.main(["quota", "--help"])
    out = capsys.readouterr().out
    assert "left" in out and "%" in out


@pytest.mark.parametrize("args", [["history", "--limit", "0"], ["history", "--limit", "-1"], ["efficiency", "--recent", "-2"]])
def test_list_lengths_must_be_positive(no_agents, capsys, args):
    with pytest.raises(SystemExit) as e:
        cli.main(args)
    assert e.value.code == 2
    assert "at least 1" in capsys.readouterr().err


def test_history_help_does_not_promise_only_verified_runs(no_agents, capsys):
    with pytest.raises(SystemExit):
        cli.main(["--help"])
    out = capsys.readouterr().out
    assert "recent verified runs" not in out
    assert "job" in out  # the job subcommand is handled before argparse but is still a command
    assert "rat run" in out or "free text" in out.lower()


def test_version_flag(no_agents, capsys):
    with pytest.raises(SystemExit) as e:
        cli.main(["--version"])
    assert e.value.code == 0
    assert "0.1.0" in capsys.readouterr().out


def test_run_options_have_help(no_agents, capsys):
    with pytest.raises(SystemExit):
        cli.main(["run", "--help"])
    out = capsys.readouterr().out
    for flag in ("--agent", "--race", "--local", "--model", "--timeout", "--workdir", "--no-worktree", "--keep-worktree"):
        line = next(ln for ln in out.splitlines() if ln.strip().startswith(flag))
        assert len(line.split()) > 2 or flag in ("--local", "--no-worktree", "--keep-worktree"), line
    assert "lane" in out and "seconds" in out


def test_timeout_must_be_positive(no_agents, agent_bins, capsys, monkeypatch):
    monkeypatch.setattr("sys.stdin", open(os.devnull))
    with pytest.raises(SystemExit) as e:
        cli.main(["run", "--timeout", "-1", "hello"])
    assert e.value.code == 2
