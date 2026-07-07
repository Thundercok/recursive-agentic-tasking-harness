"""Interactive inline pickers: sessions, projects, archived chats, agent settings, doctor, smart tray."""
from __future__ import annotations

import os
from pathlib import Path

from rat_core.commands.helpers import _browse_folders, _fzf_pick, _pick_effort, _pick_mode, _pick_model
from rat_core.commands.types import CommandContext
from rat_core.ledger import StateEvent
from rat_core.picker import inline_agent_palette_async, inline_multiselect_async, inline_select_async
from rat_core.session import SessionConfig, session_key
from rat_core.token_diet import scout_candidate_targets
from rat_core.ui import _invalidate_toolbar_cache, _short_model_name, render_markdown_ansi


async def pick_agent_or_setting_async(ctx: CommandContext) -> None:
    """Unified 1-screen borderless inline palette for runtime, model, mode, and effort."""
    new_cfg = await inline_agent_palette_async(ctx.engine, ctx.sessions, ctx.cwd, ctx.chat_id)
    if new_cfg is None:
        return
    ctx.sessions.set_config(ctx.cwd, ctx.chat_id, new_cfg)
    _invalidate_toolbar_cache()
    m_lbl = f" · {new_cfg.model}" if new_cfg.model else ""
    print(f"\033[36m  route ▸ {new_cfg.agent or 'auto'}{m_lbl} [{new_cfg.mode} · {new_cfg.effort}]\033[0m")


async def run_doctor_async(ctx: CommandContext) -> None:
    """Guided 1-key recovery for bloat, sludge, spinning, or thrashing."""
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
    h = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
    skey = session_key(ctx.cwd, ctx.chat_id)
    col = {"ok": "32", "drifting": "33", "rot": "31"}[h.level]
    print(f"  \033[{col}m♥ {h.score}% ({h.syndrome})\033[0m \033[2m· {h.reason}\033[0m")

    all_opts: dict[str, tuple[str, str]] = {
        "trim": ("trim", "Trim tool sludge in-place (/trim · 0 quota, keep this chat)"),
        "rewind": ("rewind", "Rewind last turn (/rewind 1 · clear from model memory)"),
        "plan": ("plan", "Switch to read-only plan mode (/plan)"),
        "handoff": ("handoff", "Full /handoff to fresh chat"),
        "keep": ("keep", "Keep chatting as-is"),
    }
    order = ["trim", "rewind", "plan", "handoff", "keep"]
    if h.syndrome in ("spinning", "thrashing"):
        order = ["rewind", "plan", "trim", "handoff", "keep"]
    elif h.syndrome == "bloat":
        order = ["handoff", "trim", "rewind", "plan", "keep"]

    opts = [all_opts[k] for k in order]
    pick_h, _ = await inline_select_async(f"doctor · {h.syndrome}", opts)
    if not pick_h or pick_h == "keep":
        return
    if pick_h == "trim":
        before_t, after_t = ctx.engine.trim_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
        ctx.dismissed_rot_chats.discard(skey)
        _invalidate_toolbar_cache()
        print(f"\033[32m  ✓ trimmed ~{before_t // 1000}k -> ~{after_t} tok\033[0m")
    elif pick_h == "rewind":
        from rat_core.commands.dispatch import dispatch_command

        dispatch_command("/rewind 1", ctx)
    elif pick_h == "plan":
        ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, cfg.model, "plan", cfg.effort))
        _invalidate_toolbar_cache()
        print("\033[33m  mode ▸ plan (read-only)\033[0m")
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
        print(f"\033[38;5;114m  ✓ compacted ~{pkt.tokens_before // 1000}k -> ~{pkt.tokens_after} tok\033[0m")
        print(render_markdown_ansi(pkt.summary))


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
            print("\033[2m  (no matching symbols, git diffs, or tracebacks found)\033[0m")
            return None
        print("\033[2m  (no matching repo symbols found — sending raw prompt)\033[0m")
        return clean or None

    badges = {
        "traceback": "\033[31m[err]\033[0m ",
        "diff": "\033[33m[diff]\033[0m",
        "caller": "\033[35m[call]\033[0m",
        "symbol": "\033[36m[sym]\033[0m ",
        "file": "\033[2m[file]\033[0m",
    }
    by_key: dict[str, object] = {}
    choices: list[tuple[str, str]] = []
    pre: set[str] = set()
    for idx_h, h in enumerate(hits):
        k = f"hit:{idx_h}"
        by_key[k] = h
        sym_s = f"#{h.symbol}" if h.symbol else ""
        b = badges.get(h.source, "\033[2m[ref]\033[0m ")
        prev_s = f"  \033[2m{h.preview[:42]}\033[0m" if h.preview else ""
        choices.append((k, f"{b} @{h.rel_path}{sym_s} \033[2m(L{h.start_line}-{h.end_line})\033[0m{prev_s}"))
        if h.score >= 12 and len(pre) < 2:
            pre.add(k)
    if not for_draft:
        choices.append(("__RAW__", "Send raw prompt (let agent search)"))

    picked_keys = await inline_multiselect_async("⚡ smart context tray", choices, preselected=pre)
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
        print(f"  \033[36m+ pinned into draft:\033[0m {' '.join(refs)}")
        return new_draft

    ctx.engine.store.record_diet_savings(ctx.sessions.state, "slice_saved_tokens", est_save)
    return (
        f"{clean} {' '.join(refs)}\n"
        "[PINNED SCOPE: Focus on attached slices first; skip broad repo search unless needed.]"
    ).strip()


