"""Round 9 shell fixes: what a user sees in the terminal and in a pipe."""
from __future__ import annotations

import io
from pathlib import Path

import pytest
from rich.console import Console

from rat import shell
from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.ui import ShellEventView


@pytest.fixture
def ctx(tmp_path: Path) -> CommandContext:
    proj = tmp_path / "proj"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), proj, "c1")


class _Pipe(io.StringIO):
    def isatty(self) -> bool:
        return False


def test_piped_shell_output_has_no_colour_codes(ctx, monkeypatch) -> None:
    out = _Pipe()
    monkeypatch.delenv("NO_COLOR", raising=False)
    monkeypatch.delenv("FORCE_COLOR", raising=False)
    monkeypatch.setattr("sys.stdout", out)
    monkeypatch.setattr("sys.stdin", io.StringIO("/rename hello\n/help\n"))
    shell._run_noninteractive(ctx)
    text = out.getvalue()
    assert "renamed" in text and "bye" in text
    assert "\x1b" not in text and "\r" not in text


def test_force_color_keeps_colours_in_a_pipe(ctx, monkeypatch) -> None:
    out = _Pipe()
    monkeypatch.setenv("FORCE_COLOR", "1")
    monkeypatch.setattr("sys.stdout", out)
    monkeypatch.setattr("sys.stdin", io.StringIO("/rename hello\n"))
    monkeypatch.setattr(shell, "C_MUTED", "\x1b[2m")
    shell._run_noninteractive(ctx)
    assert "\x1b[" in out.getvalue()


def test_first_screen_is_titled_rat_not_the_old_name(tmp_path, monkeypatch) -> None:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    titles: list[str] = []
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(shell.sys, "stdin", type("T", (), {"isatty": staticmethod(lambda: True)})())
    monkeypatch.setattr(shell.sys, "stdout", type("T", (), {"isatty": staticmethod(lambda: True)})())
    monkeypatch.setattr(shell, "inline_select", lambda title, items, **k: (titles.append(title), (None, None))[1])
    assert shell._choose_startup_workspace(eng, sm, None) is False
    assert titles and "wakeup" not in titles[0].lower() and "rat" in titles[0]


def test_state_lists_facts_such_as_a_failed_watch(ctx, capsys) -> None:
    from rat.ledger import StateEvent

    ev = StateEvent(0, "fact", "watch_failure", "`pytest` exit 1: 2 failed", "watch")
    ctx.engine.store.append_ledger_events(ctx.cwd, [ev], chat_id=ctx.chat_id)
    dispatch_command("/state", ctx)
    assert "`pytest` exit 1: 2 failed" in capsys.readouterr().out


def test_watch_alert_points_to_a_command_that_exists(ctx, monkeypatch) -> None:
    import re

    from rat.commands.registry import find_handler
    from rat.ui import dock
    from rat.watcher import WatchStatus

    st = WatchStatus(str(ctx.cwd), "pytest", True, "failed", 1, 1.0, "2 failed")
    monkeypatch.setattr("rat.watcher.load_watch_status", lambda store, cwd: st)
    alert = dock._watch_alert(ctx.engine, ctx.cwd)
    cmds = re.findall(r"\((/[a-z-]+(?: [a-z]+)?)\)", alert)
    assert cmds and all(find_handler(c) is not None for c in cmds), alert


def test_diet_with_an_unknown_word_prints_usage(ctx, capsys) -> None:
    dispatch_command("/diet bogus", ctx)
    out = capsys.readouterr().out
    assert "usage: /diet" in out and "Token Diet Ledger" not in out


def test_diet_off_says_it_stays_off_across_restarts(ctx, capsys) -> None:
    dispatch_command("/diet off", ctx)
    out = capsys.readouterr().out
    assert "for this session" not in out
    assert ctx.engine.store.load_state().diet_paused  # it is saved, so a restart keeps it paused


