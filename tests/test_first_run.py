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


# --- settings -------------------------------------------------------------------------------------------------------

from rat.config import DEFAULT_CHAT_TOKEN_CAP, DEFAULT_ORDER, load_config  # noqa: E402

_SETTINGS = ("ORDER", "CHAT_CAP", "AUTO_TRIAGE", "LOCAL_MODEL", "PROJECTS_DIR")


@pytest.fixture
def clean_settings(monkeypatch, tmp_path):
    for name in _SETTINGS:
        monkeypatch.delenv(f"RAT_{name}", raising=False)
        monkeypatch.delenv(f"WAKEUP_{name}", raising=False)
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    return monkeypatch


def test_order_drops_unknown_lanes_and_says_so(clean_settings):
    clean_settings.setenv("RAT_ORDER", "claud,Claude,olama,local")
    cfg = load_config()
    assert cfg.default_order == ("claude", "ollama")
    assert any("claud" in w and "olama" in w for w in cfg.warnings)


def test_order_with_no_known_lane_keeps_the_default(clean_settings):
    clean_settings.setenv("WAKEUP_ORDER", " , ,")
    cfg = load_config()
    assert cfg.default_order == DEFAULT_ORDER
    clean_settings.setenv("WAKEUP_ORDER", "nope")
    cfg = load_config()
    assert cfg.default_order == DEFAULT_ORDER and cfg.warnings


@pytest.mark.parametrize("raw", ["abc", "0", "-5", "1.5"])
def test_bad_chat_cap_is_reported_not_silently_ignored(clean_settings, raw):
    clean_settings.setenv("RAT_CHAT_CAP", raw)
    cfg = load_config()
    assert cfg.chat_token_cap == DEFAULT_CHAT_TOKEN_CAP
    assert any("RAT_CHAT_CAP" in w and raw in w for w in cfg.warnings)


@pytest.mark.parametrize("raw,want", [("120000", 120_000), ("120_000", 120_000), ("120k", 120_000)])
def test_chat_cap_accepts_common_spellings(clean_settings, raw, want):
    clean_settings.setenv("RAT_CHAT_CAP", raw)
    cfg = load_config()
    assert cfg.chat_token_cap == want and not cfg.warnings


def test_rat_names_win_over_legacy_wakeup_names(clean_settings, tmp_path):
    clean_settings.setenv("WAKEUP_LOCAL_MODEL", "old:1b")
    clean_settings.setenv("RAT_LOCAL_MODEL", "gemma4:e4b")
    clean_settings.setenv("RAT_AUTO_TRIAGE", "off")
    clean_settings.setenv("RAT_PROJECTS_DIR", f"{tmp_path / 'a'}{os.pathsep}{tmp_path / 'b'}")
    cfg = load_config()
    assert cfg.local_model == "gemma4:e4b"
    assert cfg.auto_triage is False
    assert cfg.project_roots == (tmp_path / "a", tmp_path / "b")


def test_unknown_switch_value_is_reported(clean_settings):
    clean_settings.setenv("RAT_AUTO_TRIAGE", "nope")
    cfg = load_config()
    assert cfg.auto_triage is True
    assert any("RAT_AUTO_TRIAGE" in w for w in cfg.warnings)


def test_relative_state_dir_is_made_absolute_with_a_warning(clean_settings, tmp_path):
    clean_settings.chdir(tmp_path)
    clean_settings.setenv("RAT_STATE_DIR", "relstate")
    cfg = load_config()
    assert cfg.state_dir == tmp_path / "relstate"
    assert any("relstate" in w for w in cfg.warnings)


def test_cli_prints_setting_warnings_once_on_stderr(no_agents, clean_settings, capsys):
    clean_settings.setenv("RAT_ORDER", "claude,bogus")
    assert cli.main(["history"]) == 0
    err = capsys.readouterr().err
    assert err.count("bogus") == 1 and err.startswith("rat: ")


def test_unwritable_state_dir_is_one_clear_line(no_agents, capsys, monkeypatch, tmp_path):
    blocker = tmp_path / "a_file"
    blocker.write_text("x")
    monkeypatch.setenv("RAT_STATE_DIR", str(blocker / "state"))
    assert cli.main(["quota", "claude", "40"]) == 2
    err = capsys.readouterr().err
    assert "Traceback" not in err
    assert "RAT_STATE_DIR" in err and str(blocker / "state") in err


def test_help_works_even_when_the_state_dir_is_unwritable(no_agents, capsys, monkeypatch, tmp_path):
    blocker = tmp_path / "a_file"
    blocker.write_text("x")
    monkeypatch.setenv("RAT_STATE_DIR", str(blocker / "state"))
    with pytest.raises(SystemExit) as e:
        cli.main(["--help"])
    assert e.value.code == 0


