"""Comprehensive tests for new TUI & backend features in rat."""
from __future__ import annotations

import asyncio
import json
import queue
import threading
import time
from io import StringIO
from pathlib import Path

import pytest
from rich.console import Console

from rat.adapters.agy import summarize_tool_call_stats
from rat.adapters.base import AgentResult, emit_tool_hook, line_diff_counts, normalize_tool_verb
from rat.adapters.claude_code import ClaudeCodeAdapter, summarize_claude_tool_stats
from rat.commands import CommandContext, dispatch_command
from rat.commands.cmd_projects import is_blocked_secret_path
from rat.commands.registry import find_async_handler, find_handler
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.ledger import StateEvent
from rat.outcomes import RouteDecision, TurnOutcome
from rat.picker import fuzzy_match_score, rank_filtered_items
from rat.prompt_cache import load_project_instructions
from rat.runtime import ExecutionManager, ToolEvent, TurnStartedEvent
from rat.session import SessionManager
from rat.store import SessionTurn
from rat.style import C_FAINT, C_MUTED, C_RULE
from rat.ui import ShellEventView, dock
from rat.ui.blocks import format_live_tool_line, format_turn_footer
from rat.ui.theme import _ANSI_VIS_RE
from rat.verifier import VerificationReport


@pytest.fixture
def env_ctx(tmp_path: Path, monkeypatch) -> CommandContext:
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.delenv("WAKEUP_REPLY_STYLE", raising=False)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "default")


# ── Step 1 & 4: Greyed live tool transcript, verb normalization & card aliases ─


def test_verb_normalization_and_line_diff_counts() -> None:
    assert normalize_tool_verb("replace_file_content") == "edit"
    assert normalize_tool_verb("MultiEdit") == "edit"
    assert normalize_tool_verb("write_to_file") == "write"
    assert normalize_tool_verb("grep_search") == "search"
    assert normalize_tool_verb("read_file") == "read"
    assert normalize_tool_verb("run_command") == "run"
    assert normalize_tool_verb("Agent") == "delegate"

    ins, dels = line_diff_counts("a\nb\nc\n", "a\nx\ny\nc\n")
    assert (ins, dels) == (2, 1)

    v1, d1, i1, dl1 = summarize_claude_tool_stats(
        "Edit", {"file_path": "app.py", "old_string": "x = 1", "new_string": "x = 1\ny = 2"}, Path(".")
    )
    assert (v1, d1, i1, dl1) == ("edit", "app.py", 1, 0)

    v2, d2, i2, dl2 = summarize_tool_call_stats(
        "replace_file_content",
        {"tool_info": {"parameters": {"TargetFile": "/repo/foo.py", "TargetContent": "a\nb", "ReplacementContent": "a"}}},
        Path("/repo"),
    )
    assert (v2, d2, i2, dl2) == ("edit", "foo.py", 0, 1)


def test_emit_tool_hook_backward_compatible_and_greyed_live_lines() -> None:
    legacy_calls: list[tuple] = []

    def legacy_hook(step, verb, detail, tokens, exact, elapsed):
        legacy_calls.append((step, verb, detail, tokens, exact, elapsed))

    emit_tool_hook(legacy_hook, 1, "edit", "a.py", 10, True, 0.2, ins=3, dels=1)
    assert legacy_calls == [(1, "edit", "a.py", 10, True, 0.2)]

    line = format_live_tool_line(ToolEvent("k", 1, "edit", "src/app.py", 0, False, 0.1, ins=12, dels=3), 100)
    plain = _ANSI_VIS_RE.sub("", line)
    assert "✎ Editing src/app.py +12 -3" in plain
    assert C_MUTED in line or C_FAINT in line or C_RULE in line


def test_shell_event_view_closes_live_rail_before_reply(env_ctx: CommandContext, monkeypatch) -> None:
    monkeypatch.setenv("WAKEUP_LIVE_STEPS", "1")
    out: list[str] = []
    view = env_ctx.view
    from rat.session import session_key

    skey = session_key(env_ctx.cwd, env_ctx.chat_id)
    env_ctx.runtime.event_queue.put(
        TurnStartedEvent(skey, env_ctx.cwd, env_ctx.chat_id, "chat", "hi", "claude", "build", False)
    )
    env_ctx.runtime.event_queue.put(
        ToolEvent(skey, 1, "edit", "foo.py", 0, False, 0.1, ins=4, dels=1)
    )
    view.drain_events(skey, out.append)
    view._emit_block(skey, "All **done**.", True, out.append)
    joined = "\n".join(out)
    assert "✎ Editing foo.py +4 -1" in _ANSI_VIS_RE.sub("", joined)
    assert "╰─" in _ANSI_VIS_RE.sub("", joined)


