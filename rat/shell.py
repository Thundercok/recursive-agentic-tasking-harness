"""Native macOS Terminal interactive shell over `WakeupEngine` (single-owner UI + concurrent sessions)."""
from __future__ import annotations

import asyncio
import os
import re
import shutil
import sys
from pathlib import Path

from rich.console import Console

from rat.config import env_first
from rat.lanes import lane_name, quota_pool
from rat.log import warn
from rat.pastes import collapse
from rat.commands import (
    SLASH_COMMANDS,
    CommandContext,
    _browse_folders,
    _build_completer,
    dispatch_command,
)
from rat.commands.dispatch import dispatch_command_async
from rat.commands.cmd_env import guard_prompt
from rat.commands.cmd_session import note_session
from rat.commands.pickers import open_chat
from rat.engine import WakeupEngine
from rat.ui.prompter import PromptAction
from rat.ui.text import diff_stats
from rat.ui.theme import _fit
from rat.picker import inline_select, inline_select_async
from rat.claude_log import learned_push, refresh_in_background
from rat.next_action import NextAction, commit_files, commit_message, fix_prompt, read_next
from rat.order import parse_order
from rat.quota_screen import build_quota_report, clock_time
from rat.rules import Rule, RulesError, add_rule
from rat.runtime import ExecutionManager
from rat.session import SessionConfig, SessionManager, session_key
from rat.token_diet import build_repo_radar, detect_local_action
from rat.ui import (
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
from rat.worktree import capture_diff
from rat.style import BOLD, C_OK, C_WARN, RESET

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
    if sys.stdout.isatty():  # clear the prompt row and show the cursor; in a pipe this was a stray \r
        sys.stdout.write(f"\r\033[K{RESET}\033[?25h")
        sys.stdout.flush()
    try:
        ctx.engine.store.save_state(ctx.sessions.state)
    except Exception:
        warn("shell: exit-time state save failed")
    parts = ["parked" if ctx.parked else "state saved"]
    try:
        cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
        turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
        h = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
        parts.append(f"{h.turns}t")
        if h.tokens_exact:
            parts.append(f"{h.remaining_tokens // 1000}k/{h.token_cap // 1000}k")
    except Exception as exc:
        warn("rat.shell: %s", exc, once="rat.shell:82")
        pass
    try:
        nf, _, _ = diff_stats(capture_diff(ctx.cwd))
        if nf:
            parts.append(f"{nf} files modified")
    except Exception as exc:
        warn("rat.shell: %s", exc, once="rat.shell:88")
        pass
    try:
        from rat.watcher import get_watch_manager

        get_watch_manager().stop_all()
    except Exception:
        warn("shell: watcher stop_all failed")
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
        picked, _ = inline_select("rat · choose a project folder", items)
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
    """Human-assist pre-flight: mid-turn steer vs queue, local intercept, context-bloat handoff gate."""
    skey = session_key(ctx.cwd, ctx.chat_id)
    ordered = parse_order(prompt_text) is not None  # it goes on with this chat's request: nothing to ask about first
    if ordered and ctx.runtime.is_running(skey):
        _submit_prompt(ctx, prompt_text, echo_user=True)  # queued: steering it into the turn would only be text there
        return
    if ctx.runtime.is_running(skey):
        live = ctx.runtime.has_live_steer(skey)
        title = "agent is working — live steer or queue?" if live else "agent is working — stop & steer, or queue?"
        steer_lbl = (
            "Steer live (inject message into current run)"
            if live
            else "Stop & steer (cancel active run and resume this chat)"
        )
        pick_sq, _ = await inline_select_async(
            title,
            [
                ("steer", steer_lbl),
                ("queue", "Queue follow-up behind this turn"),
            ],
        )
        if pick_sq is None:
            ctx.sessions.set_draft(ctx.cwd, ctx.chat_id, prompt_text)
            return
        if pick_sq == "steer":
            _submit_steer(ctx, prompt_text, echo_user=True)
            return
        _submit_prompt(ctx, prompt_text, echo_user=True)
        return

    if (
        ctx.sessions.state.assist_mode
        and env_first("RAT_NO_ASSIST", "WAKEUP_NO_ASSIST") != "1"
        and not ordered
        and not ctx.runtime.is_running(skey)
    ):
        local_hit = detect_local_action(prompt_text) or learned_push(prompt_text, ctx.cwd, ctx.engine.cfg.state_dir)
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

        if not await _topic_shift_gate(ctx, prompt_text):
            return
        skey = session_key(ctx.cwd, ctx.chat_id)

    from dataclasses import replace as dc_replace
    from rat.budget_guard import (
        evaluate_chat_budget,
        load_chat_budget,
        resolve_downgrade_lane,
        save_chat_budget,
    )
    from rat.resource_policy import classify_task

    if not await _lane_gates(ctx, prompt_text, ordered):
        return

    cfg_now = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    b_eval = evaluate_chat_budget(
        ctx.engine.store,
        ctx.cwd,
        ctx.chat_id,
        engine=ctx.engine,
        lane=cfg_now.agent,
        model=cfg_now.model,
        task_tier=classify_task(prompt_text).tier,
    )
    bypass_budget = False
    if b_eval.blocked:
        print(
            f"{C_WARN}  ✕ budget circuit breaker: {b_eval.spent_tokens:,}/{b_eval.cap_tokens:,} tok "
            f"(use `/budget <N>k` or `/budget mode downgrade`){RESET}"
        )
        return
    if b_eval.prompt_needed and b_eval.cap_tokens is not None:
        dlane = resolve_downgrade_lane(ctx.engine, load_chat_budget(ctx.engine.store, ctx.cwd, ctx.chat_id).downgrade_lane)
        new_cap = int(b_eval.cap_tokens * 1.5)
        pick_b, _ = await inline_select_async(
            f"! budget {b_eval.pct_used:.0f}% ({b_eval.spent_tokens // 1000}k/{b_eval.cap_tokens // 1000}k) — how to proceed?",
            [
                ("downgrade", f"Downgrade this turn to {dlane} (saves quota)"),
                ("raise", f"Raise cap +50% (to {new_cap // 1000}k tok)"),
                ("once", "Send once anyway (bypass budget gate)"),
                ("cancel", "Cancel"),
            ],
        )
        if pick_b in (None, "cancel"):
            return
        if pick_b == "downgrade":
            _submit_prompt(ctx, prompt_text, echo_user=True, bypass_budget=True, agent_override=dlane)
            return
        if pick_b == "raise":
            cur_b = load_chat_budget(ctx.engine.store, ctx.cwd, ctx.chat_id)
            save_chat_budget(ctx.engine.store, ctx.cwd, ctx.chat_id, dc_replace(cur_b, cap_tokens=new_cap))
            _invalidate_toolbar_cache()
            print(f"{C_OK}  ✓ budget cap raised to {new_cap:,} tok{RESET}")
        elif pick_b == "once":
            bypass_budget = True

    _submit_prompt(ctx, prompt_text, echo_user=True, bypass_budget=bypass_budget)


async def _topic_shift_gate(ctx: CommandContext, prompt_text: str) -> bool:
    """Stop new topics from piling onto a large/warm or stale chat. False: handled (/sub) or cancelled."""
    from rat.context_controller import (
        CLAUDE_TTL_SECONDS,
        DEFAULT_TTL_SECONDS,
        IDLE_GATE_MIN_CTX,
        SHORT_FOLLOWUP_IDLE_GRACE_SECONDS,
        TOPIC_GATE_MIN_CTX,
        _fmt_idle,
        assess_topic_shift,
        idle_seconds_for_lane,
    )

    skey = session_key(ctx.cwd, ctx.chat_id)
    if skey in ctx.dismissed_topic_chats or ctx.sessions.is_topic_dismissed(ctx.cwd, ctx.chat_id):
        return True
    turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
    if len(turns) < 2:
        return True
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    health = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
    last_ctx = health.last_tokens
    lane = cfg.agent or (turns[-1].agent or "")
    idle_s = idle_seconds_for_lane(turns, lane)
    default_ttl = CLAUDE_TTL_SECONDS if "claude" in lane.lower() else DEFAULT_TTL_SECONDS
    try:
        ttl = max(0.0, float(os.environ.get("RAT_CACHE_TTL_SECONDS", str(default_ttl))))
    except ValueError:
        ttl = default_ttl

    is_idle = last_ctx >= IDLE_GATE_MIN_CTX and idle_s is not None and idle_s > ttl
    signal = assess_topic_shift(prompt_text, turns) if (last_ctx >= TOPIC_GATE_MIN_CTX or is_idle) else None
    is_topic_shift = bool(last_ctx >= TOPIC_GATE_MIN_CTX and signal and signal.shifted)
    is_short_followup = bool(signal and signal.reason == "short follow-up")
    if is_idle and not is_topic_shift and is_short_followup and idle_s <= max(ttl, SHORT_FOLLOWUP_IDLE_GRACE_SECONDS):
        is_idle = False
    if not (is_topic_shift or is_idle):
        return True

    ctx_note = f"{last_ctx // 1000}k ctx" if last_ctx >= 1000 else f"{len(turns)} turns"
    if is_idle and is_topic_shift:
        reason = f"new topic after {_fmt_idle(idle_s)} · {ctx_note}"
    elif is_idle:
        reason = f"old chat ({_fmt_idle(idle_s)}) · {ctx_note}"
    else:
        reason = f"new topic in warm chat · {ctx_note}"

    pick, _ = await inline_select_async(
        f"✂ {reason} — start fresh instead of piling on context?",
        [
            ("new", "Start fresh /new chat and send there (recommended)"),
            ("sub", "Run as /sub side-task (keeps this chat clean)"),
            ("stay", "Send in this chat anyway (don't ask again here)"),
            ("cancel", "Cancel (keep draft)"),
        ],
    )
    if pick in (None, "cancel"):
        ctx.sessions.set_draft(ctx.cwd, ctx.chat_id, prompt_text)
        return False
    if pick == "sub":
        dispatch_command(f"/sub {prompt_text}", ctx)
        return False
    if pick == "new":
        old_key = skey
        ctx.dismissed_rot_chats.discard(old_key)
        ctx.dismissed_topic_chats.discard(old_key)
        ctx.sessions.clear_topic_dismissal(ctx.cwd, ctx.chat_id)
        ctx.chat_id = ctx.engine.store.create_chat(ctx.cwd, ctx.sessions.state)
        _invalidate_toolbar_cache()
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print, show_recap=False)
        print(f"{C_OK}  ✓ switched to fresh chat {ctx.chat_id}{RESET}")
        return True
    ctx.dismissed_topic_chats.add(skey)
    ctx.sessions.dismiss_topic(ctx.cwd, ctx.chat_id)
    return True


