"""Interactive inline pickers: sessions, projects, archived chats, agent settings, doctor, smart tray."""
from __future__ import annotations

import os
from pathlib import Path

from rat.pastes import collapse
from rat.commands.helpers import _browse_folders, _browse_items, _browse_step, _fzf_pick, _short_cwd_for, _pick_effort, _pick_mode, _pick_model
from rat.commands.registry import interactive
from rat.commands.types import CommandContext, CommandResult
from rat.lanes import lane_name
from rat.ledger import StateEvent
from rat.picker import inline_agent_palette_async, inline_multiselect_async, inline_select_async
from rat.session import SessionConfig, session_key
from rat.token_diet import scout_candidate_targets
from rat.ui import _invalidate_toolbar_cache, _short_model_name, render_markdown_ansi
from rat.ui.theme import _pad
from rat.style import BOLD, C_ACCENT, C_ARCH, C_ERROR, C_MUTED, C_OK, C_WARN, RESET


async def pick_agent_or_setting_async(ctx: CommandContext) -> None:
    """Unified 1-screen borderless inline palette for runtime, model, mode, and effort."""
    new_cfg = await inline_agent_palette_async(ctx.engine, ctx.sessions, ctx.cwd, ctx.chat_id)
    if new_cfg is None:
        return
    ctx.sessions.set_config(ctx.cwd, ctx.chat_id, new_cfg)
    _invalidate_toolbar_cache()
    m_lbl = f" · {new_cfg.model}" if new_cfg.model else ""
    print(f"{C_ACCENT}  route ▸ {new_cfg.agent or 'auto'}{m_lbl} [{new_cfg.mode} · {new_cfg.effort}]{RESET}")


async def run_doctor_async(ctx: CommandContext) -> None:
    """Guided 1-key recovery for bloat, sludge, spinning, or thrashing."""
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
    h = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
    skey = session_key(ctx.cwd, ctx.chat_id)
    col = {"ok": C_OK, "drifting": C_WARN, "rot": C_ERROR}[h.level]
    print(f"  {col}{h.verdict()}{RESET} {C_MUTED}· {h.reason}{RESET}")

    all_opts: dict[str, tuple[str, str]] = {
        "trim": ("trim", "Trim tool sludge in-place (/trim · 0 quota, keep this chat)"),
        "rewind": ("rewind", "Rewind last turn (/rewind 1 · clear from model memory)"),
        "plan": ("plan", "Switch to read-only plan mode (/plan)"),
        "handoff": ("handoff", "Full /handoff to fresh chat"),
        "health": ("health", "Show full 5-signal health breakdown (/health)"),
        "keep": ("keep", "Keep chatting as-is"),
    }
    order = ["trim", "rewind", "plan", "handoff", "health", "keep"]
    if h.syndrome in ("spinning", "thrashing"):
        order = ["rewind", "plan", "trim", "handoff", "health", "keep"]
    elif h.syndrome == "bloat":
        order = ["handoff", "trim", "rewind", "plan", "health", "keep"]

    opts = [all_opts[k] for k in order]
    pick_h, _ = await inline_select_async(f"fix-chat · {h.syndrome}", opts)
    if not pick_h or pick_h == "keep":
        return
    if pick_h == "health":
        from rat.commands.registry import run_registered

        run_registered("/health", ctx)
        return
    if pick_h == "trim":
        before_t, after_t = ctx.engine.trim_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
        ctx.dismissed_rot_chats.discard(skey)
        _invalidate_toolbar_cache()
        print(f"{C_OK}  ✓ trimmed ~{before_t // 1000}k -> ~{after_t} tok{RESET}")
    elif pick_h == "rewind":
        from rat.commands.registry import run_registered

        run_registered("/rewind 1", ctx)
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


def ref_into_draft(ctx: CommandContext) -> None:
    """/ref: browse for any file or folder and add it to the draft as `@path`."""
    from rat.commands.helpers import _browse_pick_path

    picked = _browse_pick_path()
    if picked is None:
        return
    ref = f"@{picked}/" if picked.is_dir() else f"@{picked}"
    draft = ctx.sessions.get_draft(ctx.cwd, ctx.chat_id)
    ctx.sessions.set_draft(ctx.cwd, ctx.chat_id, f"{draft.rstrip()} {ref} " if draft.strip() else f"{ref} ")