def test_card_action_aliases_do_not_collide_with_agent(env_ctx: CommandContext) -> None:
    assert find_handler("/o") is not None
    assert find_handler("/d") is not None
    assert find_handler("/u") is not None
    assert find_handler("/ap") is not None
    assert find_handler("/a claude") is not None  # /agent keeps /a
    diff = "diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -1 +1,2 @@\n x = 1\n+y = 2\n"
    res = AgentResult(stdout="ok", stderr="", exit_code=0, diff=diff, agent_name="claude", tokens=2000, wall_seconds=1.2)
    out = TurnOutcome("t1", res, VerificationReport(status="verified"), env_ctx.cwd / "raw.json", "ok", worktree_path=env_ctx.cwd / "wt")
    footer = format_turn_footer(out, width=100)
    assert "/o" in footer and "/d" in footer and "/u" in footer and "/ap" in footer


# ── Step 3: Mid-turn stop & steer vs queue + Claude stream-json input ─────────


def test_execution_manager_live_steer_and_stop_and_steer(env_ctx: CommandContext, monkeypatch) -> None:
    rt = env_ctx.runtime
    from rat.session import session_key

    skey = session_key(env_ctx.cwd, env_ctx.chat_id)
    # 1) Live steer when the agent reads steer messages: the message goes to the turn's steer file
    steer_file = env_ctx.cwd / "turn.steer"
    started = threading.Event()
    release = threading.Event()

    def slow_run():
        started.set()
        release.wait(timeout=2.0)

    t = threading.Thread(target=slow_run, daemon=True)
    t.start()
    started.wait(timeout=1.0)
    from rat.runtime import _ActiveRun

    rt._runs[skey] = _ActiveRun(
        session_key=skey,
        project_dir=env_ctx.cwd,
        chat_id=env_ctx.chat_id,
        title="t",
        agent="claude",
        mode="build",
        cancel_event=threading.Event(),
        live_steer=True,
        steer_path=steer_file,
        thread=t,
    )
    assert rt.has_live_steer(skey) is True
    assert rt.steer(env_ctx.cwd, env_ctx.chat_id, "focus on tests") == "steered_live"
    assert steer_file.read_text(encoding="utf-8") == '"focus on tests"\n'
    release.set()
    t.join(timeout=1.0)
    rt._runs.pop(skey, None)

    # 2) Non-streaming lane: stop_and_steer cancels and submits immediately on same chat_id
    cancel_ev = threading.Event()
    rt._runs[skey] = _ActiveRun(
        session_key=skey,
        project_dir=env_ctx.cwd,
        chat_id=env_ctx.chat_id,
        title="t",
        agent="agy-claude",
        mode="build",
        cancel_event=cancel_ev,
        thread=None,
    )
    submitted: list[tuple[str, str]] = []
    monkeypatch.setattr(
        rt,
        "submit",
        lambda proj, cid, prompt, **_kw: submitted.append((cid, prompt)) or ("started", None, []),
    )
    res = rt.steer(env_ctx.cwd, env_ctx.chat_id, "use postgres instead")
    assert res == "stop_and_steer"
    assert cancel_ev.is_set()
    assert submitted == [(env_ctx.chat_id, "use postgres instead")]