async def pick_and_switch_session_async(ctx: CommandContext) -> None:
    """Cross-project inline session switcher (^O / /switch / /c)."""
    cur_skey = session_key(ctx.cwd, ctx.chat_id)
    summaries = ctx.sessions.list_all_sessions(ctx.cwd, ctx.runtime.active_statuses())
    items: list[tuple[str, str]] = [("__NEW__", f"  + New chat in {ctx.cwd.name}")]
    by_key: dict[str, object] = {}
    for s in summaries:
        by_key[s.session_key] = s
        mark = "▸" if s.session_key == cur_skey else " "
        badge = {
            "working": "\033[36m● working\033[0m",
            "unread": "\033[32m◆ unread \033[0m",
            "error": "\033[31m✕ error  \033[0m",
            "ready": "\033[2m○ ready  \033[0m",
        }[s.status]
        ag = s.config.agent or "auto"
        ms = _short_model_name(s.config.model)
        ag_lbl = f"{ag}·{ms}" if ms else ag
        q_lbl = f" · \033[33mq:{s.queued_count}\033[0m" if s.queued_count else ""
        items.append(
            (
                s.session_key,
                f"{mark} {badge}  {s.project_dir.name}/{s.title[:26]:<26}  \033[2m{ag_lbl} [{s.config.mode}] · {s.turns}t\033[0m{q_lbl}",
            )
        )

    arch_list = ctx.engine.store.list_archived_chats(ctx.cwd)
    if arch_list:
        items.append((
            "__ARCHIVED__",
            f"  📦 Archived chats ({len(arch_list)})  \033[38;5;245mbrowse, restore, or pull context\033[0m",
        ))

    picked, pressed = await inline_select_async("switch session (^X archive)", items, expect_keys=("ctrl-x",))
    if not picked:
        return
    if picked == "__ARCHIVED__":
        await pick_archived_chat_async(ctx)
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
            print("\033[33m  cannot archive a working session — stop it first with ^C\033[0m")
            return
        old_t = ctx.engine.store.get_chat_title(sel.project_dir, sel.chat_id)  # type: ignore[attr-defined]
        next_cid = ctx.engine.store.archive_chat(sel.project_dir, sel.chat_id, ctx.sessions.state)  # type: ignore[attr-defined]
        print(f"\033[33m  archived ▸ {old_t}  (/unarchive to restore)\033[0m")
        if sel.session_key == cur_skey:  # type: ignore[attr-defined]
            ctx.chat_id = next_cid
            ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return

    target_proj = sel.project_dir  # type: ignore[attr-defined]
    target_cid = sel.chat_id  # type: ignore[attr-defined]
    if target_proj != ctx.cwd:
        os.chdir(target_proj)
        ctx.cwd = target_proj
        ctx.engine.store.record_project_visit(target_proj, ctx.sessions.state)
    ctx.chat_id = target_cid
    ctx.engine.store.set_active_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
    _invalidate_toolbar_cache()
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)


