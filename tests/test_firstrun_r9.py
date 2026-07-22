"""Round 9 first-run walk: what a new user hits with the `rat` command, its launcher and its docs."""
from __future__ import annotations

import os
import socket
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
POSIX = pytest.mark.skipif(sys.platform == "win32", reason="POSIX shell and pipes")


def _env(tmp_path: Path, **extra: str) -> dict[str, str]:
    empty = tmp_path / "emptybin"
    empty.mkdir(exist_ok=True)
    env = {k: v for k, v in os.environ.items() if not k.startswith(("RAT_", "WAKEUP_", "GEMINI_"))}
    env.update(HOME=str(tmp_path / "home"), RAT_STATE_DIR=str(tmp_path / "state"), PATH=str(empty),
               PYTHONPATH=str(ROOT), NO_COLOR="1")
    env.update(extra)
    return env


def _rat(tmp_path: Path, *args: str, stdin=subprocess.DEVNULL, timeout: float = 30, cwd: Path | None = None,
         **extra: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-m", "rat", *args], env=_env(tmp_path, **extra), stdin=stdin,
                          capture_output=True, text=True, timeout=timeout, cwd=str(cwd or tmp_path))


@POSIX
def test_run_with_a_task_does_not_wait_on_an_idle_inherited_stdin(tmp_path: Path):
    """An IDE, CI runner or parent process often hands rat a socket or pipe that nobody writes to or closes."""
    a, b = socket.socketpair()
    try:
        out = _rat(tmp_path, "run", "explain this repo", stdin=a.fileno(), timeout=20)
    finally:
        a.close()
        b.close()
    assert out.returncode == 2
    assert "no agent CLI" in out.stderr


@POSIX
def test_run_still_reads_a_piped_task(tmp_path: Path):
    out = subprocess.run([sys.executable, "-m", "rat", "run"], env=_env(tmp_path), input="fix the failing test\n",
                         capture_output=True, text=True, timeout=20, cwd=str(tmp_path))
    assert out.returncode == 2
    assert "give the task" not in out.stderr  # the piped text is the task
    assert "no agent CLI" in out.stderr


@POSIX
@pytest.mark.parametrize("unbuffered", ["1", ""])
def test_output_into_a_closed_pipe_is_not_a_traceback(tmp_path: Path, unbuffered: str):
    """`rat status | head -3` closes the pipe early; rat must stop quietly."""
    env = _env(tmp_path, PYTHONUNBUFFERED=unbuffered)
    if not unbuffered:
        env.pop("PYTHONUNBUFFERED")
    proc = subprocess.Popen([sys.executable, "-m", "rat", "status"], env=env, cwd=str(tmp_path),
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    proc.stdout.close()
    err = proc.stderr.read()
    proc.wait(timeout=30)
    proc.stderr.close()
    assert "Traceback" not in err and "BrokenPipe" not in err, err


def test_ctrl_c_is_one_line_and_exit_130(tmp_path: Path, monkeypatch, capsys):
    from rat import cli

    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))

    def interrupted(*_a, **_k):
        raise KeyboardInterrupt

    monkeypatch.setattr(cli, "cmd_history", interrupted)
    assert cli.main(["history"]) == 130
    assert "interrupted" in capsys.readouterr().err


def test_rat_folder_run_as_a_script_works(tmp_path: Path):
    """`uv run rat status` (uv runs the folder as a script) and `python rat` used to die on 'No module named rat'."""
    env = _env(tmp_path)
    env.pop("PYTHONPATH")
    out = subprocess.run([sys.executable, str(ROOT / "rat"), "--version"], env=env, capture_output=True, text=True,
                         timeout=30, cwd=str(tmp_path), stdin=subprocess.DEVNULL)
    assert out.returncode == 0, out.stderr
    assert out.stdout.startswith("rat ")


@pytest.fixture
def ran(tmp_path: Path, monkeypatch):
    """cli.main with cmd_run replaced by a recorder; returns the list of argparse namespaces it was called with."""
    from rat import cli

    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.setenv("RAT_PROJECTS_DIR", str(tmp_path / "projects"))
    calls: list = []
    monkeypatch.setattr(cli, "cmd_run", lambda engine, args: calls.append(args) or 0)
    return calls


