"""Slash commands: agent/model/mode/effort, quota, health, help."""
from __future__ import annotations

import os
import shutil
import signal

from rich.panel import Panel

from rat.commands.helpers import _pick_effort, _pick_mode, _pick_model, _remember_model
from rat.commands.pickers import pick_agent_or_setting
from rat.commands.table import SLASH_COMMANDS
from rat.commands.types import TURBO_MAX_STEPS, CommandContext, CommandResult
from rat.session import SessionConfig, session_key
from rat.token_diet import format_diet_report, scout_candidate_targets
from rat.ui import AGENT_MODES, EFFORT_LEVELS, MODE_ORDER, _invalidate_toolbar_cache
from rat.commands.registry import command
from rat.style import BOLD, C_ACCENT, C_ERROR, C_MUTED, C_OK, C_WARN, RESET


@command("/trim")
def _cmd_trim(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
    if not turns:
        print(f"{C_MUTED}  nothing to trim yet{RESET}")
        return CommandResult()
    before_t, after_t = ctx.engine.trim_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
    ctx.dismissed_rot_chats.discard(session_key(ctx.cwd, ctx.chat_id))
    _invalidate_toolbar_cache()
    print(f"{C_OK}  ✓ trimmed in-place: ~{before_t // 1000}k -> ~{after_t} tok (same chat kept){RESET}")
    return CommandResult()


@command("/health")
def _cmd_health(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
    h = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
    col = {"ok": "green", "drifting": "yellow", "rot": "red"}[h.level]
    used_pct = min(100, int((h.last_tokens / max(1, h.token_cap)) * 100))
    rw_s = f" (+{h.burn_per_turn // 1000}k/turn · ~{h.est_turns_left}t left)" if h.est_turns_left is not None else ""
    ca_s = f"\nKV Cache: [bold]{h.cache_hit_pct}%[/bold] cached on last turn" if h.cache_hit_pct > 0 else ""
    thr_s = f" · thrashing [red]{h.thrash_file} ×{h.thrash_count}[/red]" if h.thrash_count >= 3 else ""
    rx_s = f"\nPrescription: [bold]{h.prescription}[/bold]" if h.prescription else ""
    body = (
        f"[bold {col}]Vitality: ♥ {h.score}% ({h.syndrome.upper()})[/bold {col}]  [dim]({h.reason})[/dim]\n"
        + (
            f"Window: [bold]{h.last_tokens:,}[/bold] / {h.token_cap:,} ({used_pct}%){rw_s}\n"
            if h.tokens_exact else "Window: [dim]not reported by this agent[/dim]\n"
        )
        + f"Signal vs Noise: [bold]{h.signal_pct}%[/bold] dialogue/code"
        f"{ca_s}\n"
        f"Stability: [bold]{h.corrections}[/bold] corrections · [bold]{h.verifier_flags}[/bold] flags{thr_s}"
        f"{rx_s}"
    )
    ctx.console.print(Panel(body, title="Chat Health (5-Signal)", border_style=col, expand=False))
    return CommandResult()


def render_quota_screen(pools, credits: int | None = None) -> str:
    from rat.quota_screen import quota_lines
    from rat.ui.layout import screen

    note, lines = quota_lines(pools, credits)
    return screen("Quota", [("", ln) for ln in lines], note=note,
                  hint="/quota sync · /quota <lane> <7d%> [5h%] · /quota credits <n>")


@command("/quota", args=("/quota",))
def _cmd_quota(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    parts = line.split()
    if len(parts) == 1 or parts[1] == "show":
        from rat.quota_screen import build_quota_report

        report = build_quota_report(store, ctx.engine.cfg)
        print(render_quota_screen(report, credits=store.read_credits()))
        return CommandResult()
    if len(parts) >= 2 and parts[1] == "sync":
        from rat.agy_usage import sync_claude_to_store, sync_to_store

        try:
            saved = sync_to_store(store)
        except Exception as e:  # agy missing / timeout
            saved = {}
            print(f"{C_ERROR}  agy sync failed: {e}{RESET}")
        for lane, (d7, h5) in saved.items():
            print(f"{C_ACCENT}  synced {lane}: 7d {d7}%" + (f" · 5h {h5}%" if h5 is not None else "") + f"{RESET}")
        try:
            c_res = sync_claude_to_store(store)
        except Exception as e:
            c_res = None
            print(f"{C_ERROR}  claude sync failed: {e}{RESET}")
        if c_res is not None:
            d7_c, h5_c = c_res
            d7_s = f"{d7_c:.0f}%" if d7_c is not None else "—"
            h5_s = f" · 5h {h5_c:.0f}%" if h5_c is not None else ""
            print(f"{C_ACCENT}  synced claude: 7d {d7_s}{h5_s}{RESET}")
        if not saved and c_res is None:
            print(f"{C_WARN}  no quota lines parsed from `agy -p /usage` or `claude`{RESET}")
    elif len(parts) >= 3 and parts[1] == "credits":
        try:
            c_val = int(parts[2])
            if c_val < 0:
                raise ValueError(c_val)
            store.write_credits(c_val)
            print(f"{C_ACCENT}  saved AI credits: {c_val}{RESET}")
        except ValueError:
            print(f"{C_ERROR}  invalid credit number{RESET}")
    elif len(parts) >= 3 and parts[1] in ("agy-claude", "agy-gemini", "agy-orch", "claude"):
        lane = "agy-gemini" if parts[1] == "agy-orch" else parts[1]
        try:
            d7 = int(parts[2].rstrip("%"))
            h5 = int(parts[3].rstrip("%")) if len(parts) >= 4 else None
            if not all(0 <= v <= 100 for v in (d7, h5) if v is not None):
                # "/quota claude 150" printed "saved 7d 150%" while the store kept 100, and -5 blocked the lane
                print(f"{C_ERROR}  a quota is the percent left, between 0 and 100 · nothing saved{RESET}")
                return CommandResult()
            if lane == "claude":
                store.write_claude_limit(d7, h5)
            else:
                store.write_agy_limit(lane, d7, h5)
            print(f"{C_ACCENT}  saved {lane}: 7d {d7}%" + (f" · 5h {h5}%" if h5 is not None else "") + f"{RESET}")
        except ValueError:
            print(f"{C_ERROR}  invalid percentage{RESET}")
    else:
        print(f"{C_WARN}  usage: /quota sync | /quota <agy-claude|agy-gemini|agy-orch|claude> <7d%> [5h%] | /quota credits <amount>{RESET}")
    _invalidate_toolbar_cache()
    return CommandResult()


@command("/status")
def _cmd_status(line: str, ctx: CommandContext) -> CommandResult | None:
    for r in ctx.engine.probe_runtimes():
        dot = f"{C_OK}●{RESET}" if (r.available and r.healthy) else (f"{C_WARN}◐{RESET}" if r.available else f"{C_MUTED}○{RESET}")
        print(f"  {dot} {r.name:<11} {C_MUTED}{r.note}{RESET}")
    wc = ctx.runtime.working_count()
    uc = ctx.sessions.unread_count(current_project=ctx.cwd)
    qc = len(ctx.sessions.list_queue(ctx.cwd, ctx.chat_id))
    if wc or uc or qc:
        print(f"  {C_MUTED}sessions: {wc} working · {uc} unread · {qc} queued here{RESET}")
    return CommandResult()


@command("/ps")
def _cmd_ps(line: str, ctx: CommandContext) -> CommandResult | None:
    """Working chats, then the agent processes rat started for them. `/ps stop <pid>` ends one of them."""
    import time

    from rat import lifeline
    from rat.procs import descendants, ps_table, quota_probe_pids
    from rat.ui import _format_duration

    titles = {s.session_key: s for s in ctx.sessions.list_all_sessions(ctx.cwd)}

    def chat_name(owner: str | None) -> str:
        sm = titles.get(owner) if owner else None
        return f"{sm.project_dir.name}/{sm.title[:20]}" if sm else (owner or "-")

    table = ps_table()
    owners = lifeline.owners()
    owner_of: dict[int, str] = {}  # every process of a chat: its agent and what the agent started
    for opid, key in owners.items():
        owner_of[opid] = key
        for d in descendants(opid, table):
            owner_of.setdefault(d.pid, key)

    words = line.split()
    if len(words) >= 2 and words[1] == "stop":
        if len(words) != 3 or not words[2].isdigit():
            print(f"{C_WARN}  usage: /ps stop <pid>{RESET}")
            return CommandResult()
        pid = int(words[2])
        if pid not in owner_of or pid not in {p.pid for p in table}:
            print(f"{C_WARN}  {pid}: not a RAT process{RESET}")
            return CommandResult()
        name = chat_name(owner_of[pid])
        try:
            if os.getpgid(pid) == pid:
                os.killpg(pid, signal.SIGTERM)  # the process leads its own group, as jobs.cancel relies on
            else:
                os.kill(pid, signal.SIGTERM)
        except OSError as e:
            print(f"{C_WARN}  could not stop {pid}: {e}{RESET}")
            return CommandResult()
        print(f"  {C_OK}stopped {pid} ({name}){RESET}")
        return CommandResult()

    from rat.ui.layout import screen
    from rat.ui.theme import _pad

    rows: list[tuple[str, str]] = []
    snaps = ctx.runtime.snapshots()
    for sn in snaps:
        sm = titles.get(sn.session_key)
        name = f"{sm.project_dir.name}/{sm.title}" if sm else sn.session_key
        here = f" {C_ACCENT}◂ here{RESET}" if sn.session_key == session_key(ctx.cwd, ctx.chat_id) else ""
        ran = _format_duration(time.time() - sn.started_at)
        rows.append(("chat", f"{C_OK}●{RESET} {ran:>9}  {_pad(name, 30)}  {sn.agent}{here}"))
    procs = descendants(table=table)
    probe = quota_probe_pids(procs)
    for p in procs:
        chat = "quota probe" if p.pid in probe else chat_name(owner_of.get(p.pid))
        rows.append((str(p.pid), f"{C_MUTED}{p.elapsed:>11}  {_pad(chat, 30)}  {p.command}{RESET}"))
    note = f"{len(snaps)} working · {len(procs)} running" if snaps else "no chat is working"
    print(screen("Processes", rows, note=note, hint="/ps stop <pid> ends one" if procs else ""))
    return CommandResult()


def _switch(arg: str, cur: bool, cmd: str) -> bool | None:
    """The new value of an on/off setting: on/off set it, nothing toggles it, `status` keeps it.
    Any other word keeps it too and prints usage: "/turbo status" used to switch turbo on."""
    if arg in ("on", "1", "true"):
        return True
    if arg in ("off", "0", "false"):
        return False
    if not arg:
        return not cur
    if arg != "status":
        print(f"{C_WARN}  usage: {cmd} [on | off | status]{RESET}")
    return None


@command("/turbo", args=("/turbo",))
def _cmd_turbo(line: str, ctx: CommandContext) -> CommandResult | None:
    """Hands-off mode: answer the agent's questions with its recommendation and allow what it was blocked from."""
    new = _switch(line[6:].strip().lower(), bool(ctx.sessions.state.turbo), "/turbo")
    if new is not None:
        ctx.sessions.state.turbo = new
        ctx.turbo_streak = 0
        ctx.engine.store.save_state(ctx.sessions.state)
        _invalidate_toolbar_cache()
    if ctx.sessions.state.turbo:
        print(f"{C_WARN}  ⚡ turbo ▸ on{RESET} {C_MUTED}· takes the recommended answer and allows blocked tools (max {TURBO_MAX_STEPS} in a row; /turbo off){RESET}")
    else:
        print(f"{C_ACCENT}  turbo ▸ off{RESET}")
    return CommandResult()


@command("/dock", args=("/dock",))
def _cmd_dock(line: str, ctx: CommandContext) -> CommandResult | None:
    """Toggle between 1-row compact dock (default) and expanded multi-row dock."""
    arg = line[5:].strip().lower()
    if arg in ("compact", "1", "on"):
        ctx.sessions.state.compact_dock = True
    elif arg in ("full", "expanded", "2", "off"):
        ctx.sessions.state.compact_dock = False
    elif not arg:
        ctx.sessions.state.compact_dock = not getattr(ctx.sessions.state, "compact_dock", True)
    else:
        print(f"{C_MUTED}  usage: /dock [compact | full]{RESET}")
        return CommandResult()
    ctx.engine.store.save_state(ctx.sessions.state)
    _invalidate_toolbar_cache()
    mode_lbl = "compact (1 status row unless attention needed)" if ctx.sessions.state.compact_dock else "full (2 status rows)"
    print(f"{C_ACCENT}  dock ▸ {mode_lbl}{RESET}")
    return CommandResult()


@command("/assist", args=("/assist",))
def _cmd_assist(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    new = _switch(line[7:].strip().lower(), bool(ctx.sessions.state.assist_mode), "/assist")
    if new is not None:
        ctx.sessions.state.assist_mode = new
        store.save_state(ctx.sessions.state)
    print(f"{C_ACCENT}  assist ▸ {'on' if ctx.sessions.state.assist_mode else 'off'}{RESET}")
    return CommandResult()


@command("/lean", args=("/lean",))
def _cmd_lean(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    new = _switch(line[5:].strip().lower(), bool(ctx.sessions.state.lean_mode), "/lean")
    if new is not None:
        ctx.sessions.state.lean_mode = new
        store.save_state(ctx.sessions.state)
    print(f"{C_ACCENT}  lean ▸ {'on' if ctx.sessions.state.lean_mode else 'off'} (--disable-slash-commands){RESET}")
    return CommandResult()


@command("/diet", args=("/diet",))
def _cmd_diet(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    arg = line[5:].strip().lower()
    if arg in ("off", "pause", "0", "false"):
        ctx.sessions.state.diet_paused = True
        store.save_state(ctx.sessions.state)
        print(f"{C_WARN}  diet ▸ paused, also after a restart (use `/diet on` to resume){RESET}")
        return CommandResult()
    if arg in ("on", "resume", "1", "true"):
        ctx.sessions.state.diet_paused = False
        store.save_state(ctx.sessions.state)
        print(f"{C_OK}  diet ▸ auto (cache layout, multi-lang slicing & log compression active){RESET}")
        return CommandResult()
    if arg == "reset":
        store.reset_diet_stats(ctx.sessions.state)
        print(f"{C_MUTED}  diet ledger reset to 0{RESET}")
        return CommandResult()
    if arg and arg != "status":  # a typo such as "/diet of" used to print the ledger as if it had worked
        print(f"{C_WARN}  usage: /diet [on · off · reset]{RESET}")
        return CommandResult()
    print(format_diet_report(ctx.sessions.state.diet_stats, paused=bool(ctx.sessions.state.diet_paused)))
    return CommandResult()


@command("/raw", args=("/raw",))
def _cmd_raw(line: str, ctx: CommandContext) -> CommandResult | None:
    raw_p = line[4:].strip()
    if not raw_p:
        print(f"{C_MUTED}  usage: /raw <prompt>  (bypass automatic token diet for one turn){RESET}")
        return CommandResult()
    print(f"{C_WARN}  raw bypass ▸ sending full unedited context for this turn{RESET}")
    return CommandResult(handled=True, ready_prompt=raw_p, bypass_diet=True)


@command("/agent", "/a", args=("/agent", "/a"))
def _cmd_agent(line: str, ctx: CommandContext) -> CommandResult | None:
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    parts = line.split(maxsplit=1)
    if len(parts) < 2:
        pick_agent_or_setting(ctx)
        return CommandResult()
    choice = parts[1].strip().lower()
    if choice == "auto":
        new_ag = None
    else:
        try:
            new_ag = ctx.engine.choose_agent(preferred=choice).agent
        except Exception as exc:
            print(f"{C_ERROR}  {exc}{RESET}")
            return CommandResult()
    from rat.models import get_model_effort

    new_ef = get_model_effort(ctx.sessions.state, new_ag, cfg.model, cfg.effort)
    ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(new_ag, cfg.model, cfg.mode, new_ef))
    _invalidate_toolbar_cache()
    print(f"{C_ACCENT}  route ▸ {new_ag or 'auto (triage: on)'} [{new_ef}]{RESET}")
    return CommandResult()


@command("/model", args=("/model",))
def _cmd_model(line: str, ctx: CommandContext) -> CommandResult | None:
    from rat.models import get_model_effort

    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    parts = line.split(maxsplit=1)
    if len(parts) < 2:
        picked_m = _pick_model(cfg.agent, cfg.model, ctx.sessions)
        if picked_m is None:
            return CommandResult()
        new_m = None if picked_m in ("default", "none", "auto") else picked_m
    else:
        val = parts[1].strip()
        new_m = None if val in ("default", "none", "auto") else val
        _remember_model(ctx.sessions, cfg.agent, new_m)
    new_ef = get_model_effort(ctx.sessions.state, cfg.agent, new_m, cfg.effort)
    ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, new_m, cfg.mode, new_ef))
    _invalidate_toolbar_cache()
    print(f"{C_ACCENT}  model ▸ {new_m or 'default'} [{new_ef}]{RESET}")
    return CommandResult()


@command("/mode", args=("/mode",))
def _cmd_mode(line: str, ctx: CommandContext) -> CommandResult | None:
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    parts = line.split(maxsplit=1)
    valid_modes = {m for m, _ in AGENT_MODES}
    if len(parts) < 2:
        picked_md = _pick_mode(cfg.mode)
        if not picked_md:
            return CommandResult()
        new_md = picked_md
    else:
        val = parts[1].strip().lower()
        if val not in valid_modes:
            print(f"{C_WARN}  unknown mode `{val}` (choose: {', '.join(MODE_ORDER)}){RESET}")
            return CommandResult()
        new_md = val
    _set_mode(ctx, new_md)
    return CommandResult()


def _set_mode(ctx: CommandContext, mode: str) -> None:
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, cfg.model, mode, cfg.effort))
    _invalidate_toolbar_cache()
    ro = " (read-only enforced)" if mode != "build" else " (read/write)"
    print(f"{C_ACCENT}  mode ▸ {mode}{RESET}{C_MUTED}{ro}{RESET}")


@command("/run", args=("/run",))
def _cmd_run(line: str, ctx: CommandContext) -> CommandResult | None:
    """`/run <task>`: one build turn for the task (the same as `/build <task>`)."""
    task = line[4:].strip()
    if not task:
        print(f"{C_MUTED}  usage: /run <task> · one build turn; /tree <task> when it needs a plan{RESET}")
        return CommandResult()
    return _cmd_mode_shortcut(f"/build {task}", ctx)


@command(*(f"/{m}" for m in MODE_ORDER), args=tuple(f"/{m}" for m in MODE_ORDER))
def _cmd_mode_shortcut(line: str, ctx: CommandContext) -> CommandResult | None:
    """`/plan` switches mode; `/plan <prompt>` switches and sends the prompt in the new mode."""
    head, _, rest = line.partition(" ")
    _set_mode(ctx, head[1:])
    return CommandResult(inline_prompt=rest.strip() or None)


_NO_EFFORT_LANES = ("codex", "gemini", "ollama")  # their CLI takes no effort level


def _effort_view(ctx: CommandContext) -> str:
    """What this chat's effort means: a bar per task size, from the same rule a turn uses, and what the ladder does."""
    from rat import model_ladder
    from rat.lanes import canonical, lane
    from rat.models import resolve_agy_model_and_effort
    from rat.turn_adapter import resolve_model_effort
    from rat.ui.dock import _bar
    from rat.ui.layout import screen

    cfg, store = ctx.sessions.get_config(ctx.cwd, ctx.chat_id), ctx.engine.store
    auto = cfg.effort == "auto"
    ln = canonical(cfg.agent or "claude")

    def level(tier: str) -> str:
        """The bar for the level a `tier` turn is sent, "" when its lane or model has none."""
        model, eff = resolve_model_effort(store.cfg, cfg.agent or "claude", cfg.model, cfg.effort,
                                          lambda: ctx.engine._cheap_agy_model(), task_tier=tier)
        asked = eff
        if ln.startswith("agy"):  # the level is part of the model's name, and a model may lack the one asked for
            slug = resolve_agy_model_and_effort(model or lane(ln).default_model, eff)[0] or ""
            eff = next((e for e in EFFORT_LEVELS if slug.endswith(f"-{e}")), "")
        if ln in _NO_EFFORT_LANES or eff == "":
            return ""
        if eff not in EFFORT_LEVELS:
            return eff or "left to the claude CLI"
        bar = _bar((EFFORT_LEVELS.index(eff) + 1) / len(EFFORT_LEVELS), C_ACCENT)
        return f"{bar}  {eff}" + (f" · this model's closest to {asked}" if eff != asked else "")

    routine, complex_ = level("routine"), level("complex")
    if not routine:
        rows = [("", f"{cfg.model or cfg.agent} has no effort levels")]
    elif routine == complex_:
        rows = [("every task", routine)]
    else:
        rows = [("routine", routine), ("complex", complex_)]
    if model_ladder.plan_turn(model_ladder.load_ladder(store, ctx.cwd, ctx.chat_id), "routine", cfg.agent, cfg.model):
        rows.append(("ladder", "goes by the task too" if auto else "ignores your pick, goes by the task"))
    return screen("Effort", rows, note=f"{cfg.effort} · {cfg.model}" if cfg.model else cfg.effort,
                  hint="on Claude; other lanes use their model's own level" if auto and not cfg.agent else "")


@command("/effort", args=("/effort",))
def _cmd_effort(line: str, ctx: CommandContext) -> CommandResult | None:
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    parts = line.split(maxsplit=1)
    if len(parts) < 2:
        print(_effort_view(ctx))
        picked_ef = _pick_effort(cfg.effort)
        if not picked_ef:
            return CommandResult()
        new_ef = picked_ef
    else:
        val = parts[1].strip().lower()
        if val not in ("auto", *EFFORT_LEVELS):
            print(f"{C_WARN}  unknown effort `{val}` (choose: auto, {', '.join(EFFORT_LEVELS)}){RESET}")
            return CommandResult()
        new_ef = val
    from rat.models import set_model_effort

    set_model_effort(ctx.sessions.state, cfg.agent, cfg.model, new_ef)
    ctx.sessions.state.effort = new_ef  # a pick is what new chats start on, even when this chat already had it
    ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, cfg.model, cfg.mode, new_ef))
    _invalidate_toolbar_cache()
    print(_effort_view(ctx))
    return CommandResult()


