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
    pick_agent_or_setting_async,
    pick_and_switch_session_async,
    pick_project_async,
)
from rat_core.engine import WakeupEngine, classify_intent, diff_stats
from rat_core.picker import inline_select, inline_select_async
from rat_core.runtime import ExecutionManager
from rat_core.session import SessionConfig, SessionManager, session_key
from rat_core.token_diet import detect_local_action, scout_candidate_targets
from rat_core.ui import (
    ShellEventView,
    TerminalPrompter,
    _cycle_mode,
    _diff_changed_files,
    _format_toolbar,
    _invalidate_toolbar_cache,
    _is_inside_project,
)
from rat_core.worktree import capture_diff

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
    sys.stdout.write("\r\033[K\033[0m\033[?25h")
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
        parts.append(f"{h.remaining_tokens // 1000}k/{h.token_cap // 1000}k")
    except Exception:
        pass
    try:
        nf, _, _ = diff_stats(capture_diff(ctx.cwd))
        if nf:
            parts.append(f"{nf} files modified")
    except Exception:
        pass
    print(f"\033[2m  ── bye ({' · '.join(parts)}) ──\033[0m\n")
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
                "⚡ local assist (save ~25k tok)",
                [("local", desc), ("cloud", "Send to cloud agent anyway")],
            )
            if pick == "local":
                ctx.engine.store.record_diet_savings(ctx.sessions.state, "local_intercept_saved_tokens", 25_000)
                res = dispatch_command(local_cmd, ctx)
                if res.inline_prompt:
                    _submit_prompt(ctx, res.inline_prompt)
                return

        cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
        turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
        health = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
        if health.level == "rot":
            opts: list[tuple[str, str]] = [
                ("trim", "Trim tool sludge in-place (/trim · 0 quota, keep this chat)"),
                ("rewind", "Rewind last bad turn (/rewind 1)"),
                ("plan", "Switch to read-only plan mode"),
                ("handoff", "Full /handoff to fresh chat"),
                ("send", "Send anyway in current chat"),
            ]
            pick_h, _ = await inline_select_async(
                f"⚡ health {health.score}% ({health.syndrome}) — recover first?",
                opts,
            )
            if pick_h == "trim":
                before_t, after_t = ctx.engine.trim_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
                _invalidate_toolbar_cache()
                print(f"\033[32m  ✓ trimmed ~{before_t // 1000}k -> ~{after_t} tok\033[0m")
            elif pick_h == "rewind":
                dispatch_command("/rewind 1", ctx)
                return
            elif pick_h == "plan":
                ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, cfg.model, "plan", cfg.effort))
                _invalidate_toolbar_cache()
                print("\033[33m  mode ▸ plan (read-only)\033[0m")
            elif pick_h == "handoff":
                pkt = ctx.engine.run_handoff(ctx.cwd, ctx.chat_id, ctx.sessions.state, use_ollama=True)
                ctx.chat_id = pkt.new_chat_id
                ctx.engine.store.record_diet_savings(
                    ctx.sessions.state,
                    "handoff_saved_tokens",
                    max(0, pkt.tokens_before - pkt.tokens_after),
                )
                print(f"\033[32m  ✓ compacted ~{pkt.tokens_before // 1000}k -> ~{pkt.tokens_after} tok\033[0m")

        if classify_intent(prompt_text) == "repo" and "@" not in prompt_text:
            hits = scout_candidate_targets(prompt_text, ctx.cwd)
            if hits:
                top_refs = " ".join(f"@{h.rel_path}:{h.start_line}-{h.end_line}" for h in hits[:3])
                est_save = sum(h.est_saved_tokens for h in hits[:3])
                choices: list[tuple[str, str]] = [
                    ("all", f"Pin top {min(3, len(hits))} slice(s): {top_refs} (~{max(1, est_save // 1000)}k tok saved)"),
                ]
                for idx_h, h in enumerate(hits):
                    sym_s = f"#{h.symbol}" if h.symbol else ""
                    choices.append((f"one:{idx_h}", f"Pin @{h.rel_path}{sym_s} (L{h.start_line}-{h.end_line})"))
                choices.append(("raw", "Send raw prompt (let agent search)"))
                pick_s, _ = await inline_select_async("⚡ pin target slice", choices)
                if pick_s == "all":
                    ctx.engine.store.record_diet_savings(ctx.sessions.state, "slice_saved_tokens", est_save)
                    prompt_text = (
                        f"{prompt_text} {top_refs}\n"
                        "[PINNED SCOPE: Focus on attached slices first; skip broad repo search unless needed.]"
                    )
                elif pick_s and pick_s.startswith("one:"):
                    h = hits[int(pick_s.split(":", 1)[1])]
                    ctx.engine.store.record_diet_savings(ctx.sessions.state, "slice_saved_tokens", h.est_saved_tokens)
                    prompt_text = (
                        f"{prompt_text} @{h.rel_path}:{h.start_line}-{h.end_line}\n"
                        "[PINNED SCOPE: Focus on attached slice first; skip broad repo search unless needed.]"
                    )

    _submit_prompt(ctx, prompt_text)