def test_free_text_runs_a_task_without_the_launcher(ran):
    """README: without the launcher, `uv run python -m rat ...` replaces `rat ...`; free text must work there too."""
    from rat import cli

    assert cli.main(["explain this repo"]) == 0
    assert ran[0].task == ["explain this repo"]


def test_help_and_version_words_without_the_launcher(ran, capsys):
    from rat import cli

    with pytest.raises(SystemExit) as ex:
        cli.main(["help"])
    assert ex.value.code == 0 and "usage: rat" in capsys.readouterr().out
    with pytest.raises(SystemExit) as ex:
        cli.main(["help", "run"])
    assert ex.value.code == 0 and "usage: rat run" in capsys.readouterr().out
    with pytest.raises(SystemExit) as ex:
        cli.main(["version"])
    assert ex.value.code == 0 and capsys.readouterr().out.startswith("rat ")


def test_project_flag_with_free_text_runs_the_task_in_that_project(ran, tmp_path: Path):
    proj = tmp_path / "projects" / "demo"
    proj.mkdir(parents=True)
    from rat import cli

    assert cli.main(["-p", str(proj), "fix it"]) == 0
    assert ran[0].task == ["fix it"] and Path(ran[0].workdir) == proj.resolve()
    assert cli.main(["-p", str(proj), "run", "--agent", "claude", "add tests"]) == 0
    assert Path(ran[1].workdir) == proj.resolve() and ran[1].agent == "claude"


def test_project_flag_is_not_silently_ignored(ran, tmp_path: Path, capsys):
    from rat import cli

    assert cli.main(["-p", "nope", "run", "x"]) == 2
    assert "project not found: nope" in capsys.readouterr().err
    assert cli.main(["-p", str(tmp_path), "history"]) == 2
    assert "-p" in capsys.readouterr().err
    assert not ran


def test_a_task_that_starts_with_a_command_word_gets_a_hint(ran, capsys):
    from rat import cli

    with pytest.raises(SystemExit) as ex:
        cli.main(["history", "of", "the", "build"])
    assert ex.value.code == 2
    assert 'rat run "history of the build"' in capsys.readouterr().err


def test_project_name_is_found_under_the_projects_folders(ran, tmp_path: Path, capsys):
    """README: `rat -p myproject` opens a project under ~/Documents/Github or ~/Projects (RAT_PROJECTS_DIR)."""
    from rat import cli

    demo = tmp_path / "projects" / "Demo-App"
    demo.mkdir(parents=True)
    (tmp_path / "projects" / "other").mkdir()
    assert cli.main(["-p", "demo-app", "fix it"]) == 0
    assert Path(ran[-1].workdir) == demo.resolve()
    assert cli.main(["-p", "demo", "fix it"]) == 0  # one partial match
    assert Path(ran[-1].workdir) == demo.resolve()


def test_project_not_found_says_which_project_folders_do_not_exist(ran, tmp_path: Path, monkeypatch, capsys):
    from rat import cli

    monkeypatch.setenv("RAT_PROJECTS_DIR", f"{tmp_path / 'missing'}{os.pathsep}{tmp_path}")
    assert cli.main(["-p", "nope", "x"]) == 2
    err = capsys.readouterr().err
    assert "project not found: nope" in err
    assert f"{tmp_path / 'missing'} (missing)" in err


FAKE_CLAUDE = """#!{py}
import json, os, sys
if "--version" in sys.argv:
    print("2.0.0 (Claude Code)"); sys.exit(0)
if os.environ.get("FAKE_EDIT"):
    with open("fake_edit.txt", "a") as f:
        f.write("edited\\n")
print(json.dumps({{"type": "result", "subtype": "success", "result": "done", "session_id": "s1"}}))
"""


def _fake_claude_env(tmp_path: Path, **extra: str) -> dict[str, str]:
    import shutil

    bin_dir = tmp_path / "fakebin"
    bin_dir.mkdir(exist_ok=True)
    exe = bin_dir / "claude"
    exe.write_text(FAKE_CLAUDE.format(py=sys.executable))
    exe.chmod(0o755)
    git_dir = str(Path(shutil.which("git")).resolve().parent)  # not ~/.local/bin, where a git symlink would expose the real agy
    return _env(tmp_path, PATH=f"{bin_dir}{os.pathsep}{git_dir}", RAT_CLAUDE_HELPERS="0", **extra)