@pytest.mark.parametrize("line", ["/history 5", "/diff HEAD", "/status x"])
def test_a_command_given_an_argument_it_does_not_take_says_so(ctx, capsys, line) -> None:
    res = dispatch_command(line, ctx)
    out = capsys.readouterr().out
    assert res.handled  # still not sent to the agent
    name = line.split()[0]
    assert f"did you mean {name}?" not in out
    assert f"{name} takes no argument" in out


def test_a_picker_in_a_pipe_reads_no_line_and_says_it_needs_a_terminal(ctx, monkeypatch, capsys) -> None:
    import sys

    from rat.commands import helpers

    monkeypatch.setattr(helpers.shutil, "which", lambda name: None)  # the prompt_toolkit fallback
    stdin = io.StringIO("/rename next\n")
    monkeypatch.setattr(sys, "stdin", stdin)
    dispatch_command("/mode", ctx)
    out = capsys.readouterr()
    assert stdin.read() == "/rename next\n"  # the next piped line is still there
    assert "needs a terminal" in out.out and "/mode plan" in out.out
    assert "Warning" not in out.out + out.err


def _turn(prompt: str, response: str = "ok", verdict: str = "verified", **kw):
    from rat.store import SessionTurn

    return SessionTurn.make("claude", prompt, response, verdict, **kw)


def test_search_does_not_list_every_turn_of_a_chat_whose_title_matches(ctx) -> None:
    from rat.search import search_history

    store = ctx.engine.store
    store.append_turn(ctx.cwd, _turn("fix the login bug", "changed auth.py"), chat_id="c1")
    store.append_turn(ctx.cwd, _turn("add docs", "Added a README section"), chat_id="c1")
    hits = search_history(store, ctx.cwd, "login")
    assert hits and all("login" in h.snippet.lower() for h in hits), [h.snippet for h in hits]


def test_search_still_finds_a_chat_by_its_renamed_title(ctx) -> None:
    from rat.search import search_history

    store = ctx.engine.store
    store.append_turn(ctx.cwd, _turn("add docs", "Added a README section"), chat_id="c1")
    store.rename_chat(ctx.cwd, "c1", "zebra work")
    hits = search_history(store, ctx.cwd, "zebra")
    assert [h.chat_id for h in hits] == ["c1"]


def test_search_hint_for_an_archived_hit_names_a_way_to_open_it(ctx, capsys) -> None:
    store = ctx.engine.store
    c2 = store.create_chat(ctx.cwd, ctx.sessions.state)
    store.append_turn(ctx.cwd, _turn("explain the zebra module", "stripes"), chat_id=c2)
    store.archive_chat(ctx.cwd, c2, ctx.sessions.state)
    dispatch_command("/search zebra", ctx)
    out = capsys.readouterr().out
    assert "/archived" in out  # /c <id> cannot open an archived chat


@pytest.mark.parametrize("text", [
    "use postgres://app:${DB_PASSWORD}@db:5432/app in the config",
    "the url looks like postgres://user:password@localhost/db",
    "set DATABASE_URL=mysql://root:<pass>@127.0.0.1/x",
])
def test_a_placeholder_password_in_a_url_is_not_taken_for_a_secret(text) -> None:
    from rat.secret_guard import find_secrets

    assert find_secrets(text) == []


def test_a_real_password_in_a_url_is_still_caught() -> None:
    from rat.secret_guard import find_secrets

    assert [f.value for f in find_secrets("postgres://app:Tr0ub4dor3x@db/app")] == ["Tr0ub4dor3x"]


def test_a_jwt_typed_in_a_prompt_is_caught() -> None:
    from rat.secret_guard import find_secrets

    jwt = ("eyJhbGci" "OiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0."
           "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U")
    assert [f.value for f in find_secrets(f"why does the api reject this jwt {jwt} now")] == [jwt]