async def pin_prompt_slices_async(ctx: CommandContext, raw_prompt: str, *, for_draft: bool = False) -> str | None:
    """Multi-select Smart Context Tray (`/pin [prompt]` or `Ctrl+G` on live draft)."""
    clean = raw_prompt.strip()
    turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=2)
    recent_err = turns[-1].response if turns else ""
    hits = scout_candidate_targets(
        clean,
        ctx.cwd,
        max_hits=6,
        recent_error_text=recent_err,
        include_ambient=True,
    )
    if not hits:
        if for_draft:
            print(f"{C_MUTED}  (no matching symbols, git diffs, or tracebacks found){RESET}")
            return None
        print(f"{C_MUTED}  (no matching repo symbols found — sending raw prompt){RESET}")
        return clean or None

    badges = {
        "traceback": f"{C_ERROR}[err]{RESET} ",
        "diff": f"{C_WARN}[diff]{RESET}",
        "caller": f"{C_ARCH}[call]{RESET}",
        "symbol": f"{C_ACCENT}[sym]{RESET} ",
        "file": f"{C_MUTED}[file]{RESET}",
    }
    by_key: dict[str, object] = {}
    choices: list[tuple[str, str]] = []
    pre: set[str] = set()
    for idx_h, h in enumerate(hits):
        k = f"hit:{idx_h}"
        by_key[k] = h
        sym_s = f"#{h.symbol}" if h.symbol else ""
        b = badges.get(h.source, f"{C_MUTED}[ref]{RESET} ")
        prev_s = f"  {C_MUTED}{h.preview[:42]}{RESET}" if h.preview else ""
        choices.append((k, f"{b} @{h.rel_path}{sym_s} {C_MUTED}(L{h.start_line}-{h.end_line}){RESET}{prev_s}"))
        if h.score >= 12 and len(pre) < 2:
            pre.add(k)
    if not for_draft:
        choices.append(("__RAW__", "Send raw prompt (let agent search)"))

    picked_keys = await inline_multiselect_async("▸ smart context tray", choices, preselected=pre)
    if not picked_keys:
        return None
    if picked_keys == ["__RAW__"]:
        return clean or None

    refs: list[str] = []
    est_save = 0
    for pk in picked_keys:
        h = by_key.get(pk)
        if h is None:
            continue
        ref = f"@{h.rel_path}:{h.start_line}-{h.end_line}"  # type: ignore[attr-defined]
        if ref not in refs and ref not in raw_prompt:
            refs.append(ref)
            est_save += int(h.est_saved_tokens)  # type: ignore[attr-defined]

    if not refs:
        return clean or None

    if for_draft:
        new_draft = (raw_prompt.rstrip() + " " + " ".join(refs)).strip()
        ctx.sessions.set_draft(ctx.cwd, ctx.chat_id, new_draft)
        print(f"  {C_ACCENT}+ pinned into draft:{RESET} {' '.join(refs)}")
        return new_draft

    ctx.engine.store.record_diet_savings(ctx.sessions.state, "slice_saved_tokens", est_save)
    return (
        f"{clean} {' '.join(refs)}\n"
        "[PINNED SCOPE: Focus on attached slices first; skip broad repo search unless needed.]"
    ).strip()


_STATUS_WORD = {"asks": C_WARN, "error": C_ERROR, "unread": C_OK, "working": C_ACCENT, "ready": C_MUTED}