async def pick_archived_chat_async(ctx: CommandContext) -> None:
    """Browse archived chats in current project: restore, pull context, or read log."""
    store = ctx.engine.store
    arch = store.list_archived_chats(ctx.cwd)
    if not arch:
        print("\033[38;5;245m  no archived chats in this project\033[0m")
        return
    items = [
        (c.chat_id, f"  {c.title[:36]:<36}  \033[38;5;245m{c.turns}t · {c.last_agent or '—'} · {c.chat_id}\033[0m")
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
        print(f"\033[38;5;114m  ✓ restored ▸ {title}\033[0m")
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
        print(f"\033[38;5;114m  ✓ pulled context from archived `{title}` into current chat ledger\033[0m")
        return
    if act == "log":
        turns = store.load_turns(ctx.cwd, chat_id=cid, limit=5)
        for n, t in enumerate(turns, 1):
            print(f"\n\033[38;5;245m── archived {title[:24]} · turn {n}/{len(turns)} · {t.agent} ──\033[0m")
            print(f"\033[38;5;81m❯\033[0m \033[1m{t.prompt.strip()}\033[0m")
            print(render_markdown_ansi(t.response.strip() or "_(no response)_"))


async def pick_project_async(ctx: CommandContext) -> None:
    projects = ctx.engine.store.discover_projects(ctx.sessions.state)
    items: list[tuple[str, str]] = [("__BROWSE__", "+ Browse folders...")]
    items.extend((str(p), ("▸ " if p == ctx.cwd else "  ") + p.name) for p in projects)
    picked, _ = await inline_select_async("project", items)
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
        ("__EFFORT__", f"  ⚙ effort     [{cfg.effort}]  — low / medium / high / xhigh / max"),
    ])

    picked, _ = _fzf_pick("switch agent or setting", items)
    if not picked:
        return
    if picked == "auto":
        new_cfg = SessionConfig(None, None, cfg.mode, cfg.effort)
    elif picked.startswith("agent:"):
        new_ag = picked.split(":", 1)[1]
        new_mod = cfg.model if new_ag == cur_agent else None
        new_cfg = SessionConfig(new_ag, new_mod, cfg.mode, cfg.effort)
    elif picked == "__MODE__":
        pm = _pick_mode(cfg.mode)
        if not pm:
            return
        new_cfg = SessionConfig(cfg.agent, cfg.model, pm, cfg.effort)
    elif picked == "__MODEL__":
        pmod = _pick_model(cur_agent, cfg.model, ctx.sessions)
        if pmod is None:
            return
        new_cfg = SessionConfig(cfg.agent, None if pmod == "default" else pmod, cfg.mode, cfg.effort)
    elif picked == "__EFFORT__":
        peff = _pick_effort(cfg.effort)
        if not peff:
            return
        new_cfg = SessionConfig(cfg.agent, cfg.model, cfg.mode, peff)
    else:
        return

    ctx.sessions.set_config(ctx.cwd, ctx.chat_id, new_cfg)
    _invalidate_toolbar_cache()
    m_lbl = f" · {new_cfg.model}" if new_cfg.model else ""
    print(f"\033[36m  route ▸ {new_cfg.agent or 'auto'}{m_lbl} [{new_cfg.mode} · {new_cfg.effort}]\033[0m")