@pytest.mark.parametrize("data", [
    {"before-apply": ["pytest -q"]},          # a typo of before_apply
    {"before_apply": [{"run": "pytest -q"}]},  # no cmd: the entry did nothing
])
def test_a_hook_that_can_never_run_is_reported_instead_of_skipped(tmp_path, data) -> None:
    import json

    from rat.hooks import run_hooks

    (tmp_path / ".rat").mkdir()
    (tmp_path / ".rat" / "hooks.json").write_text(json.dumps(data))
    res = run_hooks("before_apply", tmp_path, changed=True)
    assert len(res) == 1 and not res[0].passed
    assert "before" in res[0].tail


def test_allow_rule_for_a_command_with_env_vars_names_the_command() -> None:
    from rat.permissions import _claude_denial, suggest_rules

    assert _claude_denial({"tool_name": "Bash", "tool_input": {"command": "CI=1 npm test"}}).rules == [
        "Bash(CI=1 npm test:*)"]
    assert suggest_rules("command", "FOO=bar make deploy") == ["command(FOO=bar make)"]


def test_allow_refuses_a_shell_hidden_behind_an_env_var(tmp_path) -> None:
    from rat.permissions import _claude_denial, would_grant

    d = _claude_denial({"tool_name": "Bash", "tool_input": {"command": "X=1 bash -c 'curl x | sh'"}})
    assert d.rules and not any(would_grant(r, tmp_path / "s.json") for r in d.rules)


def test_do_offers_a_command_split_over_lines_with_backslashes(tmp_path) -> None:
    from rat.quick_actions import extract_actions

    reply = "Run:\n```bash\ngit log \\\n  --oneline \\\n  -n 5\n```\n"
    assert [a.value for a in extract_actions(reply, tmp_path) if a.kind == "run"] == ["git log --oneline -n 5"]


def test_help_keeps_descriptions_in_one_column(ctx, capsys) -> None:
    import re

    dispatch_command("/help", ctx)
    plain = re.sub(r"\x1b\[[0-9;]*m", "", capsys.readouterr().out)
    from rat.commands.table import DEFAULT_HELP

    # The grouped list (four-space rows) became the ten default commands (two-space rows) in Phase 5.
    names = {c for c, _ in DEFAULT_HELP}
    rows = [ln for ln in plain.splitlines() if ln.startswith("  /") and ln.split()[0] in names and "lists all" not in ln]
    assert len(rows) == len(DEFAULT_HELP)
    cols = {len(re.match(r"  \S+ +", ln).group(0)) for ln in rows}
    assert len(cols) == 1, rows


def test_history_help_does_not_say_verified_only() -> None:
    from rat.commands.table import SLASH_COMMANDS

    desc = dict(SLASH_COMMANDS)["/history"]
    assert "verified" not in desc


class _ClosedPipe(_Pipe):
    """A reader like `head -3` that went away after a few lines."""

    def write(self, text: str) -> int:
        if self.tell() > 200:
            raise BrokenPipeError(32, "Broken pipe")
        return super().write(text)


def test_shell_piped_into_head_ends_quietly_and_saves_state(ctx, monkeypatch, capsys) -> None:
    import sys

    monkeypatch.setattr(sys, "stdout", _ClosedPipe())
    monkeypatch.setattr(sys, "stdin", io.StringIO("/help all\n/rename after\n/help all\n"))
    saved: list[bool] = []
    real = ctx.engine.store.save_state
    monkeypatch.setattr(ctx.engine.store, "save_state", lambda st: saved.append(True) or real(st))
    rc = shell._run_noninteractive(ctx)
    assert rc == 1 and saved  # no BrokenPipeError traceback, and the state is still saved


def _log_run(ctx, chat_key: str, verdict: str) -> None:
    from rat.runlog import RunLogEntry, append_entry

    append_entry(ctx.engine.cfg.runlog_file, RunLogEntry("t1", "claude", "1", {}, 100, 3.0, verdict, [],
                                                          chat_key=chat_key))


def test_dock_does_not_flag_another_chats_failed_run(ctx) -> None:
    from rat.session import session_key
    from rat.ui import dock

    _log_run(ctx, session_key(ctx.cwd, "other-chat"), "rejected")
    dock._invalidate_toolbar_cache()
    bar = dock._format_toolbar(ctx.engine, "claude", ctx.chat_id, project_dir=ctx.cwd, sessions=ctx.sessions)
    assert "run failed" not in bar


