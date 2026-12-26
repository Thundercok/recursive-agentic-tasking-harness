"""Slash commands: projects, chats, archive, queue, ledger, history."""
from __future__ import annotations

import os
import sys
from pathlib import Path


from rat.pastes import collapse
from rat.commands.helpers import _short_cwd_for, typed_path
from rat.ui.theme import _pad
from rat.commands.pickers import chat_items, pick_project
from rat.commands.types import CommandContext, CommandResult
from rat.lanes import lane_name
from rat.ledger import StateEvent, replay_ledger
from rat.runlog import read_entries
from rat.session import session_key
from rat.ui import _invalidate_toolbar_cache, render_markdown_ansi, render_reply_ansi
from rat.ui.text import visible_controls
from rat.worktree import git_toplevel, undo_patch
from rat.commands.registry import command, interactive
from rat.style import BOLD, C_ACCENT, C_ARCH, C_ERROR, C_MUTED, C_OK, C_WARN, RESET


@command("/q", "/quit", "/exit", "exit", "quit")
def _cmd_q(line: str, ctx: CommandContext) -> CommandResult | None:
    wc = ctx.runtime.working_count()
    if wc > 0 and not ctx.confirm_exit:
        ctx.confirm_exit = True
        print(f"{C_WARN}  {wc} session(s) still working — type /quit or press ^D again to stop & exit{RESET}")
        return CommandResult()
    ctx.runtime.cancel_all()
    return CommandResult(exit_code=0)


@command("/sleep", "/park", args=("/sleep", "/park"))
def _cmd_sleep(line: str, ctx: CommandContext) -> CommandResult | None:
    """Drain active turns up to timeout, checkpoint all chats to parked.json, and exit."""
    import math

    from rat.park import DEFAULT_DRAIN_TIMEOUT_S, format_park_report, park_and_checkpoint

    parts = line.split(maxsplit=1)
    timeout_s = DEFAULT_DRAIN_TIMEOUT_S
    if len(parts) > 1 and parts[1].strip():
        raw = parts[1].strip()
        try:
            timeout_s = float(raw)
        except ValueError:
            print(f"{C_WARN}  usage: /sleep [seconds] (got {raw!r}){RESET}")
            return CommandResult()
        if not math.isfinite(timeout_s) or timeout_s < 0:
            print(f"{C_WARN}  usage: /sleep [seconds] (must be >= 0){RESET}")
            return CommandResult()
    report = park_and_checkpoint(ctx, timeout_s=timeout_s, emit=print)
    for msg in format_park_report(report):
        print(msg)
    ctx.parked = True
    return CommandResult(exit_code=0)


@command("/clear", "/cls", "clear", "cls")
def _cmd_clear(line: str, ctx: CommandContext) -> CommandResult | None:
    print("\033[2J\033[H", end="", flush=True)
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    return CommandResult()