async def _lane_drift_gate(ctx: CommandContext) -> bool:
    """Ask before sending when the pinned lane differs from the lane this chat last ran on. False: cancelled."""
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    if not cfg.agent:
        return True
    turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
    if not turns:
        return True
    last = turns[-1]
    last_agent = lane_name(str(getattr(last, "agent", "") or ""))
    if not last_agent or last_agent in ("handoff", "subchat") or last_agent == lane_name(cfg.agent):
        return True
    last_model = str(getattr(last, "model", "") or "")
    last_label = f"{last_agent} · {last_model}" if last_model else last_agent
    pin_label = f"{cfg.agent} · {cfg.model}" if cfg.model else cfg.agent
    pick, _ = await inline_select_async(
        f"⇄ chat last ran on {last_label}, but lane is pinned to {pin_label} — send on which?",
        [
            ("last", f"Switch back to {last_label} and send"),
            ("pinned", f"Send on {pin_label} (pinned)"),
            ("cancel", "Cancel"),
        ],
    )
    if pick in (None, "cancel"):
        return False
    if pick == "last":
        ctx.sessions.set_config(
            ctx.cwd,
            ctx.chat_id,
            SessionConfig(last_agent, last_model or None, cfg.mode, cfg.effort),
        )
        _invalidate_toolbar_cache()
        print(f"{C_ACCENT}  lane ▸ {last_label}{RESET}")
    return True