def test_claude_stream_json_stdin_feeding(tmp_path: Path, monkeypatch) -> None:
    adp = ClaudeCodeAdapter()
    q: queue.Queue[str] = queue.Queue()
    q.put("also check edge cases")

    captured_cmd: list[str] = []
    stdin_buf = StringIO()

    class _FakeStdin:
        def __init__(self) -> None:
            self.closed = False

        def write(self, data: str) -> int:
            stdin_buf.write(data)
            return len(data)

        def flush(self) -> None:
            pass

        def close(self) -> None:
            self.closed = True

    class _FakeProc:
        def __init__(self) -> None:
            self.pid = 99999
            self.stdin = _FakeStdin()
            self.stderr = StringIO("")
            self.returncode: int | None = None

        @property
        def stdout(self):
            def _gen():
                yield json.dumps({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Working..."}}}) + "\n"
                deadline = time.monotonic() + 1.0
                while not q.empty() and time.monotonic() < deadline:
                    time.sleep(0.02)
                time.sleep(0.05)
                yield json.dumps({"type": "result", "subtype": "success", "result": "Done", "session_id": "s1"}) + "\n"
                self.returncode = 0

            return _gen()

        def poll(self):
            return self.returncode

        def wait(self, timeout=None):
            if self.returncode is None:
                self.returncode = 0
            return self.returncode

    def fake_popen(cmd, **_kw):
        captured_cmd.extend(cmd)
        return _FakeProc()

    monkeypatch.setattr("rat.adapters.claude_code.shutil.which", lambda _b: "/usr/bin/claude")
    monkeypatch.setattr(adp, "version", lambda: "1.0.0")
    monkeypatch.setattr("rat.adapters.claude_code.lifeline.popen", fake_popen)
    monkeypatch.setattr("rat.adapters.claude_code.lifeline.release", lambda _p: None)
    monkeypatch.setattr("rat.adapters.claude_code.capture_diff", lambda _w: "")

    from rat.adapters.base import Budget

    res = adp.run("initial prompt", tmp_path, Budget(10, 30, 4000), steer_queue=q)
    assert "--input-format" in captured_cmd and "stream-json" in captured_cmd
    lines = [json.loads(ln) for ln in stdin_buf.getvalue().splitlines() if ln.strip()]
    assert lines[0]["message"]["content"] == "initial prompt"
    assert any(ln["message"]["content"] == "also check edge cases" for ln in lines[1:])
    assert res.response_text == "Done"


def test_steer_and_queue_commands_and_shell_choice(env_ctx: CommandContext, monkeypatch, capsys) -> None:
    calls: list[tuple[str, str]] = []
    monkeypatch.setattr(
        env_ctx.runtime,
        "steer",
        lambda proj, cid, prompt, **_kw: calls.append(("steer", prompt)) or "stop_and_steer",
    )
    assert dispatch_command("/steer tighten validation", env_ctx).handled is True
    assert dispatch_command("/queue add follow up", env_ctx).handled is True
    assert len(env_ctx.sessions.list_queue(env_ctx.cwd, env_ctx.chat_id)) == 1
    assert dispatch_command("/queue steer pivot now", env_ctx).handled is True
    assert calls == [("steer", "tighten validation"), ("steer", "pivot now")]

    # Shell interactive prompt while active offers steer vs queue
    from rat import shell
    from rat.runtime import _ActiveRun
    from rat.session import session_key

    skey = session_key(env_ctx.cwd, env_ctx.chat_id)
    env_ctx.runtime._runs[skey] = _ActiveRun(skey, env_ctx.cwd, env_ctx.chat_id, "t", "claude", "build", threading.Event())

    async def pick_steer(_title, _opts, **_kw):
        return ("steer", "")

    monkeypatch.setattr(shell, "inline_select_async", pick_steer)
    asyncio.run(shell._assist_and_submit_async(env_ctx, "please redirect"))
    assert ("steer", "please redirect") in calls
    capsys.readouterr()


# ── Step 5: Consolidated /fix-chat & /chats + fuzzy matching ─────────────────


def test_fuzzy_match_ranking_and_consolidated_commands(env_ctx: CommandContext, capsys) -> None:
    assert fuzzy_match_score("fc", "/fix-chat health") is not None
    assert fuzzy_match_score("xyz", "/fix-chat health") is None
    ranked = rank_filtered_items("fch", [("a", "other", "other"), ("b", "fix-chat", "fix-chat")])
    assert ranked[0][0] == "b"

    assert find_async_handler("/fix-chat") is not None
    assert find_async_handler("/chats") is not None
    assert find_async_handler("/fix-chat trim") is None

    # /fix-chat subcommands work + backward-compatible aliases stay wired
    env_ctx.engine.store.append_turn(env_ctx.cwd, SessionTurn.make("claude", "p1", "r1", "verified", tokens=1000))
    assert dispatch_command("/fix-chat plan", env_ctx).handled is True
    assert env_ctx.sessions.get_config(env_ctx.cwd, env_ctx.chat_id).mode == "plan"
    assert dispatch_command("/fix-chat trim", env_ctx).handled is True
    assert dispatch_command("/fix-chat health", env_ctx).handled is True
    out = capsys.readouterr().out
    assert "trimmed in-place" in out

    # /chats list, archive, archived, recall, fuzzy switch
    c2 = env_ctx.engine.store.create_chat(env_ctx.cwd, env_ctx.sessions.state, title="auth refactor")
    assert dispatch_command("/chats auth rfc", env_ctx).handled is True
    assert env_ctx.chat_id == c2
    assert dispatch_command("/chats archive", env_ctx).handled is True
    assert env_ctx.chat_id != c2
    assert dispatch_command("/chats archived", env_ctx).handled is True
    assert "auth refactor" in capsys.readouterr().out
    assert dispatch_command("/chats recall auth", env_ctx).handled is True
    st = env_ctx.engine.store.get_session_state(env_ctx.cwd, chat_id=env_ctx.chat_id)
    assert f"archived:{c2}" in st.facts


# ── Step 6 & 7: Compact dock + unified project instructions injection ────────


def test_compact_1_row_dock_and_toggle(env_ctx: CommandContext, monkeypatch) -> None:
    import os

    monkeypatch.setattr(dock.shutil, "get_terminal_size", lambda *_a, **_k: os.terminal_size((140, 24)))
    monkeypatch.setattr(dock, "_cached_proc_count", lambda: 0)  # real ps count would add a row
    dock._invalidate_toolbar_cache()
    idle_bar = dock._format_toolbar(
        env_ctx.engine, "agy-claude", env_ctx.chat_id, project_dir=env_ctx.cwd,
        runtime=env_ctx.runtime, sessions=env_ctx.sessions,
    )
    # the compact dock is one line, with no rule above it
    assert len(idle_bar.split("\n")) == 1

    assert dispatch_command("/dock full", env_ctx).handled is True
    assert env_ctx.sessions.state.compact_dock is False
    full_bar = dock._format_toolbar(
        env_ctx.engine, "agy-claude", env_ctx.chat_id, project_dir=env_ctx.cwd,
        runtime=env_ctx.runtime, sessions=env_ctx.sessions,
    )
    # 1 rule line + 2 status rows when full dock enabled
    assert len(full_bar.split("\n")) == 3


def test_unified_project_instructions_and_ledger_across_adapters(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.delenv("WAKEUP_REPLY_STYLE", raising=False)
    assert load_project_instructions(tmp_path) == ""
    (tmp_path / "RAT.md").write_text("Always prefer strict types and small pure functions.\n", encoding="utf-8")
    loaded = load_project_instructions(tmp_path)
    assert "[PROJECT INSTRUCTIONS (RAT.md)]" in loaded

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    st = eng.store.load_state()
    eng.store.append_ledger_events(tmp_path, [StateEvent(1, "constraint", "c1", "Never break API", "user")], chat_id="c1")
    seen_prompts: list[tuple[str, str]] = []

    def fake_once(agent, prompt, **_kw):
        seen_prompts.append((agent, prompt))
        res = AgentResult(stdout="ok", stderr="", exit_code=0, diff="", agent_name=agent,
                          conversation_id="conv-1" if agent in ("claude", "agy-claude") else None)
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", "done")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    monkeypatch.setattr(eng, "choose_agent", lambda prompt="", preferred=None, **_kw: RouteDecision(preferred or "claude", "t", ()))

    # Turn 1 (fresh claude), Turn 2 (resumed claude with conv_id), Turn 3 (stateless ollama)
    eng.execute_chat_turn("hello", tmp_path, "c1", st, pinned_agent="claude", extract_state=False)
    eng.execute_chat_turn("next", tmp_path, "c1", st, pinned_agent="claude", extract_state=False)
    eng.execute_chat_turn("summarize", tmp_path, "c1", st, pinned_agent="ollama", extract_state=False, auto_escalate=False)

    assert len(seen_prompts) == 3
    # Turn 1 (fresh claude) and Turn 3 (stateless ollama) receive instructions and ledger;
    # Turn 2 (resumed claude, unchanged) omits redundant framing/instructions/ledger.
    for idx in (0, 2):
        ag, pr = seen_prompts[idx]
        assert "[PROJECT INSTRUCTIONS (RAT.md)]" in pr, f"{ag} missing project instructions"
        assert "Never break API" in pr, f"{ag} missing ledger constraint"
    assert "[PROJECT INSTRUCTIONS (RAT.md)]" not in seen_prompts[1][1]
    assert "Never break API" not in seen_prompts[1][1]


# ── Backlog Quick Wins: /projects & /brainstorm ──────────────────────────────


def test_projects_browser_blocks_secrets_and_traversal(env_ctx: CommandContext, tmp_path: Path, capsys) -> None:
    proj = tmp_path / "demo_proj"
    proj.mkdir()
    (proj / ".env").write_text("SECRET_KEY=supersecret\n", encoding="utf-8")
    (proj / ".env.local").write_text("TOKEN=abc\n", encoding="utf-8")
    (proj / ".env.example").write_text("SECRET_KEY=\n", encoding="utf-8")
    (proj / "app.py").write_text("line1 = 1\nline2 = 2\n", encoding="utf-8")
    (tmp_path / "outside.txt").write_text("TOP SECRET OUTSIDE\n", encoding="utf-8")
    (proj / "escape_link.txt").symlink_to(tmp_path / "outside.txt")
    env_ctx.engine.store.add_project(proj, env_ctx.sessions.state)

    assert is_blocked_secret_path(".env") is True
    assert is_blocked_secret_path(".env.example") is False
    assert is_blocked_secret_path("certs/private.pem") is True

    # Root directory listing filters out .env and .env.local
    dispatch_command("/projects demo_proj", env_ctx)
    listing = capsys.readouterr().out
    assert "app.py" in listing
    assert ".env.example" in listing
    assert "\n    .env\n" not in listing and ".env.local" not in listing

    # Reading .env or escaping path or symlinks is blocked
    dispatch_command("/projects demo_proj .env", env_ctx)
    assert "blocked" in capsys.readouterr().out.lower()
    dispatch_command("/projects demo_proj ../outside.txt", env_ctx)
    assert "escapes" in capsys.readouterr().out.lower()
    dispatch_command("/projects demo_proj escape_link.txt", env_ctx)
    assert "escapes" in capsys.readouterr().out.lower()

    # Safe files (.env.example and app.py) open cleanly read-only
    dispatch_command("/projects demo_proj app.py:1-2", env_ctx)
    preview = capsys.readouterr().out
    assert "line1 = 1" in preview and "line2 = 2" in preview


def test_brainstorm_isolated_subchat_back_and_promote(env_ctx: CommandContext, capsys) -> None:
    parent_id = env_ctx.chat_id
    env_ctx.engine.store.append_ledger_events(
        env_ctx.cwd, [StateEvent(1, "constraint", "p_rule", "Parent-only constraint", "user")], chat_id=parent_id
    )
    res = dispatch_command("/brainstorm explore actor model", env_ctx)
    assert res.handled and res.inline_prompt == "explore actor model"
    bid = env_ctx.chat_id
    assert bid != parent_id and bid.startswith("b-")
    assert env_ctx.sessions.get_config(env_ctx.cwd, bid).mode == "architect"

    from rat import subchat

    assert subchat.is_brainstorm(env_ctx.engine.store, env_ctx.cwd, bid) is True
    assert subchat.parent_of(env_ctx.engine.store, env_ctx.cwd, bid) is None  # no parent ledger leak
    assert subchat.profile_for(env_ctx.engine.store, env_ctx.cwd, bid).kind == "brainstorm"

    # Promote an idea back into the parent chat's ledger and return cleanly
    assert dispatch_command("/brainstorm promote Use event sourcing for audit", env_ctx).handled is True
    assert env_ctx.chat_id == parent_id
    pst = env_ctx.engine.store.get_session_state(env_ctx.cwd, chat_id=parent_id)
    assert "brainstorm:" in " ".join(pst.decisions.keys())
    capsys.readouterr()


def test_reload_restarts_while_busy_without_cancelling_and_keeps_original_argv(
    env_ctx: CommandContext, monkeypatch, capsys
) -> None:
    import os
    import sys

    execs: list[tuple] = []
    monkeypatch.setattr(os, "execv", lambda exe, argv: execs.append((exe, argv)))
    cancelled: list[bool] = []
    monkeypatch.setattr(env_ctx.runtime, "cancel_all", lambda *a, **k: cancelled.append(True))
    monkeypatch.setattr(env_ctx.runtime, "cancel_session", lambda *a, **k: cancelled.append(True))
    monkeypatch.setattr(env_ctx.runtime, "working_count", lambda: 1)

    dispatch_command("/reload", env_ctx)  # turns run in their own processes and carry on
    assert len(execs) == 1 and not cancelled
    assert execs[0][1][0] == sys.executable
    assert "1 turn(s) keep running" in capsys.readouterr().out

    execs.clear()
    dispatch_command("/reload force", env_ctx)  # nothing to force any more
    assert not execs
    assert "usage: /reload" in capsys.readouterr().out