@command("/cd", args=("/cd",))
def _cmd_cd(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    arg = typed_path(line[4:])
    if not arg:
        print(f"{C_WARN}  usage: /cd <folder>{RESET}")
        return CommandResult()
    target = Path(arg).expanduser()
    if target.is_dir():
        resolved = store.add_project(target, ctx.sessions.state)
        os.chdir(resolved)
        ctx.cwd = resolved
        ctx.chat_id = store.get_active_chat(resolved, ctx.sessions.state)
        _invalidate_toolbar_cache()
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    else:
        print(f"{C_ERROR}  not a directory: {target}{RESET}")
    return CommandResult()


@command("/ref")
def _cmd_ref(line: str, ctx: CommandContext) -> CommandResult | None:
    """Point at any file or folder on the machine; the path lands in your next prompt."""
    from rat.commands.pickers import ref_into_draft

    ref_into_draft(ctx)
    return CommandResult()


INBOX_DIR = Path.home() / "github" / "_inbox"


@command("/inbox")
def _cmd_inbox(line: str, ctx: CommandContext) -> CommandResult | None:
    """Projectless chats: a shared folder for chats that belong to no project."""
    INBOX_DIR.mkdir(parents=True, exist_ok=True)
    return _cmd_cd(f"/cd {INBOX_DIR}", ctx)


@command("/p", "/project")
def _cmd_p_pick(line: str, ctx: CommandContext) -> CommandResult | None:
    pick_project(ctx)
    return CommandResult()


@command(args=("/p", "/project"))
def _cmd_p_args(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    arg = line.split(maxsplit=1)[1].strip()
    if arg == "add" or arg.startswith("add "):
        raw_p = typed_path(arg[3:])
        target_p = Path(raw_p).expanduser() if raw_p else ctx.cwd
        try:
            added = store.add_project(target_p, ctx.sessions.state)
            os.chdir(added)
            ctx.cwd = added
            ctx.chat_id = store.get_active_chat(added, ctx.sessions.state)
            print(f"{C_ACCENT}  + added project ▸ {added.name} ({_short_cwd_for(added)}){RESET}")
            ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        except FileNotFoundError as exc:
            print(f"{C_ERROR}  {exc}{RESET}")
        return CommandResult()
    if arg.split(maxsplit=1)[0] in ("rm", "remove"):
        q = arg.split(maxsplit=1)[1].strip() if " " in arg else ""
        if not q:  # bare "/p rm" looked up a project called "rm" and then suggested /p add
            print(f"{C_WARN}  usage: /p rm <name or number>  (/p lists them){RESET}")
            return CommandResult()
        removed = store.remove_project(q, ctx.sessions.state)
        print(f"{C_WARN}  - removed project ▸ {removed.name}{RESET}" if removed
              else f"{C_ERROR}  no project `{q}` in the list{RESET}")
        return CommandResult()
    target = store.resolve_project(arg, ctx.sessions.state)
    if target:
        os.chdir(target)
        ctx.cwd = target
        store.record_project_visit(target, ctx.sessions.state)
        ctx.chat_id = store.get_active_chat(target, ctx.sessions.state)
        _invalidate_toolbar_cache()
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    else:
        print(f"{C_ERROR}  project not found (use `/p add <path>` to add one){RESET}")
    return CommandResult()


def note_session(ctx: CommandContext) -> None:
    """Call before each prompt: remembers the previous (project, chat) for /-."""
    cur = (ctx.cwd.resolve(), ctx.chat_id)
    if ctx.seen_session is not None and ctx.seen_session != cur:
        ctx.prev_session = ctx.seen_session
    ctx.seen_session = cur


def _previous_session(ctx: CommandContext) -> tuple[Path, str] | None:
    store = ctx.engine.store
    if ctx.prev_session is not None:
        proj, cid = ctx.prev_session
        archived = {c.chat_id for c in store.list_archived_chats(proj)} if proj.is_dir() else {cid}
        if proj.is_dir() and cid not in archived and (proj, cid) != (ctx.cwd.resolve(), ctx.chat_id):
            return ctx.prev_session
    # Fresh start: the most recently used other chat in this project.
    others = [c for c in store.list_chats(ctx.cwd) if c.chat_id != ctx.chat_id]
    if not others:
        return None
    last = max(others, key=lambda c: c.updated_at)
    return ctx.cwd.resolve(), last.chat_id


@command("/-", "/last")
def _cmd_last(line: str, ctx: CommandContext) -> CommandResult | None:
    """Jump to the previous chat, like `cd -` (Ctrl-^ does the same)."""
    target = _previous_session(ctx)
    if target is None:
        print(f"{C_MUTED}  no previous chat yet{RESET}")
        return CommandResult()
    proj, cid = target
    store = ctx.engine.store
    if proj != ctx.cwd.resolve():
        os.chdir(proj)
        ctx.cwd = proj
        store.record_project_visit(proj, ctx.sessions.state)
    ctx.chat_id = cid
    store.set_active_chat(ctx.cwd, cid, ctx.sessions.state)
    _invalidate_toolbar_cache()
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    return CommandResult()


@command("/c", "/chats", "/switch", args=("/chats", "/c", "/switch"))
def _cmd_c(line: str, ctx: CommandContext) -> CommandResult | None:
    parts = line.split(maxsplit=2)
    if len(parts) < 2:  # the shell opens the inline list (pickers._ia_switch); here, print its rows
        for key, label in chat_items(ctx):
            if not key.startswith("__"):
                print(label)
        print(f"{C_MUTED}  /chats <words> opens one · ^O in the shell{RESET}")
        return CommandResult()

    sub = parts[1].strip().lower()
    rest = parts[2].strip() if len(parts) > 2 else ""
    arg = line.split(maxsplit=1)[1].strip()
    store = ctx.engine.store

    if sub in ("archived", "arch"):
        return _cmd_archived("/archived", ctx)
    if sub == "unarchive" or sub == "restore":
        return _cmd_unarchive("/unarchive", ctx)
    if sub == "archive":
        return _cmd_archive("/archive", ctx)
    if sub == "recall":
        return _cmd_recall(f"/recall {rest}".strip(), ctx)
    if sub == "new":
        return _cmd_new(f"/new {rest}".strip(), ctx)
    if sub in ("list", "ls"):
        chats = store.list_chats(ctx.cwd)
        if not chats:
            print(f"{C_MUTED}  no chats in {ctx.cwd.name}{RESET}")
        else:
            for c in chats:
                mark = f"{C_ACCENT}▸{RESET}" if c.chat_id == ctx.chat_id else " "
                print(f"  {mark} {_pad(c.title, 38)}  {C_MUTED}{c.turns}t · {c.chat_id}{RESET}")
        return CommandResult()

    # Fuzzy-match active chats in the current project by title or chat_id
    from rat.picker import fuzzy_match_score

    best_chat = None
    best_score = -10**9
    for c in store.list_chats(ctx.cwd):
        sc = fuzzy_match_score(arg, f"{c.title} {c.chat_id}")
        if sc is not None and sc > best_score:
            best_score = sc
            best_chat = c
    if best_chat is None:
        print(f"{C_WARN}  no chat matching `{arg}` (try `/chats list`, `/chats archived`, or `/chats new`){RESET}")
        return CommandResult()
    ctx.chat_id = best_chat.chat_id
    store.set_active_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
    _invalidate_toolbar_cache()
    print(f"{C_ACCENT}  ▸ switched to {best_chat.title}{RESET}")
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    return CommandResult()


@command("/archive")
def _cmd_archive(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    if ctx.runtime.is_running(session_key(ctx.cwd, ctx.chat_id)):
        print(f"{C_WARN}  cannot archive while this session is working — stop it first with ^C{RESET}")
        return CommandResult()
    old_t = store.get_chat_title(ctx.cwd, ctx.chat_id)
    waiting = len(ctx.sessions.list_queue(ctx.cwd, ctx.chat_id))
    ctx.sessions.mark_unread(ctx.cwd, ctx.chat_id, False)
    ctx.chat_id = store.archive_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
    if waiting:  # they stay queued in the archived chat and do not run from here
        noun = "prompt" if waiting == 1 else "prompts"
        print(f"{C_WARN}  archived ▸ {old_t}  · its {waiting} queued {noun} wait there (/unarchive to restore and run them){RESET}")
    else:
        print(f"{C_WARN}  archived ▸ {old_t}  (/unarchive to restore){RESET}")
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    return CommandResult()


@command("/archived")
def _cmd_archived(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    arch = store.list_archived_chats(ctx.cwd)
    if not arch:
        print(f"{C_MUTED}  no archived chats in this project{RESET}")
    else:
        for c in arch:
            print(f"  {C_MUTED}○{RESET} {_pad(c.title, 40)}  {C_MUTED}{c.turns}t · {c.chat_id}{RESET}")
    return CommandResult()


@command("/recall", args=("/recall",))
def _cmd_recall(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    q = line[7:].strip()
    arch = store.list_archived_chats(ctx.cwd)
    if not arch:
        print(f"{C_MUTED}  no archived chats to recall in this project{RESET}")
        return CommandResult()
    target = next(
        (c for c in arch if q and (q.lower() in c.chat_id.lower() or q.lower() in c.title.lower())),
        None if q else arch[0],
    )
    if target is None:
        print(f"{C_MUTED}  no archived chat matches `{q}` · /archived lists them{RESET}")
        return CommandResult()
    pkt = store.export_chat_context(ctx.cwd, target.chat_id)
    turn_n = len(store.load_turns(ctx.cwd, chat_id=ctx.chat_id))
    store.append_ledger_events(
        ctx.cwd,
        [StateEvent(turn_n, "fact", f"archived:{target.chat_id}", pkt[:180], "user")],
        chat_id=ctx.chat_id,
    )
    print(f"{C_OK}  ✓ recalled `{target.title}` ({target.chat_id}) into current chat{RESET}")
    return CommandResult()


@command("/search", args=("/search",))
def _cmd_search(line: str, ctx: CommandContext) -> CommandResult | None:
    """Full-text search over this project's chats, archived ones and their notes (`--all`: every project).
    rat.search was written for this, but no command called it."""
    from rat.search import search_history

    q = line[len("/search"):].strip()
    all_projects = q.startswith("--all")
    q = q[len("--all"):].strip() if all_projects else q
    if not q:
        print(f"{C_MUTED}  usage: /search [--all] <words>   (chats, archived chats and notes){RESET}")
        return CommandResult()
    hits = search_history(ctx.engine.store, ctx.cwd, q, all_projects=all_projects, limit=10)
    if not hits:
        print(f"{C_MUTED}  no match for `{q}`{' in any project' if all_projects else ' in this project (--all: every project)'}{RESET}")
        return CommandResult()
    for h in hits:
        where = f"turn {h.turn_index}" if h.turn_index else h.source_kind.removeprefix("ledger:")
        proj = f"{h.project_dir.name}/" if all_projects else ""
        arch = " (archived)" if h.archived else ""
        print(f"  {C_ACCENT}{proj}{h.chat_title[:40]}{RESET} {C_MUTED}· {where}{arch} · {h.chat_id}{RESET}")
        print(f"    {visible_controls(h.snippet)}")
    tips = ["/c <chat id> opens one"] if any(not h.archived and h.project_dir == ctx.cwd.resolve() for h in hits) else []
    if any(h.archived for h in hits):  # /c lists only open chats, so it said "no chat matching" for these
        tips.append("/archived restores an archived one · /recall <words> pulls it into this chat")
    if any(h.project_dir != ctx.cwd.resolve() for h in hits):
        tips.append("/p <project> first for a chat in another project")
    print(f"{C_MUTED}  {' · '.join(tips)}{RESET}")
    return CommandResult()


def _parse_observe_args(raw: str) -> tuple[bool, int, str, str]:
    """Parse `[--sync] [-n <count>] <project> [chat]` for `/observe`."""
    tokens = raw.split()
    sync = False
    limit = 3
    pos: list[str] = []
    i = 0
    while i < len(tokens):
        tok = tokens[i]
        if tok == "--sync":
            sync = True
        elif tok == "-n" and i + 1 < len(tokens):
            try:
                limit = max(1, min(20, int(tokens[i + 1])))
                i += 1
            except ValueError:
                pos.append(tok)
        elif tok.startswith("-n") and tok[2:].isdigit():
            limit = max(1, min(20, int(tok[2:])))
        else:
            pos.append(tok)
        i += 1
    proj_q = pos[0] if pos else ""
    chat_q = " ".join(pos[1:]).strip() if len(pos) > 1 else ""
    return sync, limit, proj_q, chat_q


@command("/observe", args=("/observe",))
def _cmd_observe(line: str, ctx: CommandContext) -> CommandResult | None:
    """Read-only snapshot of another project's chat; `--sync` saves a short fact to this chat's ledger."""
    store = ctx.engine.store
    raw = line[len("/observe"):].strip()
    sync, limit, proj_q, chat_q = _parse_observe_args(raw)
    if not proj_q:
        print(f"{C_MUTED}  usage: /observe [--sync] [-n 3] <project> [chat]{RESET}")
        return CommandResult()

    proj = store.resolve_project(proj_q, ctx.sessions.state)
    if proj is None:
        print(f"{C_MUTED}  no project matches `{proj_q}` · /p lists known projects{RESET}")
        return CommandResult()

    chats = store.list_chats(proj)
    if not chats:
        print(f"{C_MUTED}  no open chats in `{proj.name}`{RESET}")
        return CommandResult()

    if chat_q:
        qlow = chat_q.lower()
        target = next(
            (c for c in chats if c.chat_id.lower() == qlow or qlow in c.chat_id.lower() or qlow in c.title.lower()),
            None,
        )
        if target is None:
            print(f"{C_MUTED}  no chat matches `{chat_q}` in `{proj.name}`:{RESET}")
            for c in chats[:8]:
                print(f"    {C_ACCENT}{c.chat_id}{RESET} {C_MUTED}· {c.title[:48]} ({c.turns} turns){RESET}")
            return CommandResult()
    else:
        target = chats[0]

    turns = store.load_turns(proj, chat_id=target.chat_id, limit=limit)
    total = store.turn_count(proj, chat_id=target.chat_id)
    ledger = replay_ledger(store.load_ledger(proj, chat_id=target.chat_id))

    ts = target.updated_at or "unknown"
    print(f"  {BOLD}{proj.name}/{target.title}{RESET} {C_MUTED}· {target.chat_id} · {total} turns · {ts}{RESET}")
    if not ledger.is_empty():
        badge = ledger.badge()
        if badge:
            print(f"  {C_MUTED}ledger:{RESET} {badge}")
        if ledger.open_tasks:
            tasks_preview = ", ".join(list(ledger.open_tasks.keys())[:4])
            more = f" +{len(ledger.open_tasks) - 4}" if len(ledger.open_tasks) > 4 else ""
            print(f"  {C_MUTED}open:{RESET} {tasks_preview}{more}")
    if turns:
        start_idx = max(1, total - len(turns) + 1)
        for offset, t in enumerate(turns):
            p_txt = visible_controls(" ".join(collapse(t.prompt).split()))[:100]
            r_txt = visible_controls(" ".join(collapse(t.response).split()))[:140]
            agent_tag = f" ({lane_name(t.agent)})" if t.agent else ""
            print(f"  {C_ACCENT}#{start_idx + offset}{RESET}{C_MUTED}{agent_tag}{RESET} > {p_txt}")
            if r_txt:
                print(f"    {r_txt}")
    else:
        print(f"  {C_MUTED}(no turns yet){RESET}")

    if not chat_q and len(chats) > 1:
        print(f"{C_MUTED}  +{len(chats) - 1} other chat(s) in {proj.name} · pass [chat] to pick one{RESET}")

    if sync:
        parts = [f"{proj.name}/{target.chat_id} ({total}t)"]
        if ledger.open_tasks:
            parts.append(f"open:{len(ledger.open_tasks)}")
        if turns:
            last = turns[-1]
            lp = " ".join(collapse(last.prompt).split())[:55]
            lr = " ".join(collapse(last.response).split())[:75]
            parts.append(f"last: {lp} -> {lr}")
        summary = " | ".join(parts)[:180]
        turn_n = len(store.load_turns(ctx.cwd, chat_id=ctx.chat_id))
        key = f"observe:{proj.name}:{target.chat_id}"
        store.append_ledger_events(
            ctx.cwd,
            [StateEvent(turn_n, "fact", key, summary, "user")],
            chat_id=ctx.chat_id,
        )
        print(f"{C_OK}  ✓ synced `{key}` into current chat ledger{RESET}")
    return CommandResult()


def _parse_send_args(raw: str) -> tuple[bool, str, str, str]:
    """Parse `[--list] <project> [--chat|-c <chat>] <prompt>` for `/send`."""
    tokens = raw.split()
    list_only = False
    chat_q = ""
    rest: list[str] = []
    i = 0
    while i < len(tokens):
        tok = tokens[i]
        if tok == "--list" and not rest:
            list_only = True
        elif tok in ("--chat", "-c") and i + 1 < len(tokens) and not chat_q and rest:
            chat_q = tokens[i + 1]
            i += 1
        else:
            rest.append(tok)
        i += 1
    proj_q = rest[0] if rest else ""
    prompt = " ".join(rest[1:]).strip() if len(rest) > 1 else ""
    return list_only, proj_q, chat_q, prompt


@command("/send", args=("/send",))
def _cmd_send(line: str, ctx: CommandContext) -> CommandResult | None:
    """Queue a prompt into another project chat's locked file inbox (no cross-terminal races)."""
    from rat import inbox

    store = ctx.engine.store
    raw = line[len("/send"):].strip()
    list_only, proj_q, chat_q, prompt = _parse_send_args(raw)
    if not proj_q or (not list_only and not prompt):
        print(f"{C_MUTED}  usage: /send <project> [--chat <id|title>] <prompt>  ·  /send --list <project>{RESET}")
        return CommandResult()

    proj = store.resolve_project(proj_q, ctx.sessions.state)
    if proj is None:
        print(f"{C_MUTED}  no project matches `{proj_q}` · /p lists known projects{RESET}")
        return CommandResult()

    chats = store.list_chats(proj)
    if not chats:
        print(f"{C_MUTED}  no open chats in `{proj.name}`{RESET}")
        return CommandResult()

    if list_only:
        found = 0
        for c in chats:
            pending = inbox.list_pending(store, proj, c.chat_id)
            if not pending:
                continue
            found += len(pending)
            print(f"  {C_ACCENT}{proj.name}/{c.chat_id}{RESET} {C_MUTED}· {c.title[:48]} ({len(pending)} pending){RESET}")
            for msg in pending[:5]:
                prev = " ".join(str(msg.get("prompt") or "").split())[:90]
                print(f"    {msg.get('id', '?')} · {prev}")
        if not found:
            print(f"{C_MUTED}  no pending inbox messages in `{proj.name}`{RESET}")
        return CommandResult()

    if chat_q:
        qlow = chat_q.lower()
        target = next(
            (c for c in chats if c.chat_id.lower() == qlow or qlow in c.chat_id.lower() or qlow in c.title.lower()),
            None,
        )
        if target is None:
            print(f"{C_MUTED}  no chat matches `{chat_q}` in `{proj.name}`:{RESET}")
            for c in chats[:8]:
                print(f"    {C_ACCENT}{c.chat_id}{RESET} {C_MUTED}· {c.title[:48]} ({c.turns} turns){RESET}")
            return CommandResult()
    else:
        target = chats[0]

    msg = inbox.enqueue(
        store,
        proj,
        target.chat_id,
        prompt,
        from_project=ctx.cwd.resolve().name,
        from_chat=ctx.chat_id,
    )
    n_pending = len(inbox.list_pending(store, proj, target.chat_id))
    print(f"{C_OK}  ✓ queued {msg['id']} → {proj.name}/{target.title} ({target.chat_id}, {n_pending} pending){RESET}")
    print(f"{C_MUTED}  runs automatically when that chat's rat terminal is idle · /observe {proj.name} {target.chat_id}{RESET}")
    return CommandResult()


@command("/unarchive")
def _cmd_unarchive(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    restored = store.unarchive_last_chat(ctx.cwd, ctx.sessions.state)
    if restored:
        ctx.chat_id = restored
        print(f"{C_ACCENT}  restored ▸ {store.get_chat_title(ctx.cwd, ctx.chat_id)}{RESET}")
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    else:
        print(f"{C_MUTED}  no archived chats in this project{RESET}")
    return CommandResult()


@command("/steer", args=("/steer",))
def _cmd_steer(line: str, ctx: CommandContext) -> CommandResult | None:
    prompt_text = line[6:].strip()
    if not prompt_text:
        skey = session_key(ctx.cwd, ctx.chat_id)
        if ctx.runtime.is_running(skey):
            mode_note = "live stream-json" if ctx.runtime.has_live_steer(skey) else "stop active run & resume"
            print(f"{C_MUTED}  usage: /steer <instruction>  ({mode_note}){RESET}")
        else:
            print(f"{C_MUTED}  usage: /steer <instruction>  (stops active run and steers same chat){RESET}")
        return CommandResult()
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    outcome = ctx.runtime.steer(ctx.cwd, ctx.chat_id, prompt_text, config=cfg)
    _invalidate_toolbar_cache()
    if outcome == "steered_live":
        print(f"{C_ACCENT}  ↪ steered live into active run{RESET}")
    elif outcome == "stop_and_steer":
        print(f"{C_WARN}  ↪ stopped active run & steering same chat{RESET}")
    else:
        print(f"{C_ACCENT}  ▸ started in this chat{RESET}")
    return CommandResult()


@command("/cancel", "/stop")
def _cmd_cancel(line: str, ctx: CommandContext) -> CommandResult | None:
    """Stop this chat's running turn (^C on an empty prompt does the same). /race and the queue hints name it."""
    skey = session_key(ctx.cwd, ctx.chat_id)
    if not ctx.runtime.is_running(skey):
        print(f"{C_MUTED}  nothing is running in this chat{RESET}")
        return CommandResult()
    ctx.runtime.cancel_session(skey)
    _invalidate_toolbar_cache()
    print(f"{C_WARN}  ✕ stopped the running turn{RESET}")
    return CommandResult()


@command("/queue", "/qu", args=("/queue", "/qu"))
def _cmd_queue(line: str, ctx: CommandContext) -> CommandResult | None:
    parts = line.split(maxsplit=2)
    sub = parts[1].lower() if len(parts) > 1 else ""
    q = ctx.sessions.list_queue(ctx.cwd, ctx.chat_id)
    if not sub:
        if not q:
            tot = ctx.sessions.total_queued_count()
            extra = f" ({tot} in other sessions)" if tot else ""
            print(f"{C_MUTED}  queue is empty{extra}{RESET}")
        else:
            for idx_q, item in enumerate(q, 1):
                prev = collapse(item.prompt).splitlines()[0][:64]
                print(f"  {C_WARN}[{idx_q}]{RESET} {prev} {C_MUTED}({item.mode}){RESET}")
    elif sub == "add" and len(parts) > 2 and parts[2].strip():
        cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
        qmsg = ctx.sessions.enqueue(ctx.cwd, ctx.chat_id, parts[2].strip(), config=cfg)
        qn = len(ctx.sessions.list_queue(ctx.cwd, ctx.chat_id))
        _invalidate_toolbar_cache()
        # The queue drains when a turn ends; on an idle chat the message waited with no word on how to start it.
        idle = "" if ctx.runtime.is_running(session_key(ctx.cwd, ctx.chat_id)) else \
            f"  {C_MUTED}(nothing is running: /queue run starts it){RESET}"
        print(f"  {C_WARN}⋯ queued #{qn}:{RESET} {collapse(qmsg.prompt).splitlines()[0][:56]}{idle}")
    elif sub == "steer" and len(parts) > 2 and parts[2].strip():
        return _cmd_steer(f"/steer {parts[2].strip()}", ctx)
    elif sub == "run":
        if ctx.runtime.drain_next_queued(ctx.cwd, ctx.chat_id):
            print(f"{C_ACCENT}  ▸ started next queued message{RESET}")
        elif other := ctx.runtime.waiting_for(ctx.cwd, ctx.chat_id):
            print(f"{C_MUTED}  '{other[:32]}' is editing this repo; the message starts when it is done{RESET}")
        else:
            print(f"{C_MUTED}  nothing to run (queue empty or session already working){RESET}")
    elif sub == "clear":
        n = ctx.sessions.clear_queue(ctx.cwd, ctx.chat_id)
        _invalidate_toolbar_cache()
        print(f"{C_ACCENT}  cleared {n} queued message(s){RESET}")
    elif sub in ("rm", "del", "remove") and len(parts) > 2 and parts[2].isdigit():
        removed = ctx.sessions.remove_queued(ctx.cwd, ctx.chat_id, int(parts[2]))
        _invalidate_toolbar_cache()
        if removed:
            print(f"{C_ACCENT}  removed [{parts[2]}]:{RESET} {collapse(removed.prompt)[:48]}")
        elif not q:
            print(f"{C_MUTED}  queue is empty · nothing to remove{RESET}")
        else:
            print(f"{C_WARN}  no queued message {parts[2]} (1..{len(q)}){RESET}")
    else:
        print(f"{C_MUTED}  usage: /queue | add <text> | steer <text> | run | rm <N> | clear{RESET}")
    return CommandResult()


@command("/reload", "/restart", args=("/reload",))
def _cmd_reload(line: str, ctx: CommandContext) -> CommandResult | None:
    """Restart RAT in the same project and chat. Running turns live in their own processes: they carry on, and the
    restarted RAT shows them as working and reports each to its chat."""
    if line.split()[1:]:
        print(f"{C_MUTED}  usage: /reload   (restarts RAT; running turns keep going){RESET}")
        return CommandResult()
    working = ctx.runtime.working_count()
    try:
        ctx.engine.store.save_state(ctx.sessions.state)
    except Exception:
        print(f"{C_WARN}  state save failed; not reloading{RESET}")
        return CommandResult()
    keep = f" · {working} turn(s) keep running" if working else ""
    print(f"{C_ACCENT}  reloading RAT…{keep}{RESET}")
    if sys.stdout.isatty():
        sys.stdout.write(f"\r\033[K{RESET}\033[?25h")
    sys.stdout.flush()
    os.chdir(ctx.cwd)
    # orig_argv keeps `-m rat`; sys.argv alone loses it and re-runs rat/__main__.py as a bare script.
    argv = [sys.executable, *getattr(sys, "orig_argv", [sys.executable, *sys.argv])[1:]]
    os.execv(sys.executable, argv)


@command("/new", "/reset", args=("/new",))
def _cmd_new(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    title = line[4:].strip() or None if line.startswith("/new ") else None
    ctx.dismissed_rot_chats.discard(session_key(ctx.cwd, ctx.chat_id))
    ctx.chat_id = store.create_chat(ctx.cwd, ctx.sessions.state, title=title)
    _invalidate_toolbar_cache()
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    return CommandResult()


@command("/sub", args=("/sub",))
def _cmd_sub(line: str, ctx: CommandContext) -> CommandResult | None:
    """Hand one job to a fresh, small subchat; its short result comes back to this chat as a turn."""
    from dataclasses import replace

    from rat import subchat

    task = line[4:].strip()
    if not task:
        print(f"{C_MUTED}  usage: /sub <task>   (runs in a small subchat; result lands here){RESET}")
        return CommandResult()
    store = ctx.engine.store
    # Subchats stay one level deep: a /sub from a subchat goes to its parent.
    parent_id = subchat.parent_of(store, ctx.cwd, ctx.chat_id) or ctx.chat_id
    store.ensure_chat(ctx.cwd, parent_id)
    sub_id = subchat.create_subchat(store, ctx.cwd, parent_id, task)
    pcfg = ctx.sessions.get_config(ctx.cwd, parent_id)
    agent = subchat.sub_agent(pcfg.agent)
    cfg = replace(pcfg, agent=agent, model=pcfg.model if agent == pcfg.agent else None, effort="low")
    ctx.sessions.set_config(ctx.cwd, sub_id, cfg, as_default=False)
    status, _, _ = ctx.runtime.submit(ctx.cwd, sub_id, subchat.subchat_framing(task), config=cfg)
    _invalidate_toolbar_cache()
    how = "waits for this repo to be free, then runs" if status == "queued" else "started"
    print(f"{C_ACCENT}  ↳ subchat {sub_id} {how} on {agent or 'auto'} · result lands here · ^O to watch{RESET}")
    return CommandResult()


@command("/tree", args=("/tree",))
def _cmd_tree(line: str, ctx: CommandContext) -> CommandResult | None:
    """Try a task directly; if its check fails, plan it once and run the plan's leaves (`/tree [--split] <task>`,
    `/tree resume <id>`, `/tree list`)."""
    import shlex

    from rat import tree as T

    try:
        opts = T.parse_tree_args(shlex.split(line[5:]))
    except ValueError as exc:
        print(f"{C_MUTED}  {exc}{RESET}")
        return CommandResult()
    state_dir = ctx.engine.cfg.state_dir
    if opts["list"]:
        for t in T.list_trees(state_dir):
            print(f"  {t.id}  {t.status:10} ${t.budget.spent_usd:.4f}  {t.goal.splitlines()[0][:70]}")
        return CommandResult()
    colors = {"done": C_OK, "failed": C_ERROR, "skipped": C_WARN, "stopped": C_WARN, "cancelled": C_WARN}

    def show(ev: dict) -> None:
        text = T.format_event(ev)
        if text is None:
            return
        kind = ev["kind"]
        status = ev["tree_status"] if kind == "tree_end" else ev["status"]
        col = C_WARN if kind in ("budget_warning", "replan_start", "plan_invalid") else \
            C_ARCH if kind.startswith("plan") else colors.get(status, C_MUTED if kind != "node_start" else C_ACCENT)
        print(f"{col}  {text}{RESET}", flush=True)

    runtime = getattr(ctx, "runtime", None)
    event_q = getattr(runtime, "event_queue", None)
    on_event = (T.task_event_bridge(event_q, session_key(ctx.cwd, getattr(ctx, "chat_id", "")), also_call=show,
                                    quiet=True) if event_q is not None else show)
    try:
        tree = T.run_tree_interruptible(
            ctx.engine, ctx.cwd, opts.get("goal"), resume_id=opts["resume"], force_split=opts["split"],
            max_usd=opts["max_usd"], max_tokens=opts["max_tokens"], parallel=opts["parallel"], on_event=on_event,
            on_cancel=lambda: print(f"\n{C_WARN}  ⊘ cancelling /tree… (resume with /tree resume <id>){RESET}",
                                    flush=True))
    except (FileNotFoundError, T.StillRunning) as exc:
        print(f"{C_WARN}  {exc}{RESET}")
        return CommandResult()
    print(f"\n{BOLD}  tree {tree.id}{RESET}")
    for row in T.format_tree(tree):
        print(f"{C_MUTED}  {row}{RESET}")
    if tree.status in ("stopped", "cancelled", "failed"):
        print(f"{C_MUTED}  resume: /tree resume {tree.id}{' --max-usd <more>' if tree.status == 'stopped' else ''}{RESET}")
    return CommandResult()


@interactive("/tree", args=("/tree",))
async def _cmd_tree_live(line: str, ctx: CommandContext) -> CommandResult | None:
    """/tree in the interactive shell: the tree runs on a worker thread and is drawn live under the prompt.
    q hides it (it keeps running, the dock says when it needs you); bare `/tree` shows it again."""
    import shlex
    from functools import partial

    from rat import tree as T
    from rat.ui import tree_view as V

    skey = session_key(ctx.cwd, getattr(ctx, "chat_id", ""))
    sess = V.session_for(skey)
    try:
        words = shlex.split(line[5:])
    except ValueError:
        return _cmd_tree(line, ctx)
    if not words:
        if sess is not None and sess.tree is not None:
            return await _watch_tree(ctx, sess, skey)
        return _cmd_tree("/tree list", ctx)
    try:
        opts = T.parse_tree_args(words)
    except ValueError:
        return _cmd_tree(line, ctx)  # prints the usage
    if opts["list"] or opts["json"]:
        return _cmd_tree(line, ctx)
    if sess is not None and sess.running:
        print(f"{C_WARN}  tree {sess.tree.id if sess.tree else ''} is still running in this chat · /tree to watch it, "
              f"x x there cancels it{RESET}")
        return CommandResult()
    if opts["resume"]:
        try:
            tree = T.load_tree(ctx.engine.cfg.state_dir, opts["resume"])
            with T.running_lock(ctx.engine.cfg.state_dir, tree.id):
                pass
        except (FileNotFoundError, T.StillRunning) as exc:
            print(f"{C_WARN}  {exc}{RESET}")
            return CommandResult()
    start = partial(T.run_tree, ctx.engine, ctx.cwd, opts.get("goal"), resume_id=opts["resume"],
                    force_split=opts["split"], max_usd=opts["max_usd"], max_tokens=opts["max_tokens"],
                    parallel=opts["parallel"])
    return await _watch_tree(ctx, _start_tree(ctx, skey, start), skey)


def _start_tree(ctx: CommandContext, skey: str, start):
    from rat import tree as T
    from rat.ui import tree_view as V

    event_q = getattr(getattr(ctx, "runtime", None), "event_queue", None)
    on_event = T.task_event_bridge(event_q, skey, quiet=True) if event_q is not None else None
    sess = V.TreeSession(start, ctx.engine.cfg.state_dir, notify_state=getattr(ctx.sessions, "state", None),
                         on_event=on_event).run()
    V.keep(skey, sess)
    _invalidate_toolbar_cache()
    return sess


async def _watch_tree(ctx: CommandContext, sess, skey: str) -> CommandResult:
    import shutil
    from functools import partial

    from rat import style as S
    from rat import tree as T
    from rat.ui import tree_view as V
    from rat.ui.dock import set_terminal_title

    while True:
        outcome = await V.live_view(sess, quota=lambda s=sess: V.quota_text(ctx.engine, s.tree))
        set_terminal_title("")
        _invalidate_toolbar_cache()
        tree = sess.tree
        if outcome == "hidden":
            print(f"{C_MUTED}  tree {tree.id if tree else ''} keeps running · /tree shows it again · "
                  f"the dock says when it needs you{RESET}")
            return CommandResult()
        sess.seen = True
        if sess.error is not None:
            print(f"{C_ERROR}  /tree failed: {sess.error}{RESET}")
            return CommandResult()
        if tree is None:
            return CommandResult()
        cols = shutil.get_terminal_size((100, 30)).columns
        for row in V.render(tree, V.ViewState(selected=""), width=cols, height=10_000, color=S.ENABLED,
                            ascii=V.plain_terminal(), show_footer=False):
            print(row)
        if outcome == "retry":
            start = partial(T.run_tree, ctx.engine, ctx.cwd, resume_id=tree.id)
            sess = _start_tree(ctx, skey, start)
            continue
        if tree.status in V.RETRYABLE:
            print(f"{C_MUTED}  resume: /tree resume {tree.id}"
                  f"{' --max-usd <more>' if tree.status == 'stopped' else ''}{RESET}")
        return CommandResult()


@command("/tasks", args=("/tasks",))
def _cmd_tasks(line: str, ctx: CommandContext) -> CommandResult | None:
    """Show the active-first task roster recorded from `/tree` (`/tasks [#id|goal]` for attempt history)."""
    skey = session_key(ctx.cwd, getattr(ctx, "chat_id", ""))
    tasks = getattr(ctx.view, "task_activity", {}).get(skey, {})
    history = getattr(ctx.view, "task_history", {}).get(skey, {})
    query = line[6:].strip() if line.startswith("/tasks") else ""
    if not tasks:
        print(f"{C_MUTED}  no tasks recorded for this chat yet — run /tree <task>{RESET}")
        return CommandResult()
    rank = {"pending": 0, "failed": 1, "skipped": 2, "done": 3}
    marks = {"pending": "●", "failed": "✗", "skipped": "⊘", "done": "✓"}
    colors = {"pending": C_ACCENT, "failed": C_ERROR, "skipped": C_WARN, "done": C_OK}

    if query:
        q = query.lower()
        match = next(
            (rec for rec in history.values() if rec.get("id", "").lower() == q or q in rec.get("goal", "").lower()),
            None,
        )
        if match is None:
            print(f"{C_MUTED}  no task matching '{query}'{RESET}")
            return CommandResult()
        print(f"\n{BOLD}  {match['id']} {match['goal'].splitlines()[0][:80]}{RESET} {C_MUTED}[{match['status']}]{RESET}")
        for att in match.get("attempts", []):
            col = colors.get(att.get("status", ""), C_MUTED)
            mark = marks.get(att.get("status", ""), "·")
            extra = [x for x in (att.get("event_kind"), att.get("failure_kind"), att.get("detail")) if x]
            tail = f" {C_MUTED}· {' · '.join(extra)}{RESET}" if extra else ""
            rep = f" {C_WARN}[replaced]{RESET}" if att.get("replaced") else ""
            print(f"    #{att['attempt']} {col}{mark} {att.get('status', '')}{RESET}{rep}{tail}")
        return CommandResult()

    ordered = sorted(tasks.values(), key=lambda ev: (rank.get(ev.status, 4), ev.depth, ev.goal))
    print(f"\n{BOLD}  tasks{RESET} {C_MUTED}({len(ordered)}){RESET}")
    for ev in ordered:
        pad = "  " * ev.depth
        col = colors.get(ev.status, C_MUTED)
        mark = marks.get(ev.status, "·")
        rec = history.get(ev.goal)
        id_lbl = f"{C_MUTED}{rec['id']}{RESET} " if rec and rec.get("id") else ""
        att_n = len(rec.get("attempts", [])) if rec else 0
        att_lbl = f" {C_MUTED}({att_n} attempts){RESET}" if att_n > 1 else ""
        detail = f" {C_MUTED}· {ev.detail}{RESET}" if ev.detail else ""
        print(f"  {pad}{col}{mark}{RESET} {id_lbl}{ev.goal.splitlines()[0][:80]}{att_lbl}{detail}")
    return CommandResult()


@command("/brainstorm", args=("/brainstorm",))
def _cmd_brainstorm(line: str, ctx: CommandContext) -> CommandResult | None:
    """Start a lightweight isolated ideation subchat in architect mode (`/brainstorm [topic | back | promote]`)."""
    from dataclasses import replace

    from rat import subchat

    arg = line[11:].strip()
    low = arg.lower()
    store = ctx.engine.store

    if low == "back":
        origin = subchat.origin_parent(store, ctx.cwd, ctx.chat_id)
        if not origin or not subchat.is_brainstorm(store, ctx.cwd, ctx.chat_id):
            print(f"{C_MUTED}  not inside a /brainstorm chat{RESET}")
            return CommandResult()
        ctx.chat_id = origin
        store.set_active_chat(ctx.cwd, origin, ctx.sessions.state)
        _invalidate_toolbar_cache()
        print(f"{C_ACCENT}  ← returned to parent chat {store.get_chat_title(ctx.cwd, origin)}{RESET}")
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return CommandResult()

    if low == "promote" or low.startswith("promote "):
        origin = subchat.origin_parent(store, ctx.cwd, ctx.chat_id)
        if not origin or not subchat.is_brainstorm(store, ctx.cwd, ctx.chat_id):
            print(f"{C_MUTED}  run `/brainstorm promote` from inside a brainstorm chat{RESET}")
            return CommandResult()
        note = arg[7:].strip()
        if not note:
            turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
            note = next((t.response.strip() for t in reversed(turns) if t.response.strip()), "")
        if not note:
            print(f"{C_WARN}  nothing to promote yet (send a brainstorm message or pass `/brainstorm promote <note>`){RESET}")
            return CommandResult()
        parent_turns = len(store.load_turns(ctx.cwd, chat_id=origin))
        store.append_ledger_events(
            ctx.cwd,
            [StateEvent(parent_turns, "decision", f"brainstorm:{ctx.chat_id}", note[:220], "user")],
            chat_id=origin,
        )
        ctx.chat_id = origin
        store.set_active_chat(ctx.cwd, origin, ctx.sessions.state)
        _invalidate_toolbar_cache()
        print(f"{C_OK}  ✓ promoted brainstorm idea into parent chat ledger{RESET}")
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return CommandResult()

    origin = subchat.origin_parent(store, ctx.cwd, ctx.chat_id) or ctx.chat_id
    store.ensure_chat(ctx.cwd, origin)
    bid = subchat.create_brainstorm_chat(store, ctx.cwd, origin, arg or "ideation")
    pcfg = ctx.sessions.get_config(ctx.cwd, origin)
    cfg = replace(pcfg, mode="architect")
    ctx.sessions.set_config(ctx.cwd, bid, cfg, as_default=False)
    ctx.chat_id = bid
    store.set_active_chat(ctx.cwd, bid, ctx.sessions.state)
    _invalidate_toolbar_cache()
    print(f"{C_ACCENT}  ✦ isolated brainstorm `{bid}` [architect] · `/brainstorm back` or `promote` when done{RESET}")
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print, show_recap=False)
    return CommandResult(inline_prompt=arg or None)


@command("/handoff", "/compact")
def _cmd_handoff(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    if not store.load_turns(ctx.cwd, chat_id=ctx.chat_id):
        print(f"{C_MUTED}  nothing to handoff yet{RESET}")
        return CommandResult()
    ctx.dismissed_rot_chats.discard(session_key(ctx.cwd, ctx.chat_id))
    print(f"{C_MUTED}  · running handoff [ollama]...{RESET}")
    pkt = ctx.engine.run_handoff(ctx.cwd, ctx.chat_id, ctx.sessions.state, use_ollama=True)
    ctx.chat_id = pkt.new_chat_id
    _invalidate_toolbar_cache()
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print, show_recap=False)
    src = "local Ollama (0 quota)" if pkt.used_ollama else "deterministic"
    print(f"{C_OK}  ✓ Clean handoff via {src}: ~{pkt.tokens_before // 1000}k -> ~{pkt.tokens_after} tok{RESET}\n")
    print(render_markdown_ansi(pkt.summary))
    return CommandResult()


@command("/rename", args=("/rename",))
def _cmd_rename(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    new_t = line[8:].strip()
    if new_t:
        store.rename_chat(ctx.cwd, ctx.chat_id, new_t)
        _invalidate_toolbar_cache()
        print(f"{C_ACCENT}  renamed ▸ {store.get_chat_title(ctx.cwd, ctx.chat_id)}{RESET}")  # titles are cut to 60
    else:
        print(f"{C_WARN}  usage: /rename <new title>{RESET}")
    return CommandResult()


@command("/state", args=("/state",))
def _cmd_state(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    rest = line[6:].strip()
    turn_n = len(store.load_turns(ctx.cwd, chat_id=ctx.chat_id))
    head, _, val_raw = rest.partition(" ")
    if rest and (head not in ("+rule", "+constraint", "+dec", "+decision", "+task", "done") or not val_raw.strip()):
        # "/state +rule" with no text, or a word /state does not know, used to just list the notes
        print(f"{C_WARN}  usage: /state [+rule <text> · +dec <text> · +task <text> · done <task>]{RESET}")
        return CommandResult()
    if rest.startswith("+rule ") or rest.startswith("+constraint "):
        val = rest.split(maxsplit=1)[1].strip()
        if val:
            store.append_ledger_events(ctx.cwd, [StateEvent(turn_n, "constraint", val[:32], val, "user")], chat_id=ctx.chat_id)
            print(f"{C_OK}  + constraint saved:{RESET} {val}")
    elif rest.startswith("+dec ") or rest.startswith("+decision "):
        val = rest.split(maxsplit=1)[1].strip()
        if val:
            store.append_ledger_events(ctx.cwd, [StateEvent(turn_n, "decision", val[:32], val, "user")], chat_id=ctx.chat_id)
            print(f"{C_OK}  + decision saved:{RESET} {val}")
    elif rest.startswith("+task "):
        val = rest[6:].strip()
        if val:
            st = store.get_session_state(ctx.cwd, chat_id=ctx.chat_id)
            # Numbered past every task ever opened: counting only open ones reused t2 once t1 was done,
            # and the new task replaced the open t2.
            used = [int(k[1:]) for k in (*st.open_tasks, *st.completed_tasks) if k[:1] == "t" and k[1:].isdigit()]
            key = f"t{max(used, default=0) + 1}"
            store.append_ledger_events(ctx.cwd, [StateEvent(turn_n, "task_open", key, val, "user")], chat_id=ctx.chat_id)
            print(f"{C_OK}  + open task [{key}]:{RESET} {val}")
    elif rest.startswith("done "):
        key = rest[5:].strip()
        key = f"t{key}" if key.isdigit() else key
        open_tasks = store.get_session_state(ctx.cwd, chat_id=ctx.chat_id).open_tasks
        if key not in open_tasks:
            # A typo used to add a made-up task to the completed list
            known = ", ".join(open_tasks) or "none"
            print(f"{C_WARN}  no open task {key} (open: {known}){RESET}")
        else:
            store.append_ledger_events(ctx.cwd, [StateEvent(turn_n, "task_done", key, "", "user")], chat_id=ctx.chat_id)
            print(f"{C_OK}  ✓ marked done:{RESET} {key}  {C_MUTED}{open_tasks[key]}{RESET}")
    else:
        st = store.get_session_state(ctx.cwd, chat_id=ctx.chat_id)
        if st.is_empty():
            print(f"{C_MUTED}  no notes yet  (use `/state +rule ...`, `+dec ...`, `+task ...`){RESET}")
        else:
            print(f"{BOLD}Chat notes{RESET}  {C_MUTED}({st.event_count} entries){RESET}")
            print(f"{C_MUTED}" + ("─" * 74) + f"{RESET}")
            if st.constraints:
                print(f"  {C_WARN}Constraints:{RESET}")
                for _, v in st.constraints.items():
                    print(f"    • {v}")
            if st.decisions:
                print(f"  {C_ACCENT}Decisions:{RESET}")
                for _, v in st.decisions.items():
                    print(f"    • {v}")
            if st.open_tasks:
                print(f"  {C_ARCH}Open Tasks:{RESET}")
                for k, v in st.open_tasks.items():
                    print(f"    [ ] {BOLD}{k}{RESET}  {v}")
            if st.completed_tasks:
                print(f"  {C_OK}Completed:{RESET}")
                for k, v in list(st.completed_tasks.items())[-5:]:
                    print(f"    [x] {C_MUTED}{k}  {v}{RESET}")
            if st.facts:  # a failed /check or watch run is kept as a fact; the list showed only a header
                print(f"  {C_ACCENT}Facts:{RESET}")
                for _, v in list(st.facts.items())[-6:]:
                    print(f"    • {v}")
            if st.files:
                print(f"  {C_MUTED}Files ({len(st.files)}): {', '.join(st.files[-10:])}{RESET}")
    return CommandResult()


@command("/rewind", args=("/rewind",))
def _cmd_rewind(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    arg = line[7:].strip()
    if arg and not (arg.isdigit() and int(arg) > 0):
        # "/rewind abc" or "/rewind 0" used to drop the last turn anyway: removing turns cannot be undone.
        print(f"{C_WARN}  usage: /rewind [N]  (N turns, 1 or more; nothing was removed){RESET}")
        return CommandResult()
    n_pop = int(arg) if arg else 1
    popped = store.pop_turns(ctx.cwd, count=n_pop, chat_id=ctx.chat_id)
    if not popped:
        print(f"{C_MUTED}  no turns to rewind{RESET}")
        return CommandResult()
    skey = session_key(ctx.cwd, ctx.chat_id)
    ctx.dismissed_rot_chats.discard(skey)
    ctx.engine.warm_pool.close_session(skey)
    store.clear_conversation_ids_for_chat(ctx.cwd, ctx.sessions.state, chat_id=ctx.chat_id)
    _invalidate_toolbar_cache()
    print(f"{C_WARN}  ↺ rewound {len(popped)} turn(s) & cleared upstream memory{RESET}")
    diffs = [t.diff for t in popped if t.diff.strip()]
    root = git_toplevel(ctx.cwd) if diffs else None  # rat may run in a subfolder of the repo
    if root is not None:
        if input("  Revert file changes from rewound turn(s)? [y/N] ").strip().lower() == "y":
            done = 0
            for d_txt in reversed(diffs):
                ok, msg = undo_patch(root, d_txt, apply=True)
                if not ok:
                    # Older turns' changes sit under this one, so stop rather than half-revert them.
                    first = (msg.splitlines() or ["the files changed since"])[0]
                    print(f"{C_ERROR}  ✗ could not revert {len(diffs) - done} of {len(diffs)} turn(s): {first}{RESET}")
                    print(f"{C_MUTED}  files from those turns were left as they are{RESET}")
                    break
                done += 1
            else:
                print(f"{C_OK}  ✓ reverted file changes{RESET}")
    return CommandResult()


@command("/log", args=("/log",))
def _cmd_log(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    arg = line[4:].strip().lower()
    all_turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
    if not all_turns:
        print(f"{C_MUTED}  this chat has no turns yet (/switch to open another){RESET}")
        return CommandResult()
    if arg and arg != "all" and not (arg.isdigit() and int(arg) > 0):
        print(f"{C_WARN}  usage: /log [N | all]  (default 10){RESET}")
        return CommandResult()
    count = len(all_turns) if arg == "all" else (int(arg) if arg else 10)
    first = max(0, len(all_turns) - count) + 1
    for n, t in enumerate(all_turns[first - 1 :], start=first):
        print(f"\n{C_MUTED}── turn {n}/{len(all_turns)} · {lane_name(t.agent)} · {t.verdict} ──{RESET}")
        print(f"{BOLD}{C_ACCENT}>{RESET} {BOLD}{collapse(t.prompt).strip()}{RESET}")
        print(render_reply_ansi(t.response.strip() or "_(no response)_", cwd=ctx.cwd))
    return CommandResult()


@command("/h", "/history")
def _cmd_h(line: str, ctx: CommandContext) -> CommandResult | None:
    entries = read_entries(ctx.engine.cfg.runlog_file, last=10)
    if not entries:  # it used to print nothing at all
        print(f"{C_MUTED}  no runs logged yet{RESET}")
    for e in entries:
        ic = f"{C_OK}✓{RESET}" if e.verdict == "verified" else (f"{C_WARN}◐{RESET}" if e.verdict == "low" else f"{C_ERROR}✕{RESET}")
        print(f"  {ic} {e.task_id:<24} {lane_name(e.agent) or '':<11} {e.seconds:>5.1f}s  {C_MUTED}{e.timestamp}{RESET}")
    return CommandResult()