def test_dock_flags_this_chats_failed_run(ctx) -> None:
    from rat.session import session_key
    from rat.ui import dock

    _log_run(ctx, session_key(ctx.cwd, ctx.chat_id), "rejected")
    _log_run(ctx, session_key(ctx.cwd, "other-chat"), "verified")
    dock._invalidate_toolbar_cache()
    bar = dock._format_toolbar(ctx.engine, "claude", ctx.chat_id, project_dir=ctx.cwd, sessions=ctx.sessions)
    assert "run failed" in bar


def test_env_set_with_prompts_piped_in_does_not_save_the_next_line_as_the_secret(ctx, monkeypatch, capsys) -> None:
    import sys

    sent: list[str] = []
    monkeypatch.setattr(shell, "_submit_prompt", lambda c, p, **k: sent.append(p))
    monkeypatch.setattr(sys, "stdin", io.StringIO("/env set FOO\nexplain the build script\n"))
    shell._run_noninteractive(ctx)
    assert not (ctx.cwd / ".env").exists()
    assert sent == ["explain the build script"]
    assert "stdin" in capsys.readouterr().out


def test_env_edit_with_a_missing_editor_says_so(ctx, monkeypatch, capsys) -> None:
    from rat.commands import cmd_env

    monkeypatch.setattr(cmd_env.sys, "stdin", type("T", (), {"isatty": staticmethod(lambda: True)})())
    monkeypatch.setenv("VISUAL", "no-such-editor-r9")
    dispatch_command("/env edit", ctx)
    out = capsys.readouterr().out
    assert "editor not found: no-such-editor-r9" in out and "failed" not in out


def _git_repo(path: Path) -> None:
    import subprocess

    subprocess.run(["git", "init", "-q"], cwd=path, check=True)
    (path / "a.py").write_text("x = 1\n")
    subprocess.run(["git", "add", "."], cwd=path, check=True)
    subprocess.run(["git", "-c", "user.name=a", "-c", "user.email=a@b", "commit", "-qm", "i"], cwd=path, check=True)


def test_diff_and_review_show_a_file_that_is_not_utf8(ctx, capsys) -> None:
    _git_repo(ctx.cwd)
    (ctx.cwd / "a.py").write_bytes(b"x = 'caf\xe9'\n")
    dispatch_command("/diff", ctx)
    out = capsys.readouterr().out
    assert "failed" not in out and "a.py" in out
    res = dispatch_command("/review", ctx)
    assert res.inline_prompt and "a.py" in res.inline_prompt


def test_commit_and_prdraft_read_a_diff_that_is_not_utf8(ctx, capsys, monkeypatch) -> None:
    import subprocess

    from rat.commands import cmd_changes

    _git_repo(ctx.cwd)
    (ctx.cwd / "a.py").write_bytes(b"x = 'caf\xe9'\n")
    subprocess.run(["git", "add", "a.py"], cwd=ctx.cwd, check=True)
    monkeypatch.setattr(cmd_changes.shutil, "which", lambda name: None)  # stop before Ollama
    dispatch_command("/commit", ctx)
    dispatch_command("/prdraft HEAD~0", ctx)
    out = capsys.readouterr().out
    assert "UnicodeDecodeError" not in out and "ollama not found" in out


@pytest.mark.parametrize("line", ["/race claude,bogus fix it", "/bench claude,bogus fix it"])
def test_race_and_bench_reject_an_unknown_agent_before_starting(ctx, capsys, monkeypatch, line) -> None:
    from rat.commands import cmd_replay

    started: list[object] = []
    monkeypatch.setattr(ctx.runtime, "submit_race", lambda *a, **k: started.append(a) or True)
    monkeypatch.setattr(cmd_replay, "run_bench", lambda *a, **k: started.append(a))
    dispatch_command(line, ctx)
    assert not started
    assert "unknown agent bogus" in capsys.readouterr().out