def _git_repo(path: Path) -> Path:
    path.mkdir(parents=True)
    for cmd in (["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"]):
        subprocess.run(["git", *cmd], cwd=path, check=True)
    (path / "a.txt").write_text("a\n")
    subprocess.run(["git", "add", "."], cwd=path, check=True)
    subprocess.run(["git", "commit", "-qm", "init"], cwd=path, check=True)
    return path


@POSIX
def test_run_in_a_repo_names_the_changed_files_and_its_commands_work_from_any_folder(tmp_path: Path):
    repo = _git_repo(tmp_path / "repo")
    env = _fake_claude_env(tmp_path, FAKE_EDIT="1")
    out = subprocess.run([sys.executable, "-m", "rat", "run", "add a file"], env=env, cwd=str(repo),
                         stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stdout + out.stderr
    assert "fake_edit.txt" in out.stdout  # which files the agent changed, not only a line count
    lines = [ln.strip() for ln in out.stdout.splitlines()]
    apply = next(ln for ln in lines if "apply" in ln and ln.startswith("git "))
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    subprocess.run(["/bin/sh", "-c", apply], cwd=elsewhere, check=True, env=env)
    assert (repo / "fake_edit.txt").read_text() == "edited\n"
    assert not (elsewhere / "fake_edit.txt").exists()
    cleanup = next(ln for ln in lines if ln.startswith("git ") and "worktree remove" in ln)
    subprocess.run(["/bin/sh", "-c", cleanup], cwd=elsewhere, check=True, env=env, capture_output=True)
    listing = subprocess.run(["git", "worktree", "list"], cwd=repo, capture_output=True, text=True, check=True).stdout
    branches = subprocess.run(["git", "branch"], cwd=repo, capture_output=True, text=True, check=True).stdout
    assert ".rat_worktrees" not in listing and "rat-task/" not in branches


@POSIX
def test_keep_worktree_with_no_changes_does_not_offer_to_apply_them(tmp_path: Path):
    repo = _git_repo(tmp_path / "repo")
    out = subprocess.run([sys.executable, "-m", "rat", "run", "--keep-worktree", "just answer"],
                         env=_fake_claude_env(tmp_path), cwd=str(repo), stdin=subprocess.DEVNULL,
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stdout + out.stderr
    assert "Apply them" not in out.stdout and "changes kept" not in out.stdout
    assert "no changes" in out.stdout and ".rat_worktrees" in out.stdout


def test_race_with_a_lane_that_is_not_installed_stops_before_racing(tmp_path: Path):
    out = subprocess.run([sys.executable, "-m", "rat", "run", "--race", "claude,ollama", "x"],
                         env=_fake_claude_env(tmp_path), cwd=str(tmp_path), stdin=subprocess.DEVNULL,
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 2, out.stdout
    assert "ollama" in out.stderr and "racing" not in out.stdout


def test_race_with_no_lane_installed_is_not_a_traceback(tmp_path: Path):
    out = _rat(tmp_path, "run", "--race", "ollama,gemini", "x")
    assert out.returncode == 2
    assert "Traceback" not in out.stderr and "not on PATH" in out.stderr


def test_race_of_one_lane_twice_is_refused(tmp_path: Path):
    out = _rat(tmp_path, "run", "--race", "claude,claude", "x", PATH=str(_fake_claude_env(tmp_path)["PATH"]))
    assert out.returncode == 2
    assert "different" in out.stderr


def test_race_report_uses_lane_names(tmp_path: Path, monkeypatch, capsys):
    from types import SimpleNamespace

    from rat import cli

    def outcome(lane: str, status: str):
        res = SimpleNamespace(agent_name="claude_code" if lane == "claude" else "ollama", exit_code=0, wall_seconds=1.0,
                              tokens=1, diff="", stderr="")
        return SimpleNamespace(task_id=f"rat-{lane}-abc123", result=res, verdict=SimpleNamespace(status=status,
                               unsupported_claims=[]), response_text="hi", raw_path=tmp_path / "raw.json",
                               worktree_path=None, worktree_branch=None)

    won = outcome("claude", "verified")
    engine = SimpleNamespace(execute_race=lambda *a, **k: ([won, outcome("ollama", "low")], won))
    monkeypatch.setattr(cli, "_missing_lanes", lambda lanes: [])
    args = SimpleNamespace(task=["x"], workdir=str(tmp_path), timeout=30.0, race="claude,ollama", agent=None,
                           local=False, model=None, no_worktree=False, keep_worktree=False)
    monkeypatch.setattr("sys.stdin", __import__("io").StringIO(""))
    assert cli.cmd_run(engine, args) == 0
    text = capsys.readouterr().out
    assert "claude_code" not in text and "['claude'" not in text
    assert "winner: claude" in text and "racing claude, ollama" in text


def _help(capsys, *argv: str) -> str:
    from rat import cli

    with pytest.raises(SystemExit):
        cli.main([*argv, "--help"])
    return capsys.readouterr().out


def test_help_pages_read_right(capsys):
    assert "%%" not in _help(capsys, "quota")
    router = _help(capsys, "router")
    assert "learned" in router and "saved" in router and "reset" in router.split("options:")[0]
    top = _help(capsys)
    assert any(ln.strip().startswith("job ") for ln in top.splitlines())


def test_quota_takes_a_percent_sign(tmp_path: Path, monkeypatch, capsys):
    from rat import cli

    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    assert cli.main(["quota", "claude", "80%", "45%"]) == 0
    assert "7d 80% · 5h 45%" in capsys.readouterr().out


@pytest.mark.parametrize("order, expect, wrong", [
    ("ollama", "ollama (Ollama)", "(Antigravity, Claude Code, Ollama)"),
    ("agy-cheap", "agy (Antigravity)", "Claude Code"),
])
def test_install_hint_names_what_rat_order_routes_to(tmp_path: Path, order: str, expect: str, wrong: str):
    hint = _rat(tmp_path, "status", RAT_ORDER=order).stdout.strip().splitlines()[-1]
    assert expect in hint, hint
    assert wrong not in hint


def test_codex_in_rat_order_is_reported_as_a_placeholder(tmp_path: Path, monkeypatch):
    from rat.config import load_config

    monkeypatch.setenv("RAT_ORDER", "codex,claude")
    cfg = load_config()
    assert cfg.default_order == ("claude",)
    assert any("codex" in w and "placeholder" in w for w in cfg.warnings)


@POSIX
def test_status_does_not_say_ready_twice(tmp_path: Path):
    out = subprocess.run([sys.executable, "-m", "rat", "status"], env=_fake_claude_env(tmp_path), cwd=str(tmp_path),
                         stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
    line = next(ln for ln in out.stdout.splitlines()[2:] if " claude " in ln)
    assert line.count("ready") == 1, line


def test_history_shows_lane_names_and_local_time(tmp_path: Path):
    import json

    state = tmp_path / "state"
    state.mkdir()
    row = {"task_id": "rat-claude-8f752e", "agent": "claude_code", "version": "2", "budget": {}, "tokens": 15,
           "seconds": 0.04, "verdict": "verified", "raw_log_paths": [], "timestamp": "2026-12-16T11:08:13.962311+00:00"}
    (state / "runlog.jsonl").write_text(json.dumps(row) + "\n")
    out = _rat(tmp_path, "history", TZ="UTC-7")  # POSIX TZ: seven hours east of UTC
    assert out.returncode == 0, out.stderr
    assert "claude_code" not in out.stdout and " claude " in out.stdout
    assert "2026-12-16 18:08" in out.stdout and "+00:00" not in out.stdout


def test_job_list_says_how_a_finished_job_ended(tmp_path: Path, monkeypatch, capsys):
    import json

    from rat import jobs

    d = tmp_path / "jobs"
    d.mkdir()
    for jid, code in (("aaaa1111", 3), ("bbbb2222", 0)):
        (d / f"{jid}.json").write_text(json.dumps({"id": jid, "command": "make test", "status": "done", "exit_code": code,
                                                    "log": str(d / f"{jid}.log"), "pid": 1}))
    monkeypatch.setenv("RAT_JOBS_DIR", str(d))
    assert jobs.main(["list"]) == 0
    out = capsys.readouterr().out
    failed = next(ln for ln in out.splitlines() if ln.startswith("aaaa1111"))
    assert "exit 3" in failed and "aaaa1111.log" in failed
    ok = next(ln for ln in out.splitlines() if ln.startswith("bbbb2222"))
    assert "exit 0" in ok


def test_job_help_is_help(capsys):
    from rat import jobs

    assert jobs.main(["--help"]) == 0
    assert "rat job run" in capsys.readouterr().out


def test_job_with_an_unwritable_state_folder_is_one_line(tmp_path: Path):
    blocker = tmp_path / "afile"
    blocker.write_text("")
    for verb in (["list"], ["run", "--", "echo", "hi"]):
        out = _rat(tmp_path, "job", *verb, RAT_STATE_DIR=str(blocker / "state"))
        assert out.returncode == 2, out.stdout
        assert "Traceback" not in out.stderr and "can't write the state folder" in out.stderr


def test_relative_state_dir_warning_names_the_variable_that_was_set(tmp_path: Path, monkeypatch):
    from rat.config import load_config

    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("RAT_STATE_DIR", raising=False)
    monkeypatch.setenv("WAKEUP_STATE_DIR", "relstate")
    w = " ".join(load_config().warnings)
    assert "WAKEUP_STATE_DIR='relstate'" in w and "RAT_STATE_DIR='relstate'" not in w


INSTALLER = ROOT / "tools" / "install_rat.sh"


def _install(tmp_path: Path, *args: str, cwd: Path | None = None, **extra: str) -> subprocess.CompletedProcess:
    env = {**os.environ, "HOME": str(tmp_path / "home"), **extra}
    (tmp_path / "home").mkdir(exist_ok=True)
    return subprocess.run(["sh", str(INSTALLER), *args], env=env, capture_output=True, text=True,
                          cwd=str(cwd or tmp_path), check=False)


@POSIX
@pytest.mark.parametrize("given, where", [("relbin", "work/relbin"), ("~/mybin", "home/mybin")])
def test_installer_bin_dir_is_made_absolute(tmp_path: Path, given: str, where: str):
    work = tmp_path / "work"
    work.mkdir()
    out = _install(tmp_path, cwd=work, RAT_BIN_DIR=given)
    assert out.returncode == 0, out.stderr
    target = tmp_path / where / "rat"
    assert target.is_file(), out.stdout
    assert not (work / "~").exists()
    assert f"installed: {target}" in out.stdout
    if "add to PATH" in out.stdout:
        assert f'export PATH="{target.parent}:' in out.stdout


@POSIX
def test_launcher_of_a_moved_checkout_says_what_to_do(tmp_path: Path):
    bin_dir = tmp_path / "bin"
    assert _install(tmp_path, RAT_BIN_DIR=str(bin_dir)).returncode == 0
    launcher = bin_dir / "rat"
    launcher.write_text(launcher.read_text().replace(str(ROOT), str(tmp_path / "gone")))
    out = subprocess.run([str(launcher), "status"], capture_output=True, text=True, check=False,
                         env={**os.environ, "HOME": str(tmp_path / "home")})
    assert out.returncode != 0
    assert "not found" not in out.stderr or "install_rat.sh" in out.stderr
    assert "install_rat.sh" in out.stderr and str(tmp_path / "gone") in out.stderr


@POSIX
def test_installer_uninstall_removes_only_its_launcher(tmp_path: Path):
    bin_dir = tmp_path / "bin"
    assert _install(tmp_path, RAT_BIN_DIR=str(bin_dir)).returncode == 0
    out = _install(tmp_path, "--uninstall", RAT_BIN_DIR=str(bin_dir))
    assert out.returncode == 0, out.stderr
    assert not (bin_dir / "rat").exists()
    assert "state" in out.stdout  # says what it left behind
    (bin_dir / "rat").write_text("#!/bin/sh\necho someone else's rat\n")
    out = _install(tmp_path, "--uninstall", RAT_BIN_DIR=str(bin_dir))
    assert out.returncode != 0 and (bin_dir / "rat").exists()


def _config_doc():
    import importlib.util

    spec = importlib.util.spec_from_file_location("gen_config_doc", ROOT / "tools" / "gen_config_doc.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.render()


def _doc_sections(text: str) -> dict[str, dict[str, str]]:
    """{section heading ('' for the first table): {variable: its description}}."""
    out: dict[str, dict[str, str]] = {}
    section = ""
    for ln in text.splitlines():
        if ln.startswith("## "):
            section = ln[3:].strip()
        elif ln.startswith("| `"):
            out.setdefault(section, {})[ln.split("`")[1]] = ln.split("|")[2].strip()
    return out


def test_config_doc_keeps_values_rat_sets_for_hooks_and_jobs_out_of_the_settings():
    secs = _doc_sections(_config_doc())
    settings = secs[""]
    for name in ("RAT_AGENT", "RAT_VERDICT", "RAT_HOOK_EVENT", "RAT_JOB_CHAT", "RAT_JOB_OWNER", "RAT_EMIT_EVENTS"):
        assert name not in settings, name
        assert any(name in rows and rows[name] for rows in secs.values()), name


def test_config_doc_describes_the_check_retry_and_claude_switches():
    settings = _doc_sections(_config_doc())[""]
    for name in ("RAT_FIX_CHECK", "RAT_ESCALATE_CHECK", "RAT_CLAUDE_HELPERS", "RAT_CLAUDE_MCP", "RAT_CLAUDE_USER",
                 "RAT_TURN_TOKEN_CAP", "RAT_MAX_MODEL_CALLS", "RAT_CONTEXT_POLICY", "RAT_CACHE_TTL_SECONDS"):
        assert len(settings[name]) > 10, name


def test_config_doc_does_not_promise_false_or_off_for_every_switch():
    head = _config_doc().split("| Variable")[0]
    assert "Switches are on unless set to `0`, `false`, `no` or `off`" not in head


@pytest.mark.parametrize("extra", [["--model", "opus"], ["--agent", "ollama"], ["--local"], ["--no-worktree"],
                                   ["--keep-worktree"]])
def test_race_refuses_options_it_would_ignore(tmp_path: Path, extra: list[str]):
    env_path = _fake_claude_env(tmp_path)["PATH"]
    out = _rat(tmp_path, "run", "--race", "claude,ollama", *extra, "x", PATH=env_path)
    assert out.returncode == 2
    assert extra[0] in out.stderr and "--race" in out.stderr


@POSIX
def test_run_records_why_its_lane_was_picked(tmp_path: Path):
    """`rat efficiency` listed every `rat run` call as 'no reason recorded'."""
    import json

    out = subprocess.run([sys.executable, "-m", "rat", "run", "explain the build"], env=_fake_claude_env(tmp_path),
                         cwd=str(tmp_path), stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stdout + out.stderr
    assert "(auto (" not in out.stdout  # "▸ claude (auto (ready))"
    row = json.loads((tmp_path / "state" / "runlog.jsonl").read_text().splitlines()[-1])
    assert row["route_reason"] and row["task_tier"]
    eff = _rat(tmp_path, "efficiency", PATH=_fake_claude_env(tmp_path)["PATH"]).stdout
    assert "no reason recorded" not in eff


def test_evolve_propose_without_ollama_fails(tmp_path: Path):
    out = _rat(tmp_path, "evolve", "--propose")
    assert out.returncode == 1
    assert "ollama" in out.stdout + out.stderr


def test_config_doc_says_chat_cap_does_not_raise_claude_or_ollama():
    assert "32000" in _doc_sections(_config_doc())[""]["RAT_CHAT_CAP"]


@POSIX
def test_run_outside_a_repo_says_the_folder_was_edited_directly(tmp_path: Path):
    folder = tmp_path / "plain"
    folder.mkdir()
    out = subprocess.run([sys.executable, "-m", "rat", "run", "add a file"], env=_fake_claude_env(tmp_path, FAKE_EDIT="1"),
                         cwd=str(folder), stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stdout + out.stderr
    assert (folder / "fake_edit.txt").exists()
    assert "not a git repo" in out.stdout and str(folder) in out.stdout


def test_quota_credits_says_when_they_are_used(tmp_path: Path, monkeypatch, capsys):
    from rat import cli

    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    assert cli.main(["quota", "credits", "1200"]) == 0
    assert "Antigravity" in capsys.readouterr().out


@POSIX
def test_run_stopped_by_timeout_says_so(tmp_path: Path):
    exe_env = _fake_claude_env(tmp_path)
    exe = Path(exe_env["PATH"].split(os.pathsep)[0]) / "claude"
    exe.write_text(exe.read_text().replace('if os.environ.get("FAKE_EDIT")', 'import time; time.sleep(20)\nif os.environ.get("FAKE_EDIT")'))
    out = subprocess.run([sys.executable, "-m", "rat", "run", "--timeout", "1", "slow task"], env=exe_env, cwd=str(tmp_path),
                         stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
    assert out.returncode == 1
    assert "--timeout" in out.stdout + out.stderr and "tok=None" not in out.stdout


def test_help_job_is_job_help(capsys):
    from rat import cli

    assert cli.main(["help", "job"]) == 0
    assert "rat job run" in capsys.readouterr().out