def test_shell_warns_before_opening_when_no_agent_is_installed(no_agents, capsys, monkeypatch):
    opened = []
    monkeypatch.setattr("rat.shell.run_shell", lambda engine, initial_project=None: opened.append(1) or 0)
    assert cli.main([]) == 0
    assert opened
    err = capsys.readouterr().err
    assert "install" in err.lower() and "agy" in err


def test_shell_opens_quietly_when_an_agent_is_installed(no_agents, agent_bins, capsys, monkeypatch):
    monkeypatch.setattr("rat.shell.run_shell", lambda engine, initial_project=None: 0)
    assert cli.main([]) == 0
    assert capsys.readouterr().err == ""


def test_evolve_propose_without_ollama_says_what_is_missing(no_agents, capsys):
    assert cli.main(["evolve", "--propose"]) == 1  # nothing was drafted
    out = capsys.readouterr().out
    assert "ollama is not on PATH" in out and "ollama pull" in out


def test_project_flag_works_without_the_shell_word(no_agents, agent_bins, monkeypatch, tmp_path):
    proj = tmp_path / "proj"
    proj.mkdir()
    seen = []
    monkeypatch.setattr("rat.shell.run_shell", lambda engine, initial_project=None: seen.append(initial_project) or 0)
    assert cli.main(["-p", str(proj)]) == 0
    assert seen == [proj.resolve()]


def test_unknown_project_says_where_rat_looked(no_agents, capsys):
    assert cli.main(["shell", "-p", "nope"]) == 2
    err = capsys.readouterr().err
    assert "nope" in err and "RAT_PROJECTS_DIR" in err


def test_run_without_a_task_shows_how_to_give_one(no_agents, capsys, monkeypatch):
    monkeypatch.setattr("sys.stdin", open(os.devnull))
    assert cli.main(["run"]) == 2
    err = capsys.readouterr().err
    assert 'rat run "' in err


def test_run_says_where_the_changes_are_when_a_worktree_is_kept(no_agents, agent_bins, capsys, monkeypatch, tmp_path):
    from types import SimpleNamespace as NS

    monkeypatch.setattr("sys.stdin", open(os.devnull))
    wt = tmp_path / ".rat_worktrees" / "rat-claude-1"
    out = NS(
        task_id="rat-claude-1", verdict=NS(status="verified", unsupported_claims=[]),
        result=NS(agent_name="claude_code", exit_code=0, wall_seconds=1.0, tokens=10, stderr="", diff="+x\n"),
        response_text="done", raw_path=tmp_path / "raw.json", worktree_path=wt, worktree_branch="rat-task/rat-claude-1",
    )
    monkeypatch.setattr(cli.WakeupEngine, "execute_once", lambda self, **k: out)
    assert cli.main(["run", "--agent", "claude", "edit it"]) == 0
    text = capsys.readouterr().out
    assert "rat-task/rat-claude-1" in text and "your files are unchanged" in text
    assert f"git -C {wt} add -A && git -C {wt} " in text and " --binary --cached HEAD | git -C " in text
    assert " apply" in text


def test_run_apply_command_carries_binary_files_whatever_the_git_config(tmp_path, monkeypatch):
    import shlex
    import subprocess

    home = tmp_path / "home"
    home.mkdir()
    (home / ".gitconfig").write_text("[diff]\n\tnoprefix = true\n[color]\n\tdiff = always\n")
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.delenv("GIT_CONFIG_GLOBAL", raising=False)
    env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
           "GIT_COMMITTER_EMAIL": "t@t"}

    def git(cwd, *a):
        subprocess.run(["git", *a], cwd=cwd, env=env, check=True, capture_output=True)

    repo = tmp_path / "repo"
    repo.mkdir()
    git(repo, "init", "-q")
    (repo / "a.txt").write_text("one\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "base")
    wt = tmp_path / "wt"
    git(repo, "worktree", "add", "-q", "--detach", str(wt))
    (wt / "a.txt").write_text("one\ntwo\n")
    (wt / "b.bin").write_bytes(bytes(range(256)) * 4)

    line = cli._apply_worktree_command(shlex.quote(str(wt)), shlex.quote(str(repo)))
    done = subprocess.run(["bash", "-c", line], env=env, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    assert (repo / "a.txt").read_text() == "one\ntwo\n"
    assert (repo / "b.bin").read_bytes() == bytes(range(256)) * 4


@pytest.mark.parametrize("flags,name", [(["--agent", "claude"], "claude"), (["--local"], "ollama")])
def test_run_pinned_to_a_missing_cli_names_that_cli(no_agents, capsys, monkeypatch, flags, name):
    monkeypatch.setattr("sys.stdin", open(os.devnull))
    assert cli.main(["run", *flags, "hello"]) == 2
    err = capsys.readouterr().err
    assert f"{name}" in err and "not found on PATH" in err and "Install one of" not in err


def test_usage_line_names_the_project_flag_plainly(no_agents, capsys):
    with pytest.raises(SystemExit):
        cli.main(["--help"])
    assert "TOP_PROJECT" not in capsys.readouterr().out