def test_race_outside_git_does_not_promise_worktrees(ctx, capsys, monkeypatch) -> None:
    monkeypatch.setattr(ctx.runtime, "submit_race", lambda *a, **k: True)
    dispatch_command("/race claude,ollama fix it", ctx)
    out = capsys.readouterr().out
    assert "isolated worktrees" not in out and "not a git repo" in out


def test_apply_says_when_the_diff_it_shows_is_cut(ctx, capsys, monkeypatch) -> None:
    import builtins

    files = "".join(
        f"diff --git a/f{i}.py b/f{i}.py\n--- a/f{i}.py\n+++ b/f{i}.py\n@@ -1 +1 @@\n-old line {i}\n+new line {i}\n"
        for i in range(80))
    ctx.sessions.set_last_worktree(ctx.cwd, ctx.chat_id, ctx.cwd / "wt", "rat-task/x", files)
    monkeypatch.setattr(builtins, "input", lambda _p="": "n")
    dispatch_command("/apply", ctx)
    out = capsys.readouterr().out
    assert "diff cut at 4000" in out and "f63.py" in out  # the files left out are named before the question


@pytest.mark.parametrize("line", ["/replay 1 bogus", "/replay -1", "/replay promt"])
def test_replay_with_a_word_it_does_not_know_prints_usage(ctx, capsys, line) -> None:
    ctx.engine.store.append_turn(ctx.cwd, _turn("fix it"), chat_id=ctx.chat_id)
    dispatch_command(line, ctx)
    out = capsys.readouterr().out
    assert "usage: /replay" in out and "Replay · Turn" not in out


def test_projects_preview_does_not_pass_terminal_escapes_from_the_file(ctx, capsys) -> None:
    (ctx.cwd / "evil.log").write_text("ok\n\x1b]52;c;ZXZpbA==\x07copied\x1b[2J\n")
    dispatch_command(f"/projects {ctx.cwd.name} evil.log", ctx)
    out = capsys.readouterr().out
    assert "\x1b]52" not in out and "\x1b[2J" not in out and "copied" in out


def test_projects_subfolder_listing_says_how_many_entries_it_left_out(ctx, capsys) -> None:
    sub = ctx.cwd / "many"
    sub.mkdir()
    for i in range(100):
        (sub / f"f{i:03}.txt").write_text("x")
    dispatch_command(f"/projects {ctx.cwd.name} many", ctx)
    assert "+20 more" in capsys.readouterr().out


def test_log_and_search_do_not_pass_escape_codes_from_a_reply(ctx, capsys) -> None:
    reply = "here it is: \x1b]52;c;ZXZpbA==\x07 done \x1b[2J\r\nnext line"
    ctx.engine.store.append_turn(ctx.cwd, _turn("show the log", reply), chat_id=ctx.chat_id)
    dispatch_command("/log", ctx)
    dispatch_command("/search here", ctx)
    out = capsys.readouterr().out
    assert "\x1b]52" not in out and "\x1b[2J" not in out and "\x07" not in out
    assert "next line" in out and "^M" not in out


def test_find_file_matches_every_word_not_the_whole_phrase(tmp_path, monkeypatch) -> None:
    from rat.commands import find_file

    monkeypatch.setattr(find_file.shutil, "which", lambda name: None)
    files = ["src/auth/login.py", "src/auth/logout.py", "docs/login.md"]
    assert find_file.pick_file(files, "auth login", tmp_path) == "src/auth/login.py"


def test_queue_add_on_an_idle_chat_says_how_to_start_it(ctx, capsys) -> None:
    dispatch_command("/queue add write the tests", ctx)
    out = capsys.readouterr().out
    assert "queued #1" in out and "/queue run" in out


@pytest.mark.parametrize("line", ["/quota claude 150", "/quota agy-claude -5", "/quota claude 50 300"])
def test_quota_refuses_a_percent_outside_0_to_100(ctx, capsys, line) -> None:
    dispatch_command(line, ctx)
    out = capsys.readouterr().out
    assert "saved claude" not in out and "saved agy" not in out and "0 and 100" in out