async def run_doctor_async(ctx: CommandContext) -> None:
    """Guided 1-key recovery for bloat, sludge, spinning, or thrashing."""
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
    h = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
    skey = session_key(ctx.cwd, ctx.chat_id)
    col = {"ok": "32", "drifting": "33", "rot": "31"}[h.level]
    print(f"  \033[{col}m♥ {h.score}% ({h.syndrome})\033[0m \033[2m· {h.reason}\033[0m")

    all_opts: dict[str, tuple[str, str]] = {
        "trim": ("trim", "Trim tool sludge in-place (/trim · 0 quota, keep this chat)"),
        "rewind": ("rewind", "Rewind last turn (/rewind 1 · clear from model memory)"),
        "plan": ("plan", "Switch to read-only plan mode (/plan)"),
        "handoff": ("handoff", "Full /handoff to fresh chat"),
        "keep": ("keep", "Keep chatting as-is"),
    }
    order = ["trim", "rewind", "plan", "handoff", "keep"]
    if h.syndrome in ("spinning", "thrashing"):
        order = ["rewind", "plan", "trim", "handoff", "keep"]
    elif h.syndrome == "bloat":
        order = ["handoff", "trim", "rewind", "plan", "keep"]

    opts = [all_opts[k] for k in order]
    pick_h, _ = await inline_select_async(f"doctor · {h.syndrome}", opts)
    if not pick_h or pick_h == "keep":
        return
    if pick_h == "trim":
        before_t, after_t = ctx.engine.trim_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
        ctx.dismissed_rot_chats.discard(skey)
        _invalidate_toolbar_cache()
        print(f"\033[32m  ✓ trimmed ~{before_t // 1000}k -> ~{after_t} tok\033[0m")
    elif pick_h == "rewind":
        from rat_core.commands.dispatch import dispatch_command

        dispatch_command("/rewind 1", ctx)
    elif pick_h == "plan":
        ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, cfg.model, "plan", cfg.effort))
        _invalidate_toolbar_cache()
        print("\033[33m  mode ▸ plan (read-only)\033[0m")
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
        print(f"\033[38;5;114m  ✓ compacted ~{pkt.tokens_before // 1000}k -> ~{pkt.tokens_after} tok\033[0m")
        print(render_markdown_ansi(pkt.summary))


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
            print("\033[2m  (no matching symbols, git diffs, or tracebacks found)\033[0m")
            return None
        print("\033[2m  (no matching repo symbols found — sending raw prompt)\033[0m")
        return clean or None

    badges = {
        "traceback": "\033[31m[err]\033[0m ",
        "diff": "\033[33m[diff]\033[0m",
        "caller": "\033[35m[call]\033[0m",
        "symbol": "\033[36m[sym]\033[0m ",
        "file": "\033[2m[file]\033[0m",
    }
    by_key: dict[str, object] = {}
    choices: list[tuple[str, str]] = []
    pre: set[str] = set()
    for idx_h, h in enumerate(hits):
        k = f"hit:{idx_h}"
        by_key[k] = h
        sym_s = f"#{h.symbol}" if h.symbol else ""
        b = badges.get(h.source, "\033[2m[ref]\033[0m ")
        prev_s = f"  \033[2m{h.preview[:42]}\033[0m" if h.preview else ""
        choices.append((k, f"{b} @{h.rel_path}{sym_s} \033[2m(L{h.start_line}-{h.end_line})\033[0m{prev_s}"))
        if h.score >= 12 and len(pre) < 2:
            pre.add(k)
    if not for_draft:
        choices.append(("__RAW__", "Send raw prompt (let agent search)"))

    picked_keys = await inline_multiselect_async("⚡ smart context tray", choices, preselected=pre)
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
        print(f"  \033[36m+ pinned into draft:\033[0m {' '.join(refs)}")
        return new_draft

    ctx.engine.store.record_diet_savings(ctx.sessions.state, "slice_saved_tokens", est_save)
    return (
        f"{clean} {' '.join(refs)}\n"
        "[PINNED SCOPE: Focus on attached slices first; skip broad repo search unless needed.]"
    ).strip()