async def _lane_gates(ctx: CommandContext, prompt_text: str, ordered: bool) -> bool:
    """The questions about the lane a message goes to. False: cancelled."""
    running = ctx.runtime.is_running(session_key(ctx.cwd, ctx.chat_id))
    if not ordered and not running and not await _lane_drift_gate(ctx):
        return False
    return await _out_of_quota_gate(ctx, prompt_text)


async def _out_of_quota_gate(ctx: CommandContext, prompt_text: str) -> bool:
    """Ask before sending to Claude while its usage limit is empty: it would only refuse. False: cancelled.

    Only a chat pinned to Claude needs this. Routing passes over an empty lane by itself, and Antigravity's readings are
    estimates and its lanes go on with credits."""
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    if quota_pool(cfg.agent, cfg.model) != "claude":
        return True
    skey = session_key(ctx.cwd, ctx.chat_id)
    engine = ctx.engine
    claude = next(q for q in build_quota_report(engine.store, engine.cfg) if q.pool == "claude")
    if claude.status != "blocked":
        ctx.dismissed_quota_chats.discard(skey)
        return True
    last = engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
    if skey in ctx.dismissed_quota_chats and not (last and last[-1].refused):
        return True

    ready = {r.name for r in engine.probe_runtimes() if r.available and r.healthy}
    other = next((n for n in engine.cfg.default_order if n in ready and quota_pool(n) not in (None, "claude")), None)
    items = [("cancel", "Keep the text, send nothing"), ("anyway", "Send to Claude anyway")]
    if other:
        items.insert(0, ("switch", f"Switch this chat to {other} and send"))
    back = f" · back at {clock_time(claude.recover_in)}" if claude.recover_in is not None else ""
    pick, _ = await inline_select_async(f"! Claude is out of turns{back}", items)
    if pick == "switch" and other:
        # No model: the old one belongs to Claude Code, and another lane stops at once on a name it does not know.
        ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(other, None, cfg.mode, cfg.effort))
        _invalidate_toolbar_cache()
        print(f"{C_ACCENT}  lane ▸ {other}{RESET}")
        return True
    if pick == "anyway":
        ctx.dismissed_quota_chats.add(skey)
        return True
    ctx.sessions.set_draft(ctx.cwd, ctx.chat_id, prompt_text)
    return False