def _submit_prompt(ctx: CommandContext, prompt_text: str) -> None:
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    status, qmsg, attached = ctx.runtime.submit(ctx.cwd, ctx.chat_id, prompt_text, config=cfg)
    for fp, n_lines, trunc in attached:
        rel = str(fp.relative_to(ctx.cwd)) if fp.is_relative_to(ctx.cwd) else fp.name
        if fp.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}:
            sz_kb = max(1, fp.stat().st_size // 1024)
            print(f"  \033[36m+ attached image {rel}\033[0m \033[2m({sz_kb} KB)\033[0m")
        else:
            t_note = " (truncated)" if trunc else ""
            print(f"  \033[2m+ attached {rel} ({n_lines} lines{t_note})\033[0m")
    if status == "queued" and qmsg is not None:
        qn = len(ctx.sessions.list_queue(ctx.cwd, ctx.chat_id))
        prev = qmsg.prompt.splitlines()[0][:56]
        print(f"  \033[33m⋯ queued #{qn}:\033[0m {prev}  \033[2m(/queue rm {qn} to cancel)\033[0m")
    _invalidate_toolbar_cache()


async def _run_interactive(ctx: CommandContext) -> int:
    prompter = TerminalPrompter(ctx.engine, ctx.sessions, ctx.runtime, ctx.view, _build_completer())
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)

    while True:
        action = await prompter.prompt_once(ctx.cwd, ctx.chat_id)
        ctx.view.drain_events(session_key(ctx.cwd, ctx.chat_id), print)

        if action.kind == "eof":
            wc = ctx.runtime.working_count()
            if wc > 0 and not ctx.confirm_exit:
                ctx.confirm_exit = True
                print(f"\n\033[33m  {wc} session(s) still working — press ^D again or /quit to stop & exit\033[0m")
                continue
            ctx.runtime.cancel_all()
            print()
            return _graceful_exit(ctx)

        ctx.confirm_exit = False
        if action.kind == "switch":
            await pick_and_switch_session_async(ctx)
            continue
        if action.kind == "project":
            await pick_project_async(ctx)
            continue
        if action.kind == "agent":
            await pick_agent_or_setting_async(ctx)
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

        if line in ("/c", "/chats", "/switch"):
            await pick_and_switch_session_async(ctx)
            continue
        if line in ("/p", "/project"):
            await pick_project_async(ctx)
            continue
        if line == "/agent":
            await pick_agent_or_setting_async(ctx)
            continue

        res = dispatch_command(line, ctx)
        if res.exit_code is not None:
            return _graceful_exit(ctx)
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
        if res.inline_prompt:
            _submit_prompt(ctx, res.inline_prompt)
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
