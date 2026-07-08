"""Native macOS Terminal interactive shell over `WakeupEngine` (single-owner UI + concurrent sessions)."""
from __future__ import annotations

import asyncio
import os
import sys
from pathlib import Path

from rich.console import Console

from rat_core.commands import (
    SLASH_COMMANDS,
    CommandContext,
    _browse_folders,
    _build_completer,
    dispatch_command,
    pin_prompt_slices_async,
)
from rat_core.commands.dispatch import dispatch_command_async
from rat_core.commands.types import TURBO_MAX_STEPS
from rat_core.commands.cmd_env import guard_prompt
from rat_core.commands.cmd_session import note_session
from rat_core.engine import WakeupEngine
from rat_core.ui.prompter import PromptAction
from rat_core.ui.text import diff_stats
from rat_core.picker import inline_select, inline_select_async
from rat_core.runtime import ExecutionManager
from rat_core.session import SessionConfig, SessionManager, session_key
from rat_core.token_diet import build_repo_radar, detect_local_action
from rat_core.ui import (
    C_ACCENT,
    C_BRIGHT,
    C_MUTED,
    ShellEventView,
    TerminalPrompter,
    _cycle_mode,
    _diff_changed_files,
    _format_toolbar,
    _invalidate_toolbar_cache,
    _is_inside_project,
    _mode_badge,
    render_markdown_ansi,
    set_terminal_title,
)
from rat_core.worktree import capture_diff
from rat_core.style import BOLD, C_OK, C_WARN, RESET

__all__ = [
    "SLASH_COMMANDS",
    "_build_completer",
    "_cycle_mode",
    "_diff_changed_files",
    "_format_toolbar",
    "_invalidate_toolbar_cache",
    "_is_inside_project",
    "run_shell",
]


def _graceful_exit(ctx: CommandContext) -> int:
    sys.stdout.write(f"\r\033[K{RESET}\033[?25h")
    sys.stdout.flush()
    try:
        ctx.engine.store.save_state(ctx.sessions.state)
    except Exception:
        pass
    parts = ["state saved"]
    try:
        cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
        turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
        h = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
        parts.append(f"{h.turns}t")
        if h.tokens_exact:
            parts.append(f"{h.remaining_tokens // 1000}k/{h.token_cap // 1000}k")
    except Exception:
        pass
    try:
        nf, _, _ = diff_stats(capture_diff(ctx.cwd))
        if nf:
            parts.append(f"{nf} files modified")
    except Exception:
        pass
    set_terminal_title("")
    print(f"{C_MUTED}  ── bye ({' · '.join(parts)}) ──{RESET}\n")
    return 0


def _choose_startup_workspace(engine: WakeupEngine, sessions: SessionManager, initial_project: Path | None) -> bool:
    store = engine.store
    state = sessions.state
    if initial_project is not None and initial_project.is_dir():
        os.chdir(initial_project)
        store.record_project_visit(initial_project, state)
        return True
    if sys.stdin.isatty() and sys.stdout.isatty():
        cur = Path.cwd().resolve()
        saved = store.discover_projects(state)
        if _is_inside_project(cur, saved):
            store.record_project_visit(cur, state)
            return True
        items: list[tuple[str, str]] = [
            (str(cur), f"▸ Current folder: {cur.name}"),
            ("__BROWSE__", "+ Browse folders..."),
        ]
        for p in saved:
            if p != cur:
                n_chats = len(store.list_chats(p))
                c_tag = f" ({n_chats} chats)" if n_chats else ""
                items.append((str(p), f"  {p.name}{c_tag}"))
        picked, _ = inline_select("wakeup · choose workspace", items)
        if picked is None:
            return False
        if picked == "__BROWSE__":
            chosen = _browse_folders(cur)
            if chosen is None:
                return False
            picked = str(chosen)
        if Path(picked).is_dir():
            os.chdir(picked)
            store.record_project_visit(Path(picked), state)
    elif (Path.cwd() / ".git").exists():
        store.record_project_visit(Path.cwd(), state)
    return True