def _submit_steer(
    ctx: CommandContext,
    prompt_text: str,
    *,
    echo_user: bool = False,
    bypass_diet: bool = False,
) -> None:
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    if echo_user:
        vis_p = collapse(prompt_text.split("\n[PINNED SCOPE:", 1)[0]).strip()
        m_b = f"{_mode_badge(cfg.mode)} " if cfg.mode != "build" else ""
        print(f"\n{m_b}{C_ACCENT}{BOLD}↪{RESET} {C_BRIGHT}{BOLD}{vis_p}{RESET}")
    outcome = ctx.runtime.steer(ctx.cwd, ctx.chat_id, prompt_text, config=cfg, bypass_diet=bypass_diet)
    if outcome == "steered_live":
        print(f"  {C_ACCENT}↪ steered live into active run{RESET}")
    elif outcome == "stop_and_steer":
        print(f"  {C_WARN}↪ stopped active run & steering same chat{RESET}")
    _invalidate_toolbar_cache()


def _print_radar_hint_later(ctx: CommandContext, prompt_text: str) -> None:
    """The "⊹ radar ▸" hint is only a display line (the turn builds its own radar), and finding it takes ~100 ms
    (about a second on the first prompt), so it is found off the prompt thread: the next prompt is ready at once
    and the line prints above it (the prompt runs under patch_stdout)."""
    import threading

    cwd, chat_id, store = ctx.cwd, ctx.chat_id, ctx.engine.store

    def _work() -> None:
        try:
            _, hits, _ = build_repo_radar(prompt_text, cwd, store.load_turns(cwd, chat_id=chat_id, limit=3))
            if hits:
                labels = ", ".join(
                    f"{h.rel_path}#{h.symbol}" if h.symbol else f"{h.rel_path}:{h.start_line}-{h.end_line}" for h in hits
                )
                print(f"  {C_MUTED}⊹ radar ▸ {labels}{RESET}")
        except Exception:
            warn("shell: radar hint failed")

    threading.Thread(target=_work, name="rat-radar-hint", daemon=True).start()