@command("/help", "/?")
def _cmd_help(line: str, ctx: CommandContext) -> CommandResult | None:
    from rat.commands.table import DEFAULT_HELP, EDIT_KEYS, HELP_KEYS
    from rat.ui.layout import screen

    keys = " · ".join(f"{C_ACCENT}{k}{RESET}{C_MUTED} {d}" for k, d in HELP_KEYS)
    rows = [(k, f"{C_MUTED}{d}{RESET}") for k, d in DEFAULT_HELP]
    rows += [("", ""), ("", f"{C_MUTED}{keys}{RESET}"), ("", f"{C_MUTED}{EDIT_KEYS}{RESET}")]
    print(screen("Help", rows, hint=f"/help all lists all {len(SLASH_COMMANDS)} commands · /status for quotas"))
    return CommandResult()


@command(args=("/help", "/?"))
def _cmd_help_one(line: str, ctx: CommandContext) -> CommandResult | None:
    """`/help rewind`: that command's line from the table (it used to go to the agent as a prompt)."""
    q = line.split(maxsplit=1)[1].strip().lower()
    if q == "all":
        return _cmd_help_all(line, ctx)
    name = q if q.startswith("/") else "/" + q
    rows = [(c, d) for c, d in SLASH_COMMANDS if c == name] or [
        (c, d) for c, d in SLASH_COMMANDS if c.startswith(name) or q in d.lower()]
    if not rows:
        print(f"{C_MUTED}  no command matches `{q}` · /help all lists every command{RESET}")
    for cmd, desc in rows[:12]:
        print(f"  {C_ACCENT}{cmd:<12}{RESET} {C_MUTED}{desc}{RESET}")
    return CommandResult()