async def _assist_and_submit_async(ctx: CommandContext, prompt_text: str) -> None:
    """Human-assist pre-flight: local intercept, context-bloat handoff gate, and surgical scope pinning."""
    skey = session_key(ctx.cwd, ctx.chat_id)
    if (
        ctx.sessions.state.assist_mode
        and os.environ.get("WAKEUP_NO_ASSIST") != "1"
        and not ctx.runtime.is_running(skey)
    ):
        local_hit = detect_local_action(prompt_text)
        if local_hit is not None:
            local_cmd, desc = local_hit
            pick, _ = await inline_select_async(
                "▸ local assist (save ~25k tok)",
                [("local", desc), ("cloud", "Send to cloud agent anyway")],
            )
            if pick is None:
                return
            if pick == "local":
                ctx.engine.store.record_diet_savings(ctx.sessions.state, "local_intercept_saved_tokens", 25_000)
                res = dispatch_command(local_cmd, ctx)
                if res.inline_prompt:
                    _submit_prompt(ctx, res.inline_prompt)
                return

        cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
        turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
        health = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
        if health.level == "rot" and (
            skey not in ctx.dismissed_rot_chats or health.last_tokens >= int(health.token_cap * 0.95)
        ):
            opts: list[tuple[str, str]] = [
                ("trim", "Trim tool sludge in-place (/trim · 0 quota, keep this chat)"),
                ("rewind", "Rewind last bad turn (/rewind 1)"),
                ("plan", "Switch to read-only plan mode"),
                ("handoff", "Full /handoff to fresh chat"),
                ("send", "Send anyway in current chat"),
            ]
            pick_h, _ = await inline_select_async(
                f"! health {health.score}% ({health.syndrome}) — recover first?",
                opts,
            )
            if pick_h is None:
                return
            if pick_h == "trim":
                before_t, after_t = ctx.engine.trim_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
                ctx.dismissed_rot_chats.discard(skey)
                _invalidate_toolbar_cache()
                print(f"{C_OK}  ✓ trimmed ~{before_t // 1000}k -> ~{after_t} tok{RESET}")
            elif pick_h == "rewind":
                dispatch_command("/rewind 1", ctx)
                return
            elif pick_h == "plan":
                ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, cfg.model, "plan", cfg.effort))
                _invalidate_toolbar_cache()
                print(f"{C_WARN}  mode ▸ plan (read-only){RESET}")
            elif pick_h == "handoff":
                pkt = ctx.engine.run_handoff(ctx.cwd, ctx.chat_id, ctx.sessions.state, use_ollama=True)
                ctx.chat_id = pkt.new_chat_id
                ctx.dismissed_rot_chats.discard(skey)
                ctx.engine.store.record_diet_savings(
                    ctx.sessions.state,
                    "handoff_saved_tokens",
                    max(0, pkt.tokens_before - pkt.tokens_after),
                )
                _invalidate_toolbar_cache()
                ctx.view.enter_session(ctx.cwd, ctx.chat_id, print, show_recap=False)
                print(f"{C_OK}  ✓ compacted ~{pkt.tokens_before // 1000}k -> ~{pkt.tokens_after} tok{RESET}")
                print(render_markdown_ansi(pkt.summary))
            elif pick_h == "send":
                ctx.dismissed_rot_chats.add(skey)

    _submit_prompt(ctx, prompt_text, echo_user=True)


def _submit_prompt(
    ctx: CommandContext,
    prompt_text: str,
    *,
    echo_user: bool = False,
    bypass_diet: bool = False,
) -> None:
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    if echo_user:
        vis_p = prompt_text.split("\n[PINNED SCOPE:", 1)[0].strip()
        m_b = f"{_mode_badge(cfg.mode)} " if cfg.mode != "build" else ""
        print(f"\n{m_b}{C_ACCENT}{BOLD}❯{RESET} {C_BRIGHT}{BOLD}{vis_p}{RESET}")
    status, qmsg, attached = ctx.runtime.submit(
        ctx.cwd, ctx.chat_id, prompt_text, config=cfg, bypass_diet=bypass_diet
    )
    for fp, n_lines, trunc in attached:
        rel = str(fp.relative_to(ctx.cwd)) if fp.is_relative_to(ctx.cwd) else fp.name
        if fp.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}:
            sz_kb = max(1, fp.stat().st_size // 1024)
            print(f"  {C_ACCENT}+ attached image {rel}{RESET} {C_MUTED}({sz_kb} KB){RESET}")
        else:
            t_note = " (truncated)" if trunc else ""
            print(f"  {C_MUTED}+ attached {rel} ({n_lines} lines{t_note}){RESET}")
    if status == "started" and not bypass_diet and ctx.sessions.state.assist_mode and "@" not in prompt_text:
        _, radar_hits, _ = build_repo_radar(
            prompt_text,
            ctx.cwd,
            ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=3),
        )
        if radar_hits:
            labels = ", ".join(
                f"{h.rel_path}#{h.symbol}" if h.symbol else f"{h.rel_path}:{h.start_line}-{h.end_line}"
                for h in radar_hits
            )
            print(f"  {C_MUTED}⊹ radar ▸ {labels}{RESET}")
    if status == "queued" and qmsg is not None:
        qn = len(ctx.sessions.list_queue(ctx.cwd, ctx.chat_id))
        prev = qmsg.prompt.splitlines()[0][:56]
        print(f"  {C_WARN}⋯ queued #{qn}:{RESET} {prev}  {C_MUTED}(/queue rm {qn} to cancel){RESET}")
    _invalidate_toolbar_cache()