def _submit_prompt(
    ctx: CommandContext,
    prompt_text: str,
    *,
    echo_user: bool = False,
    bypass_diet: bool = False,
    bypass_budget: bool = False,
    agent_override: str | None = None,
) -> None:
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    if agent_override:
        cfg = SessionConfig(agent_override, None, cfg.mode, cfg.effort)
    # no echo of the prompt here: the typed line stays on screen and the turn marker repeats it
    status, qmsg, attached = ctx.runtime.submit(
        ctx.cwd,
        ctx.chat_id,
        prompt_text,
        config=cfg,
        bypass_diet=bypass_diet,
        bypass_budget=bypass_budget,
    )
    for fp, n_lines, trunc in attached:
        rel = str(fp.relative_to(ctx.cwd)) if fp.is_relative_to(ctx.cwd) else fp.name
        if fp.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}:
            from rat.image_info import image_size

            sz_kb = max(1, fp.stat().st_size // 1024)
            info = image_size(fp)
            dims = f"{info[0]} {info[1]}×{info[2]} · " if info else ""
            print(f"  {C_ACCENT}+ attached image {rel}{RESET} {C_MUTED}({dims}{sz_kb} KB){RESET}")
            pmode = os.environ.get("RAT_IMG_PREVIEW", "1").strip().lower()
            if pmode != "0":
                from rat.image_info import best_preview

                ts = shutil.get_terminal_size((100, 24))
                pv = best_preview(
                    fp,
                    pmode if pmode in ("mono", "half") else "auto",
                    max_cols=min(80, max(16, ts.columns - 6)),
                    max_rows=min(24, max(12, ts.lines - 8)),
                )
                if pv.startswith(("\x1b_G", "\x1b]1337")):
                    print("    " + pv)
                    pv = ""
                if pv:
                    print("\n".join("    " + ln for ln in pv.split("\n")))
        else:
            t_note = " (truncated)" if trunc else ""
            print(f"  {C_MUTED}+ attached {rel} ({n_lines} lines{t_note}){RESET}")
    if "@" in prompt_text and not bypass_diet:
        from rat.token_diet_surgical import unattached_refs

        for ref, why in unattached_refs(prompt_text, ctx.cwd, attached):
            print(f"  {C_WARN}! @{ref} {why}{RESET}")
    if status == "started" and not bypass_diet and ctx.sessions.state.assist_mode and "@" not in prompt_text:
        _print_radar_hint_later(ctx, prompt_text)
    if status == "queued" and qmsg is not None:
        qn = len(ctx.sessions.list_queue(ctx.cwd, ctx.chat_id))
        prev = collapse(qmsg.prompt).splitlines()[0][:56]
        other = ctx.runtime.waiting_for(ctx.cwd, ctx.chat_id)
        hint = f"/queue rm {qn} · /queue steer <txt> · /steer"
        if other:
            hint = f"starts when '{other[:32]}' is done with this repo · /bg <prompt> runs beside it"
        print(f"  {C_WARN}⋯ queued #{qn}:{RESET} {prev}  {C_MUTED}({hint}){RESET}")
    _invalidate_toolbar_cache()


async def _stale_launch_check(ctx: CommandContext) -> None:
    """On interactive launch, offer a fresh /new chat when resuming a large idle chat."""
    if not ctx.sessions.state.assist_mode or env_first("RAT_NO_ASSIST", "WAKEUP_NO_ASSIST") == "1":
        return
    from rat.context_controller import (
        CLAUDE_TTL_SECONDS,
        DEFAULT_TTL_SECONDS,
        IDLE_GATE_MIN_CTX,
        _fmt_idle,
        idle_seconds_for_lane,
    )

    skey = session_key(ctx.cwd, ctx.chat_id)
    if skey in ctx.dismissed_topic_chats or ctx.sessions.is_topic_dismissed(ctx.cwd, ctx.chat_id):
        return
    turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
    if len(turns) < 2:
        return
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    health = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
    if health.last_tokens < IDLE_GATE_MIN_CTX:
        return
    lane = cfg.agent or (turns[-1].agent or "")
    idle_s = idle_seconds_for_lane(turns, lane)
    default_ttl = CLAUDE_TTL_SECONDS if "claude" in lane.lower() else DEFAULT_TTL_SECONDS
    try:
        ttl = max(0.0, float(os.environ.get("RAT_CACHE_TTL_SECONDS", str(default_ttl))))
    except ValueError:
        ttl = default_ttl
    if idle_s is None or idle_s <= ttl:
        return
    pick, _ = await inline_select_async(
        f"✂ resumed old chat ({_fmt_idle(idle_s)} · {health.last_tokens // 1000}k ctx) — start fresh?",
        [
            ("new", "Start fresh /new chat (recommended)"),
            ("stay", "Continue in this chat"),
        ],
    )
    if pick == "new":
        ctx.dismissed_rot_chats.discard(skey)
        ctx.dismissed_topic_chats.discard(skey)
        ctx.sessions.clear_topic_dismissal(ctx.cwd, ctx.chat_id)
        ctx.chat_id = ctx.engine.store.create_chat(ctx.cwd, ctx.sessions.state)
        _invalidate_toolbar_cache()
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print, show_recap=False)
        print(f"{C_OK}  ✓ switched to fresh chat {ctx.chat_id}{RESET}")
    else:
        ctx.dismissed_topic_chats.add(skey)
        ctx.sessions.dismiss_topic(ctx.cwd, ctx.chat_id)