def chat_items(ctx: CommandContext, by_key: dict[str, object] | None = None) -> list[tuple[str, str]]:
    """^O's rows, one line each: `state · project / title · last line of the reply`, what waits on you first
    (list_all_sessions sorts them). `by_key` is filled with each row's SessionSummary."""
    import shutil

    from rat.subchat import ancestors, load_links
    from rat.ui.blocks import _fit_plain
    from rat.ui.theme import _vis_len

    cur_skey = session_key(ctx.cwd, ctx.chat_id)
    room = min(shutil.get_terminal_size((80, 24)).columns, 100) - 5  # the list draws 4 columns before each row
    items: list[tuple[str, str]] = [("__NEW__", f"  + New chat in {ctx.cwd.name}")]
    links: dict[Path, dict[str, dict]] = {}
    for s in ctx.sessions.list_all_sessions(ctx.cwd, ctx.runtime.active_statuses()):
        if s.project_dir not in links:
            links[s.project_dir] = load_links(ctx.engine.store, s.project_dir)
        link = links[s.project_dir].get(s.chat_id, {})
        pad = "  " * len(ancestors(links[s.project_dir], s.chat_id))
        if by_key is not None:
            by_key[s.session_key] = s
        mark = "▸ " if s.session_key == cur_skey else "  "
        proj = _fit_plain(s.project_dir.name, 12)
        title = _fit_plain(" ".join(s.title.split()) or "new chat", 20)
        last = s.last_line or ("(no reply yet)" if s.status != "working" else (s.live_detail or "working…"))
        if s.queued_count:
            last = f"{s.queued_count} queued · {last}"
        if s.status != "working" and link.get("status") in ("waiting", "open"):
            last = "waits its turn" if link["status"] == "waiting" else "waits for its smaller chats"
        used = 2 + 7 + 3 + _vis_len(proj) + 3 + len(pad) + _vis_len(title) + 3
        last = _fit_plain(" ".join(last.split()), max(8, room - used))
        items.append((
            s.session_key,
            f"{mark}{_STATUS_WORD[s.status]}{s.status:<7}{RESET}{C_MUTED} · {proj} / {RESET}{pad}{title}"
            f"{C_MUTED} · {last}{RESET}",
        ))
    arch_list = ctx.engine.store.list_archived_chats(ctx.cwd)
    if arch_list:
        items.append((
            "__ARCHIVED__",
            f"  ▸ Archived chats ({len(arch_list)})  {C_MUTED}browse, restore, or pull context{RESET}",
        ))
        items.append(("__UNARCHIVE__", f"  ↺ Restore last archived chat: {arch_list[0].title[:28]}"))
    return items


async def _ask_reply(title: str) -> str:
    """One inline line under the list: the short reply Tab sends to a chat you are not in."""
    from prompt_toolkit import PromptSession
    from prompt_toolkit.formatted_text import ANSI

    try:
        return await PromptSession().prompt_async(ANSI(f"  {C_MUTED}reply to{RESET} {title} {C_ACCENT}{BOLD}❯{RESET} "))
    except (EOFError, KeyboardInterrupt):
        return ""