@command("/help all")
def _cmd_help_all(line: str, ctx: CommandContext) -> CommandResult | None:
    for cmd, desc in SLASH_COMMANDS:
        print(f"  {C_ACCENT}{cmd:<12}{RESET} {C_MUTED}{desc}{RESET}")
    print(f"{C_MUTED}  !<cmd>       run shell command inline (!git status, !pytest){RESET}")
    print(f"{C_MUTED}  @file        attach file contents (Tab completes repo files){RESET}")
    print(f"{C_MUTED}  Hotkeys:     ⇧Tab mode · ^O switch (^O ^P projects) · ^R history · ^X^E $EDITOR · ^J newline · ^A ^E ^P ^N ^F ^G ^X ^T as in your shell{RESET}")
    return CommandResult()


@command("/fix-chat", "/doctor", args=("/fix-chat", "/doctor"))
def _cmd_doctor(line: str, ctx: CommandContext) -> CommandResult | None:
    from rat.commands.dispatch import dispatch_command

    parts = line.split(maxsplit=2)
    sub = parts[1].lower() if len(parts) > 1 else "health"
    rest = parts[2].strip() if len(parts) > 2 else ""

    if sub == "trim":
        return _cmd_trim("/trim", ctx)
    if sub == "rewind":
        return dispatch_command(f"/rewind {rest}".strip(), ctx)
    if sub in ("handoff", "compact"):
        return dispatch_command("/handoff", ctx)
    if sub == "plan":
        _set_mode(ctx, "plan")
        return CommandResult()
    if sub not in ("health", "status", "full", "check"):
        print(f"{C_MUTED}  usage: /fix-chat [health | trim | rewind [N] | handoff | plan]{RESET}")
        return CommandResult()

    store = ctx.engine.store
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
    h = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
    col = C_OK if (not turns or h.level == "ok") else C_WARN
    print(f"{col}  {h.verdict()}{RESET}")
    if turns:
        if h.tokens_exact:
            pct = round(100 * h.last_tokens / max(1, h.token_cap))
            print(f"{C_MUTED}  Context: {h.last_tokens / 1000:.1f}k of {h.token_cap // 1000}k used ({pct}%){RESET}")
        else:
            print(f"{C_MUTED}  Context: not reported by this agent{RESET}")
        for ln in h.detail_lines().splitlines():
            print(f"{C_MUTED}  {ln}{RESET}")
        if h.level != "ok":
            print(f"{C_MUTED}  Why: {h.reason}{RESET}")
            print(f"{C_MUTED}  What to do: {h.prescription}{RESET}")
    if sub in ("full", "check"):
        return _cmd_health("/health", ctx)
    return CommandResult()