async def _run_interactive(ctx: CommandContext) -> int:
    prompter = TerminalPrompter(ctx.engine, ctx.sessions, ctx.runtime, ctx.view, _build_completer())
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)

    while True:
        skey_now = session_key(ctx.cwd, ctx.chat_id)
        turbo_on = ctx.sessions.state.turbo and ctx.turbo_streak < TURBO_MAX_STEPS
        auto_ask = ctx.view.pending_ask.get(skey_now) if turbo_on else None
        if skey_now in ctx.view.pending_allow:  # the turn was blocked: ask now instead of waiting for /allow
            ctx.view.pending_allow.discard(skey_now)
            action = PromptAction(kind="submit", text="/allow")
        elif auto_ask is not None and auto_ask.recommended is not None and auto_ask.options:
            ctx.turbo_streak += 1  # turbo: take the agent's recommended option instead of waiting
            ctx.view.pending_ask.pop(skey_now, None)
            pick = auto_ask.options[auto_ask.recommended]
            print(f"{C_WARN}  ⚡ turbo ▸ {pick}{RESET} {C_MUTED}({ctx.turbo_streak}/{TURBO_MAX_STEPS}){RESET}")
            action = PromptAction(kind="submit", text=pick)
        else:
            if ctx.sessions.state.turbo and ctx.turbo_streak >= TURBO_MAX_STEPS:
                print(f"{C_MUTED}  ⚡ turbo paused after {TURBO_MAX_STEPS} steps in a row; your call{RESET}")
            note_session(ctx)
            action = await prompter.prompt_once(ctx.cwd, ctx.chat_id)
            ctx.turbo_streak = 0  # a human prompt resets the hands-off budget
        ctx.view.drain_events(session_key(ctx.cwd, ctx.chat_id), print)

        if action.kind == "eof":
            wc = ctx.runtime.working_count()
            if wc > 0 and not ctx.confirm_exit:
                ctx.confirm_exit = True
                print(f"\n{C_WARN}  {wc} session(s) still working — press ^D again or /quit to stop & exit{RESET}")
                continue
            ctx.runtime.cancel_all()
            print()
            return _graceful_exit(ctx)

        ctx.confirm_exit = False
        key_line = {"switch": "/c", "last": "/-", "project": "/p", "agent": "/agent", "ref": "/ref"}.get(action.kind)
        if key_line:                    # ^O ^P ^A take the same route as typing the command
            await dispatch_command_async(key_line, ctx)
            continue
        if action.kind == "pin":
            await pin_prompt_slices_async(ctx, action.text, for_draft=True)
            continue
        if action.kind == "new":
            ctx.chat_id = ctx.engine.store.create_chat(ctx.cwd, ctx.sessions.state)
            _invalidate_toolbar_cache()
            ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
            continue
        if action.kind == "archive":
            dispatch_command("/archive", ctx)
            continue
        if action.kind == "clear":
            dispatch_command("/clear", ctx)
            continue

        line = action.text.strip()
        if not line:
            continue
        if not line.startswith(("/", "!")):  # an API key typed as a prompt never reaches the agent
            guarded = guard_prompt(ctx, line)
            if guarded is None:
                continue
            line = guarded

        res = await dispatch_command_async(line, ctx)
        if res.exit_code is not None:
            return _graceful_exit(ctx)
        if res.ready_prompt:
            _submit_prompt(ctx, res.ready_prompt, echo_user=True, bypass_diet=res.bypass_diet)
            continue
        if res.inline_prompt:
            await _assist_and_submit_async(ctx, res.inline_prompt)
            continue
        if res.handled:
            continue

        await _assist_and_submit_async(ctx, line)


def _run_noninteractive(ctx: CommandContext) -> int:
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        res = dispatch_command(line, ctx)
        if res.exit_code is not None:
            return _graceful_exit(ctx)
        if res.ready_prompt:
            _submit_prompt(ctx, res.ready_prompt, bypass_diet=res.bypass_diet)
        elif res.inline_prompt:
            _submit_prompt(ctx, res.inline_prompt, bypass_diet=res.bypass_diet)
        elif not res.handled:
            _submit_prompt(ctx, line)
    while ctx.runtime.working_count() > 0:
        ctx.view.drain_events(session_key(ctx.cwd, ctx.chat_id), print)
        import time
        time.sleep(0.05)
    ctx.view.drain_events(session_key(ctx.cwd, ctx.chat_id), print)
    return _graceful_exit(ctx)


def run_shell(engine: WakeupEngine, initial_project: Path | None = None) -> int:
    """Run native macOS Terminal interactive session over `WakeupEngine`."""
    console = Console()
    store = engine.store
    sessions = SessionManager(store)
    if not _choose_startup_workspace(engine, sessions, initial_project):
        return 0

    cwd = Path.cwd().resolve()
    chat_id = store.get_active_chat(cwd, sessions.state)
    runtime = ExecutionManager(engine, sessions)
    view = ShellEventView(engine, sessions, runtime)
    ctx = CommandContext(
        engine=engine,
        sessions=sessions,
        runtime=runtime,
        view=view,
        console=console,
        cwd=cwd,
        chat_id=chat_id,
    )

    if sys.stdin.isatty() and sys.stdout.isatty():
        return asyncio.run(_run_interactive(ctx))
    return _run_noninteractive(ctx)