async def pick_and_switch_session_async(ctx: CommandContext) -> None:
    """Cross-project inline session switcher (^O / /switch / /c). Tab sends a short reply to the highlighted chat
    without leaving this one, then the list comes back on the same row."""
    cur_skey = session_key(ctx.cwd, ctx.chat_id)
    by_key: dict[str, object] = {}

    def _build_items() -> list[tuple[str, str]]:
        by_key.clear()
        return chat_items(ctx, by_key)

    def _reset_order() -> list[tuple[str, str]]:
        ctx.engine.store.set_chat_order([], ctx.sessions.state)
        return _build_items()

    focus: str | None = None
    while True:
        picked, pressed = await inline_select_async(
            "chats (Tab reply · ^X archive · ^P projects)",
            _build_items(),
            expect_keys=("ctrl-x", "ctrl-p", "tab"),
            fixed_keys=frozenset({"__NEW__", "__ARCHIVED__", "__UNARCHIVE__"}),
            on_reorder=lambda order: ctx.engine.store.set_chat_order(order, ctx.sessions.state),
            on_reset=_reset_order,
            initial_key=focus,
        )
        if pressed != "tab":
            break
        sel = by_key.get(picked or "")
        if sel is None:  # Tab on "+ New chat" or the archive rows: nothing to reply to
            focus = picked
            continue
        title = " ".join(sel.title.split()) or "new chat"  # type: ignore[attr-defined]
        reply = (await _ask_reply(title)).strip()
        if reply:
            status, _, _ = ctx.runtime.submit(sel.project_dir, sel.chat_id, reply)  # type: ignore[attr-defined]
            what = "queued for" if status == "queued" else "sent to"
            print(f"  {C_MUTED}↳ {what}{RESET} {title}{C_MUTED}: {reply[:60]}{RESET}")
        focus = picked
    if pressed == "ctrl-p":  # ^O ^P: projects, without taking ^P from readline at the prompt
        await pick_project_async(ctx)
        return
    if not picked:
        return
    if picked == "__ARCHIVED__":
        await pick_archived_chat_async(ctx)
        return
    if picked == "__UNARCHIVE__":
        restored = ctx.engine.store.unarchive_last_chat(ctx.cwd, ctx.sessions.state)
        if restored:
            ctx.chat_id = restored
            _invalidate_toolbar_cache()
            print(f"{C_ACCENT}  restored ▸ {ctx.engine.store.get_chat_title(ctx.cwd, ctx.chat_id)}{RESET}")
            ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return
    if picked == "__NEW__":
        ctx.chat_id = ctx.engine.store.create_chat(ctx.cwd, ctx.sessions.state)
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return

    sel = by_key.get(picked)
    if sel is None:
        return
    if pressed == "ctrl-x":
        if ctx.runtime.is_running(sel.session_key):  # type: ignore[attr-defined]
            print(f"{C_WARN}  cannot archive a working session — stop it first with ^C{RESET}")
            return
        old_t = ctx.engine.store.get_chat_title(sel.project_dir, sel.chat_id)  # type: ignore[attr-defined]
        next_cid = ctx.engine.store.archive_chat(sel.project_dir, sel.chat_id, ctx.sessions.state)  # type: ignore[attr-defined]
        # ^O no longer lists an archived chat, so its unread note would sit in the dock for good
        ctx.sessions.mark_unread(sel.project_dir, sel.chat_id, False)  # type: ignore[attr-defined]
        print(f"{C_WARN}  archived ▸ {old_t}  (/unarchive to restore){RESET}")
        if sel.session_key == cur_skey:  # type: ignore[attr-defined]
            ctx.chat_id = next_cid
            ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return

    open_chat(ctx, sel.project_dir, sel.chat_id)  # type: ignore[attr-defined]


def open_chat(ctx: CommandContext, project: Path, chat_id: str) -> None:
    """Put this chat on screen, in its own project."""
    if project != ctx.cwd:
        os.chdir(project)
        ctx.cwd = project
        ctx.engine.store.record_project_visit(project, ctx.sessions.state)
    ctx.chat_id = chat_id
    ctx.engine.store.set_active_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
    _invalidate_toolbar_cache()
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)


async def pick_archived_chat_async(ctx: CommandContext) -> None:
    """Browse archived chats in current project: restore, pull context, or read log."""
    store = ctx.engine.store
    arch = store.list_archived_chats(ctx.cwd)
    if not arch:
        print(f"{C_MUTED}  no archived chats in this project{RESET}")
        return
    items = [
        (c.chat_id, f"  {_pad(c.title, 36)}  {C_MUTED}{c.turns}t · {lane_name(c.last_agent) or '—'} · {c.chat_id}{RESET}")
        for c in arch
    ]
    cid, _ = await inline_select_async(f"archived chats ({len(arch)})", items)
    if not cid:
        return
    title = store.get_chat_title(ctx.cwd, cid)
    act, _ = await inline_select_async(
        f"archived · {title[:32]}",
        [
            ("pull", "Pull context into current chat (keep archived)"),
            ("restore", "Restore & switch to this chat"),
            ("log", "Read last 5 turns here (read-only)"),
        ],
    )
    if not act:
        return
    if act == "restore":
        store.unarchive_chat(ctx.cwd, cid, ctx.sessions.state)
        ctx.chat_id = cid
        _invalidate_toolbar_cache()
        print(f"{C_OK}  ✓ restored ▸ {title}{RESET}")
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return
    if act == "pull":
        pkt = store.export_chat_context(ctx.cwd, cid)
        turn_n = len(store.load_turns(ctx.cwd, chat_id=ctx.chat_id))
        store.append_ledger_events(
            ctx.cwd,
            [StateEvent(turn_n, "fact", f"archived:{cid}", pkt[:180], "user")],
            chat_id=ctx.chat_id,
        )
        print(f"{C_OK}  ✓ pulled context from archived `{title}` into this chat{RESET}")
        return
    if act == "log":
        turns = store.load_turns(ctx.cwd, chat_id=cid, limit=5)
        for n, t in enumerate(turns, 1):
            print(f"\n{C_MUTED}── archived {title[:24]} · turn {n}/{len(turns)} · {lane_name(t.agent)} ──{RESET}")
            print(f"{C_ACCENT}❯{RESET} {BOLD}{collapse(t.prompt).strip()}{RESET}")
            print(render_markdown_ansi(t.response.strip() or "_(no response)_"))