def pick_and_switch_session(ctx: CommandContext) -> None:
    """Cross-project session switcher (^O / /switch / /c)."""
    cur_skey = session_key(ctx.cwd, ctx.chat_id)
    summaries = ctx.sessions.list_all_sessions(ctx.cwd, ctx.runtime.active_statuses())
    items: list[tuple[str, str]] = [("__NEW__", f"  + New chat in {ctx.cwd.name}")]
    by_key: dict[str, object] = {}
    for s in summaries:
        by_key[s.session_key] = s
        mark = "▸" if s.session_key == cur_skey else " "
        badge = {
            "working": "\033[36m● working\033[0m",
            "unread": "\033[32m◆ unread \033[0m",
            "error": "\033[31m✕ error  \033[0m",
            "ready": "\033[2m○ ready  \033[0m",
        }[s.status]
        ag = s.config.agent or "auto"
        ms = _short_model_name(s.config.model)
        ag_lbl = f"{ag}·{ms}" if ms else ag
        q_lbl = f" · \033[33mq:{s.queued_count}\033[0m" if s.queued_count else ""
        items.append(
            (
                s.session_key,
                f"{mark} {badge}  {s.project_dir.name}/{s.title[:26]:<26}  \033[2m{ag_lbl} [{s.config.mode}] · {s.turns}t\033[0m{q_lbl}",
            )
        )

    picked, pressed = _fzf_pick(
        "switch session [Enter open · ^X archive]",
        items,
        expect_keys=("ctrl-x",),
    )
    if not picked:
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
            print("\033[33m  cannot archive a working session — stop it first with ^C\033[0m")
            return
        old_t = ctx.engine.store.get_chat_title(sel.project_dir, sel.chat_id)  # type: ignore[attr-defined]
        next_cid = ctx.engine.store.archive_chat(sel.project_dir, sel.chat_id, ctx.sessions.state)  # type: ignore[attr-defined]
        print(f"\033[33m  archived ▸ {old_t}  (/unarchive to restore)\033[0m")
        if sel.session_key == cur_skey:  # type: ignore[attr-defined]
            ctx.chat_id = next_cid
            ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return

    target_proj = sel.project_dir  # type: ignore[attr-defined]
    target_cid = sel.chat_id  # type: ignore[attr-defined]
    if target_proj != ctx.cwd:
        os.chdir(target_proj)
        ctx.cwd = target_proj
        ctx.engine.store.record_project_visit(target_proj, ctx.sessions.state)
    ctx.chat_id = target_cid
    ctx.engine.store.set_active_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
    _invalidate_toolbar_cache()
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)


async def pick_archived_chat_async(ctx: CommandContext) -> None:
    """Browse archived chats in current project: restore, pull context, or read log."""
    store = ctx.engine.store
    arch = store.list_archived_chats(ctx.cwd)
    if not arch:
        print("\033[38;5;245m  no archived chats in this project\033[0m")
        return
    items = [
        (c.chat_id, f"  {c.title[:36]:<36}  \033[38;5;245m{c.turns}t · {c.last_agent or '—'} · {c.chat_id}\033[0m")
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
        print(f"\033[38;5;114m  ✓ restored ▸ {title}\033[0m")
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
        print(f"\033[38;5;114m  ✓ pulled context from archived `{title}` into current chat ledger\033[0m")
        return
    if act == "log":
        turns = store.load_turns(ctx.cwd, chat_id=cid, limit=5)
        for n, t in enumerate(turns, 1):
            print(f"\n\033[38;5;245m── archived {title[:24]} · turn {n}/{len(turns)} · {t.agent} ──\033[0m")
            print(f"\033[38;5;81m❯\033[0m \033[1m{t.prompt.strip()}\033[0m")
            print(render_markdown_ansi(t.response.strip() or "_(no response)_"))


def pick_project(ctx: CommandContext) -> None:
    projects = ctx.engine.store.discover_projects(ctx.sessions.state)
    items: list[tuple[str, str]] = [("__BROWSE__", "+ Browse folders...")]
    items.extend((str(p), ("▸ " if p == ctx.cwd else "  ") + p.name) for p in projects)
    picked, _ = _fzf_pick("project", items)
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