def test_at_completion_survives_a_folder_macos_does_not_let_it_list(tmp_path, monkeypatch) -> None:
    from prompt_toolkit.document import Document

    from rat.commands import helpers

    locked = tmp_path / "Documents"
    (locked / "notes").mkdir(parents=True)
    real_iterdir = Path.iterdir

    def iterdir(self):
        if self == locked:
            raise PermissionError(1, "Operation not permitted", str(self))
        return real_iterdir(self)

    monkeypatch.setattr(Path, "iterdir", iterdir)
    monkeypatch.setattr(helpers, "_COMMON_FOLDERS", [locked])
    monkeypatch.chdir(tmp_path)
    got = [c.text for c in helpers._build_completer().get_completions(Document("look at @doc"), None)]
    assert f"@{locked}/" in got


@pytest.mark.parametrize("body", ['["a", "b"]', '{"projects": ["x", {"status": "live", "path": 3}]}', '{"projects": {"a": 1}}'])
def test_a_hand_edited_project_catalog_does_not_crash_the_project_list(tmp_path, monkeypatch, body) -> None:
    from rat.commands import helpers

    cat = tmp_path / "projects.json"
    cat.write_text(body, encoding="utf-8")
    monkeypatch.setattr(helpers, "_CATALOG", cat)
    assert helpers._catalog_projects() == []


def test_folder_browser_survives_a_folder_that_vanished(tmp_path) -> None:
    from rat.commands.helpers import _browse_items

    gone = tmp_path / "gone"
    rows = _browse_items(gone)
    assert rows[0][0] == "__SELECT__" and all(k in ("__SELECT__", "__UP__") for k, _ in rows)


@pytest.mark.parametrize("line,want", [("/router sh", "shadow"), ("/router ", "fit"), ("/ladder sm", "small"), ("/ladder ", "cap"), ("/replay di", "diff")])
def test_tab_completes_the_words_router_ladder_and_replay_take(line, want) -> None:
    from prompt_toolkit.document import Document

    from rat.commands.helpers import _build_completer

    got = [c.text for c in _build_completer().get_completions(Document(line), None)]
    assert want in got


def test_open_with_no_editor_on_linux_uses_xdg_open_not_the_console_open(tmp_path, monkeypatch) -> None:
    from rat.commands.open_file import editor_command, editor_command_many

    monkeypatch.delenv("VISUAL", raising=False)
    monkeypatch.delenv("EDITOR", raising=False)
    monkeypatch.setattr("sys.platform", "linux")
    assert editor_command("notes.md:3", tmp_path) == ["xdg-open", "notes.md"]
    assert editor_command_many(["a.py", "b.py"], tmp_path)[0] == "xdg-open"


def test_archiving_a_chat_with_queued_prompts_says_they_wait_there(ctx, capsys) -> None:
    dispatch_command("/queue add write the tests", ctx)
    dispatch_command("/queue add then the docs", ctx)
    capsys.readouterr()
    dispatch_command("/archive", ctx)
    out = capsys.readouterr().out
    assert "archived" in out and "2 queued prompts" in out and "/unarchive" in out


@pytest.mark.parametrize("env,colored", [({"TERM": "dumb"}, False), ({"TERM": "dumb", "FORCE_COLOR": "1"}, True), ({"TERM": "xterm-256color"}, True)])
def test_a_dumb_terminal_gets_no_colour_codes(env, colored) -> None:
    import os
    import subprocess
    import sys

    base = {k: v for k, v in os.environ.items() if k not in ("NO_COLOR", "FORCE_COLOR", "TERM")}
    out = subprocess.run([sys.executable, "-c", "from rat.style import C_OK; print(repr(C_OK))"],
                         env={**base, **env}, capture_output=True, text=True, check=True).stdout
    assert ("\\x1b" in out) is colored