async def _offer_rule(ctx: CommandContext, skey: str) -> None:
    """A rule made from the user's last correction: keep it for the project? One key, no agent."""
    row = ctx.view.pending_rules.pop(skey, None)
    if row is None:
        return
    rule = Rule(**row)
    pick, _ = await inline_select_async(
        "▸ keep this correction as a project rule?",
        [("keep", f"Keep: {rule.message} ({rule.kind} {rule.match} in {rule.files})"), ("skip", "Just this once")],
        number_shortcuts=True,
    )
    if pick != "keep":
        return
    try:
        add_rule(ctx.cwd, rule)
    except (RulesError, OSError) as exc:
        print(f"{C_WARN}  rule not saved: {exc}{RESET}")
        return
    print(f"{C_OK}  ✓ rule saved in .rat/rules.json{RESET}")


async def _do_next(ctx: CommandContext, shown: NextAction) -> None:
    """Enter on the grey line. The state is read once more: the line may be some seconds old."""
    store = ctx.engine.store
    now = await asyncio.to_thread(read_next, store, ctx.sessions, ctx.cwd, ctx.chat_id, ctx.runtime.is_running)
    if now != shown:
        print(f"{C_MUTED}  something changed since that line, so nothing was done{RESET}")
    elif shown.kind == "fix":
        await _assist_and_submit_async(ctx, await asyncio.to_thread(fix_prompt, store, ctx.cwd))
    elif shown.kind == "jump":
        open_chat(ctx, Path(shown.project), shown.chat_id)
    elif shown.kind == "commit":
        title = store.get_chat_title(ctx.cwd, ctx.chat_id)
        message = commit_message(store.load_turns(ctx.cwd, chat_id=ctx.chat_id), title)
        done, said = await asyncio.to_thread(commit_files, ctx.cwd, shown.files, message)
        _invalidate_toolbar_cache()
        if done:
            n = len(shown.files)
            print(_fit(f"{C_OK}  ✓ committed {n} file{'' if n == 1 else 's'}{RESET} {C_MUTED}· {said}{RESET}",
                       shutil.get_terminal_size((100, 24)).columns - 1))
        else:
            print(f"{C_WARN}  not committed: {said}{RESET}")