def auto_continue_rounds() -> int:
    """Same parse as engine.py: RAT_AUTO_CONTINUE, default 1, 0 = off."""
    try:
        return max(0, int(os.environ.get("RAT_AUTO_CONTINUE", "1") or 0))
    except ValueError:
        return 1


def _notify_summary(state) -> str:
    from rat import notify

    on = sum(1 for _, v in notify.describe(state) if v)
    secs = notify.min_seconds(state)
    return f"{on} of {len(notify.EVENTS)} on · turns over {secs}s" if secs else f"{on} of {len(notify.EVENTS)} on · any length"


@command("/notify", args=("/notify",))
def _cmd_notify(line: str, ctx: CommandContext) -> CommandResult | None:
    """Desktop banner for background chats: /notify · <event> on|off · all on|off · long <seconds>."""
    from rat import notify

    state = ctx.sessions.state
    words = line.split()[1:]
    usage = (f"{C_WARN}  usage: /notify [status] | <event> on|off | all on|off | long <seconds>"
             f"  (events: {', '.join(notify.EVENTS)}){RESET}")
    if not words or words == ["status"]:
        print(f"{BOLD}  desktop banner · only when the terminal is not focused, never for the chat on screen{RESET}")
        for name, on in notify.describe(state):
            mark = f"{C_OK}on {RESET}" if on else f"{C_MUTED}off{RESET}"
            print(f"  {name:<13} {mark}  {C_MUTED}{notify.EVENTS[name]}{RESET}")
        secs = notify.min_seconds(state)
        print(f"  {'long turns':<13} {f'over {secs}s' if secs else 'any length'}  {C_MUTED}(done, failed, check, asking){RESET}")
        return CommandResult()
    if len(words) == 2 and words[1] in ("on", "off"):
        if words[0] == "all":
            for name in notify.EVENTS:
                notify.set_event(state, name, words[1] == "on")
        elif words[0] in notify.EVENTS:
            notify.set_event(state, words[0], words[1] == "on")
        else:
            print(usage)
            return CommandResult()
    elif len(words) == 2 and words[0] == "long" and words[1].isdigit():
        notify.set_min_seconds(state, int(words[1]))
    else:
        print(usage)
        return CommandResult()
    ctx.engine.store.save_state(state)
    print(f"{C_ACCENT}  notify ▸ {_notify_summary(state)}{RESET}")
    return CommandResult()