async def browse_folders_async(start_dir: Path) -> Path | None:
    """Folder browser inside the shell's event loop (the fzf-less fallback of `_browse_folders` cannot run there)."""
    cur = start_dir.expanduser().resolve()
    while True:
        picked, _ = await inline_select_async(f"browse · {_short_cwd_for(cur)}", _browse_items(cur), max_visible=14)
        nxt, done = _browse_step(cur, picked)
        if done:
            return nxt
        cur = nxt  # type: ignore[assignment]


async def pick_project_async(ctx: CommandContext) -> None:
    def _build_items() -> list[tuple[str, str]]:
        projects = ctx.engine.store.discover_projects(ctx.sessions.state)
        items: list[tuple[str, str]] = [("__BROWSE__", "+ Browse folders...")]
        items.extend((str(p), ("▸ " if p == ctx.cwd else "  ") + p.name) for p in projects)
        return items

    def _reset_order() -> list[tuple[str, str]]:
        ctx.engine.store.set_project_order([], ctx.sessions.state)
        return _build_items()

    picked, _ = await inline_select_async(
        "project",
        _build_items(),
        number_shortcuts=True,
        fixed_keys=frozenset({"__BROWSE__"}),
        on_reorder=lambda order: ctx.engine.store.set_project_order(order, ctx.sessions.state),
        on_reset=_reset_order,
    )
    if picked == "__BROWSE__":
        chosen = await browse_folders_async(ctx.cwd)
        picked = str(chosen) if chosen is not None else None
    if picked and Path(picked).is_dir():
        target = Path(picked).resolve()
        os.chdir(target)
        ctx.cwd = target
        ctx.engine.store.record_project_visit(target, ctx.sessions.state)
        ctx.chat_id = ctx.engine.store.get_active_chat(target, ctx.sessions.state)
        _invalidate_toolbar_cache()
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)