async def _run_interactive(ctx: CommandContext) -> int:
    if os.environ.get("RAT_PREWARM", "").strip().lower() in ("1", "true", "yes", "on"):
        from rat.adapters.ollama import prewarm_ollama_async
        from rat.token_diet_radar import prewarm_radar_index

        prewarm_ollama_async(ctx.engine.cfg.local_model)
        prewarm_radar_index(ctx.cwd)
    prompter = TerminalPrompter(ctx.engine, ctx.sessions, ctx.runtime, ctx.view, _build_completer())
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    from rat.park import restore_parked_on_launch

    restore_parked_on_launch(ctx.engine.cfg.state_dir, ctx.sessions, emit=print)
    await _stale_launch_check(ctx)
    refresh_in_background(ctx.engine.cfg.state_dir)

    while True:
        skey_now = session_key(ctx.cwd, ctx.chat_id)
        if skey_now in ctx.view.pending_allow:  # the turn was blocked: ask now instead of waiting for /allow
            ctx.view.pending_allow.discard(skey_now)
            action = PromptAction(kind="submit", text="/allow")
        else:
            await _offer_rule(ctx, skey_now)
            note_session(ctx)
            ctx.runtime.start_job_delivery()
            action = await prompter.prompt_once(ctx.cwd, ctx.chat_id)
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
        key_line = {"switch": "/c", "last": "/-"}.get(action.kind)
        if key_line:                    # ^O and Ctrl-^ take the same route as typing the command
            await dispatch_command_async(key_line, ctx)
            continue
        if action.kind == "clear":
            dispatch_command("/clear", ctx)
            continue
        if action.next is not None:
            await _do_next(ctx, action.next)
            continue

        line = action.text.strip()
        if not line:
            continue
        if line.lower() == "stay here" and (
            (ctx.view.pending_ask.get(skey_now) is None or ctx.view.pending_ask[skey_now].question.startswith("Topic shifted mid-chat"))
            and skey_now in getattr(ctx.view, "topic_shift_prompted", {})
        ):
            ctx.view.pending_ask.pop(skey_now, None)
            ctx.dismissed_topic_chats.add(skey_now)
            ctx.sessions.dismiss_topic(ctx.cwd, ctx.chat_id)
            print(f"{C_OK}  ✓ muted topic-shift prompts for this chat{RESET}")
            continue
        guarded = _guard_line(ctx, line)  # an API key typed as a prompt never reaches the agent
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


def _guard_line(ctx: CommandContext, line: str, ask=input) -> str | None:
    """guard_prompt for every typed line that can reach the agent: plain prompts, a command's prompt text
    (/plan, /brainstorm ...) and a prompt that starts with a path. `!` runs locally and /env saves keys."""
    if line.startswith("!") or line.split(maxsplit=1)[0].lower() == "/env":
        return line
    return guard_prompt(ctx, line, ask=ask)


def _no_from_stdin(question: str = "") -> str:
    """input() while prompts come from stdin: the next line is a prompt, not an answer, so answer no."""
    print(f"{question}{C_MUTED}n  (prompts come from stdin, so questions are answered no){RESET}")
    return ""


_ANSI_RE = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|_[^\x1b]*\x1b\\|[@-Z\\-_])")


class _PlainStream:
    """stdout for a pipe or a file: the same text without colour and cursor codes (`rat | cat` showed ^[[97m)."""

    def __init__(self, stream) -> None:
        self._stream = stream

    def write(self, text: str) -> int:
        self._stream.write(_ANSI_RE.sub("", text))
        return len(text)

    def __getattr__(self, name: str):
        return getattr(self._stream, name)


def _wants_plain_output() -> bool:
    if os.environ.get("FORCE_COLOR"):
        return False
    try:
        return not sys.stdout.isatty()
    except (AttributeError, ValueError):
        return True


def _run_noninteractive(ctx: CommandContext) -> int:
    import builtins

    from rat.commands import cmd_env

    real_input, real_getpass = builtins.input, cmd_env.getpass
    real_stdout = sys.stdout
    builtins.input = _no_from_stdin  # /rewind, /undo, /allow ... asked here and took the next prompt as the answer
    cmd_env.getpass = _no_from_stdin  # /env set KEY saved the next piped prompt as the secret
    if _wants_plain_output():
        sys.stdout = _PlainStream(real_stdout)
    try:
        return _run_noninteractive_lines(ctx)
    except BrokenPipeError:
        # `rat < prompts.txt | head`: the reader left. This printed a traceback, and the state went unsaved.
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
        ctx.runtime.cancel_all()
        _graceful_exit(ctx)
        return 1
    finally:
        builtins.input, cmd_env.getpass = real_input, real_getpass
        if sys.stdout is not real_stdout:
            if not isinstance(sys.stdout, _PlainStream):
                sys.stdout.close()
            sys.stdout = real_stdout


def _run_noninteractive_lines(ctx: CommandContext) -> int:
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        line = _guard_line(ctx, line, ask=lambda _p: "n")  # stdin is the prompt stream: never read an answer
        if line is None:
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
    runtime = ExecutionManager(engine, sessions, hosts=True)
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
        runtime.adopt()  # turns a /reload or a crash left running carry on here
        return asyncio.run(_run_interactive(ctx))
    return _run_noninteractive(ctx)