@command("/settings", args=("/settings",))
def _cmd_settings(line: str, ctx: CommandContext) -> CommandResult | None:
    """Read-only view of this chat's settings, with the command that changes each."""
    from rat import model_ladder

    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    ladder = model_ladder.format_settings(model_ladder.load_ladder(ctx.engine.store, ctx.cwd, ctx.chat_id),
                                          cfg.agent, cfg.model)
    rounds = auto_continue_rounds()
    rows = [
        ("agent", cfg.agent or "auto (triage on)", "/agent"),
        ("model", cfg.model or "default", "/model"),
        ("effort", cfg.effort, "/effort"),
        ("mode", cfg.mode, "/mode"),
        ("ladder", ladder, "/ladder"),
        ("auto-continue", f"{rounds} rounds" if rounds else "off", "RAT_AUTO_CONTINUE"),
        ("notify", _notify_summary(getattr(ctx.sessions, "state", None)), "/notify"),
    ]
    from rat.ui.blocks import _fit_plain
    from rat.ui.layout import screen

    # a long value is cut, never the command that changes it
    room = shutil.get_terminal_size((100, 24)).columns - 1 - 4 - max(len(n) for n, _, _ in rows)
    print(screen("Settings", [(name, f"{_fit_plain(value, max(8, room - len(where) - 4))}  {C_MUTED}← {where}{RESET}")
                              for name, value, where in rows], note="this chat"))
    return CommandResult()


@command("/pin", args=("/pin",))
def _cmd_pin(line: str, ctx: CommandContext) -> CommandResult | None:
    raw_p = line[4:].strip()
    if not raw_p:
        print(f"{C_MUTED}  usage: /pin <prompt>  (or type @file#Symbol / @file:start-end inline; Tab completes both){RESET}")
        return CommandResult()
    hits = scout_candidate_targets(raw_p, ctx.cwd)
    if hits:
        top_refs = " ".join(f"@{h.rel_path}:{h.start_line}-{h.end_line}" for h in hits[:3])
        return CommandResult(handled=True, inline_prompt=f"{raw_p} {top_refs}")
    return CommandResult(handled=True, inline_prompt=raw_p)