def pick_agent_or_setting(ctx: CommandContext) -> None:
    """Flat 1-step quick switcher for the current session only."""
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    probed = ctx.engine.probe_runtimes()
    cur_agent = cfg.agent
    cur_model = cfg.model or "default"
    items: list[tuple[str, str]] = [
        ("auto", f"{'▸ ' if cur_agent is None else '  '}auto         smart triage (sticky coding chat + local Q&A)"),
    ]
    for r in probed:
        if r.name == "gemini":
            continue
        mark = "▸ " if cur_agent == r.name else "  "
        st = "ready" if r.available else "down "
        q = f" · {r.d7_rem:.0f}% 7d" if r.d7_rem is not None else ""
        items.append((f"agent:{r.name}", f"{mark}{r.name:<12} [{st}]{q}"))

    items.extend([
        ("__MODE__", f"  ⚙ mode       [{cfg.mode}]  — build vs read-only plan/architect/ask"),
        ("__MODEL__", f"  ⚙ model      [{cur_model}]  — pin model override"),
        ("__EFFORT__", f"  ⚙ effort     [{cfg.effort}]  — auto / low / medium / high / xhigh / max"),
    ])

    picked, _ = _fzf_pick("switch agent or setting", items, hint="/route claude sonnet high")
    if not picked:
        return
    from rat.models import get_model_effort, set_model_effort

    if picked == "auto":
        new_ef = get_model_effort(ctx.sessions.state, None, None, cfg.effort)
        new_cfg = SessionConfig(None, None, cfg.mode, new_ef)
    elif picked.startswith("agent:"):
        new_ag = picked.split(":", 1)[1]
        new_mod = cfg.model if new_ag == cur_agent else None
        new_ef = get_model_effort(ctx.sessions.state, new_ag, new_mod, cfg.effort)
        new_cfg = SessionConfig(new_ag, new_mod, cfg.mode, new_ef)
    elif picked == "__MODE__":
        pm = _pick_mode(cfg.mode)
        if not pm:
            return
        new_cfg = SessionConfig(cfg.agent, cfg.model, pm, cfg.effort)
    elif picked == "__MODEL__":
        pmod = _pick_model(cur_agent, cfg.model, ctx.sessions)
        if pmod is None:
            return
        new_mod = None if pmod == "default" else pmod
        new_ef = get_model_effort(ctx.sessions.state, cfg.agent, new_mod, cfg.effort)
        new_cfg = SessionConfig(cfg.agent, new_mod, cfg.mode, new_ef)
    elif picked == "__EFFORT__":
        peff = _pick_effort(cfg.effort)
        if not peff:
            return
        set_model_effort(ctx.sessions.state, cfg.agent, cfg.model, peff)
        ctx.sessions.state.effort = peff
        new_cfg = SessionConfig(cfg.agent, cfg.model, cfg.mode, peff)
    else:
        return

    ctx.sessions.set_config(ctx.cwd, ctx.chat_id, new_cfg)
    _invalidate_toolbar_cache()
    m_lbl = f" · {new_cfg.model}" if new_cfg.model else ""
    print(f"{C_ACCENT}  route ▸ {new_cfg.agent or 'auto'}{m_lbl} [{new_cfg.mode} · {new_cfg.effort}]{RESET}")


def pick_project(ctx: CommandContext) -> None:
    projects = ctx.engine.store.discover_projects(ctx.sessions.state)
    items: list[tuple[str, str]] = [("__BROWSE__", "+ Browse folders...")]
    items.extend((str(p), ("▸ " if p == ctx.cwd else "  ") + p.name) for p in projects)
    picked, _ = _fzf_pick("project", items, hint="/cd <folder>")
    if picked == "__BROWSE__":
        chosen = _browse_folders(ctx.cwd)
        picked = str(chosen) if chosen is not None else None
    if picked and Path(picked).is_dir():
        target = Path(picked).resolve()
        os.chdir(target)
        ctx.cwd = target
        ctx.engine.store.record_project_visit(target, ctx.sessions.state)
        ctx.chat_id = ctx.engine.store.get_active_chat(target, ctx.sessions.state)
        _invalidate_toolbar_cache()
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)


# Interactive twins of plain commands: the shell runs these inline pickers instead of the fzf/print versions.
# Names are looked up at call time, so tests can replace the picker functions above.

@interactive("/c", "/chats", "/switch")
async def _ia_switch(line: str, ctx: CommandContext) -> CommandResult:
    await pick_and_switch_session_async(ctx)
    return CommandResult()


@interactive("/archived")
async def _ia_archived(line: str, ctx: CommandContext) -> CommandResult:
    await pick_archived_chat_async(ctx)
    return CommandResult()


@interactive("/p", "/project")
async def _ia_project(line: str, ctx: CommandContext) -> CommandResult:
    await pick_project_async(ctx)
    return CommandResult()


@interactive("/agent")
async def _ia_agent(line: str, ctx: CommandContext) -> CommandResult:
    await pick_agent_or_setting_async(ctx)
    return CommandResult()


@interactive("/fix-chat", "/doctor")
async def _ia_doctor(line: str, ctx: CommandContext) -> CommandResult:
    await run_doctor_async(ctx)
    return CommandResult()


@interactive("/pin", args=("/pin",))
async def _ia_pin(line: str, ctx: CommandContext) -> CommandResult:
    pinned = await pin_prompt_slices_async(ctx, line[4:].strip())
    return CommandResult(ready_prompt=pinned or None)
