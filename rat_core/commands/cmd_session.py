"""Slash commands: projects, chats, archive, queue, ledger, history."""
from __future__ import annotations

import os
import sys
from pathlib import Path


from rat_core.commands.helpers import _short_cwd_for
from rat_core.commands.pickers import pick_and_switch_session, pick_project
from rat_core.commands.types import CommandContext, CommandResult
from rat_core.ledger import StateEvent
from rat_core.runlog import read_entries
from rat_core.session import session_key
from rat_core.ui import _invalidate_toolbar_cache, render_markdown_ansi
from rat_core.worktree import undo_patch
from rat_core.commands.registry import command


@command("/q", "/quit", "/exit", "exit", "quit")
def _cmd_q(line: str, ctx: CommandContext) -> CommandResult | None:
    wc = ctx.runtime.working_count()
    if wc > 0 and not ctx.confirm_exit:
        ctx.confirm_exit = True
        print(f"\033[33m  {wc} session(s) still working — type /quit or press ^D again to stop & exit\033[0m")
        return CommandResult()
    ctx.runtime.cancel_all()
    return CommandResult(exit_code=0)


@command("/clear", "/cls", "clear", "cls")
def _cmd_clear(line: str, ctx: CommandContext) -> CommandResult | None:
    print("\033[2J\033[H", end="", flush=True)
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    return CommandResult()


@command(args=("/cd",))
def _cmd_cd(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    target = Path(line[4:].strip()).expanduser()
    if target.is_dir():
        resolved = store.add_project(target, ctx.sessions.state)
        os.chdir(resolved)
        ctx.cwd = resolved
        ctx.chat_id = store.get_active_chat(resolved, ctx.sessions.state)
        _invalidate_toolbar_cache()
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    else:
        print(f"\033[31m  not a directory: {target}\033[0m")
    return CommandResult()


@command("/p", "/project")
def _cmd_p(line: str, ctx: CommandContext) -> CommandResult | None:
    pick_project(ctx)
    return CommandResult()


@command(args=("/p", "/project"))
def _cmd_p(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    arg = line.split(maxsplit=1)[1].strip()
    if arg == "add" or arg.startswith("add "):
        raw_p = arg[3:].strip()
        target_p = Path(raw_p).expanduser() if raw_p else ctx.cwd
        try:
            added = store.add_project(target_p, ctx.sessions.state)
            os.chdir(added)
            ctx.cwd = added
            ctx.chat_id = store.get_active_chat(added, ctx.sessions.state)
            print(f"\033[36m  + added project ▸ {added.name} ({_short_cwd_for(added)})\033[0m")
            ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        except FileNotFoundError as exc:
            print(f"\033[31m  {exc}\033[0m")
        return CommandResult()
    if arg.startswith("rm ") or arg.startswith("remove "):
        q = arg.split(maxsplit=1)[1].strip()
        removed = store.remove_project(q, ctx.sessions.state)
        print(f"\033[33m  - removed project ▸ {removed.name}\033[0m" if removed else "\033[31m  project not found in list\033[0m")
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
        print("\033[31m  project not found (use `/p add <path>` to add one)\033[0m")
    return CommandResult()


@command("/c", "/chats", "/switch")
def _cmd_c(line: str, ctx: CommandContext) -> CommandResult | None:
    pick_and_switch_session(ctx)
    return CommandResult()


@command("/archive")
def _cmd_archive(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    if ctx.runtime.is_running(session_key(ctx.cwd, ctx.chat_id)):
        print("\033[33m  cannot archive while this session is working — stop it first with ^C\033[0m")
        return CommandResult()
    old_t = store.get_chat_title(ctx.cwd, ctx.chat_id)
    ctx.chat_id = store.archive_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
    print(f"\033[33m  archived ▸ {old_t}  (/unarchive to restore)\033[0m")
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    return CommandResult()


@command("/archived")
def _cmd_archived(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    arch = store.list_archived_chats(ctx.cwd)
    if not arch:
        print("\033[38;5;245m  no archived chats in this project\033[0m")
    else:
        for c in arch:
            print(f"  \033[38;5;245m○\033[0m {c.title[:40]:<40}  \033[38;5;245m{c.turns}t · {c.chat_id}\033[0m")
    return CommandResult()


@command("/recall", args=("/recall",))
def _cmd_recall(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    q = line[7:].strip()
    arch = store.list_archived_chats(ctx.cwd)
    if not arch:
        print("\033[38;5;245m  no archived chats to recall in this project\033[0m")
        return CommandResult()
    target = next(
        (c for c in arch if q and (q.lower() in c.chat_id.lower() or q.lower() in c.title.lower())),
        arch[0],
    )
    pkt = store.export_chat_context(ctx.cwd, target.chat_id)
    turn_n = len(store.load_turns(ctx.cwd, chat_id=ctx.chat_id))
    store.append_ledger_events(
        ctx.cwd,
        [StateEvent(turn_n, "fact", f"archived:{target.chat_id}", pkt[:180], "user")],
        chat_id=ctx.chat_id,
    )
    print(f"\033[38;5;114m  ✓ recalled `{target.title}` ({target.chat_id}) into current chat\033[0m")
    return CommandResult()


@command("/unarchive")
def _cmd_unarchive(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    restored = store.unarchive_last_chat(ctx.cwd, ctx.sessions.state)
    if restored:
        ctx.chat_id = restored
        print(f"\033[36m  restored ▸ {store.get_chat_title(ctx.cwd, ctx.chat_id)}\033[0m")
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    else:
        print("\033[2m  no archived chats in this project\033[0m")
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
            print(f"\033[2m  queue is empty{extra}\033[0m")
        else:
            for idx_q, item in enumerate(q, 1):
                prev = item.prompt.splitlines()[0][:64]
                print(f"  \033[33m[{idx_q}]\033[0m {prev} \033[2m({item.mode})\033[0m")
    elif sub == "run":
        if ctx.runtime.drain_next_queued(ctx.cwd, ctx.chat_id):
            print("\033[36m  ▸ started next queued message\033[0m")
        else:
            print("\033[2m  nothing to run (queue empty or session already working)\033[0m")
    elif sub == "clear":
        n = ctx.sessions.clear_queue(ctx.cwd, ctx.chat_id)
        _invalidate_toolbar_cache()
        print(f"\033[36m  cleared {n} queued message(s)\033[0m")
    elif sub in ("rm", "del", "remove") and len(parts) > 2 and parts[2].isdigit():
        removed = ctx.sessions.remove_queued(ctx.cwd, ctx.chat_id, int(parts[2]))
        _invalidate_toolbar_cache()
        if removed:
            print(f"\033[36m  removed [{parts[2]}]:\033[0m {removed.prompt[:48]}")
        else:
            print(f"\033[33m  invalid index {parts[2]} (1..{len(q)})\033[0m")
    else:
        print("\033[2m  usage: /queue | /queue run | /queue rm <N> | /queue clear\033[0m")
    return CommandResult()


@command("/reload", "/restart")
def _cmd_reload(line: str, ctx: CommandContext) -> CommandResult | None:
    if ctx.runtime.working_count() > 0:
        ctx.runtime.cancel_all()
    print("\033[36m  reloading wakeup...\033[0m")
    os.execv(sys.executable, [sys.executable, *sys.argv])


@command("/new", "/reset", args=("/new",))
def _cmd_new(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    title = line[4:].strip() or None if line.startswith("/new ") else None
    ctx.dismissed_rot_chats.discard(session_key(ctx.cwd, ctx.chat_id))
    ctx.chat_id = store.create_chat(ctx.cwd, ctx.sessions.state, title=title)
    _invalidate_toolbar_cache()
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
    return CommandResult()


@command("/handoff", "/compact")
def _cmd_handoff(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    if not store.load_turns(ctx.cwd, chat_id=ctx.chat_id):
        print("\033[38;5;245m  nothing to handoff yet\033[0m")
        return CommandResult()
    ctx.dismissed_rot_chats.discard(session_key(ctx.cwd, ctx.chat_id))
    print("\033[38;5;245m  · running handoff [ollama]...\033[0m")
    pkt = ctx.engine.run_handoff(ctx.cwd, ctx.chat_id, ctx.sessions.state, use_ollama=True)
    ctx.chat_id = pkt.new_chat_id
    _invalidate_toolbar_cache()
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print, show_recap=False)
    src = "local Ollama (0 quota)" if pkt.used_ollama else "deterministic"
    print(f"\033[38;5;114m  ✓ Clean handoff via {src}: ~{pkt.tokens_before // 1000}k -> ~{pkt.tokens_after} tok\033[0m\n")
    print(render_markdown_ansi(pkt.summary))
    return CommandResult()


@command(args=("/rename",))
def _cmd_rename(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    new_t = line[8:].strip()
    if new_t:
        store.rename_chat(ctx.cwd, ctx.chat_id, new_t)
        _invalidate_toolbar_cache()
        print(f"\033[36m  renamed ▸ {new_t}\033[0m")
    return CommandResult()


@command("/state", args=("/state",))
def _cmd_state(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    rest = line[6:].strip()
    turn_n = len(store.load_turns(ctx.cwd, chat_id=ctx.chat_id))
    if rest.startswith("+rule ") or rest.startswith("+constraint "):
        val = rest.split(maxsplit=1)[1].strip()
        if val:
            store.append_ledger_events(ctx.cwd, [StateEvent(turn_n, "constraint", val[:32], val, "user")], chat_id=ctx.chat_id)
            print(f"\033[32m  + constraint saved:\033[0m {val}")
    elif rest.startswith("+dec ") or rest.startswith("+decision "):
        val = rest.split(maxsplit=1)[1].strip()
        if val:
            store.append_ledger_events(ctx.cwd, [StateEvent(turn_n, "decision", val[:32], val, "user")], chat_id=ctx.chat_id)
            print(f"\033[32m  + decision saved:\033[0m {val}")
    elif rest.startswith("+task "):
        val = rest[6:].strip()
        if val:
            key = f"t{len(store.get_session_state(ctx.cwd, chat_id=ctx.chat_id).open_tasks) + 1}"
            store.append_ledger_events(ctx.cwd, [StateEvent(turn_n, "task_open", key, val, "user")], chat_id=ctx.chat_id)
            print(f"\033[32m  + open task [{key}]:\033[0m {val}")
    elif rest.startswith("done "):
        key = rest[5:].strip()
        if key:
            store.append_ledger_events(ctx.cwd, [StateEvent(turn_n, "task_done", key, "", "user")], chat_id=ctx.chat_id)
            print(f"\033[32m  ✓ marked done:\033[0m {key}")
    else:
        st = store.get_session_state(ctx.cwd, chat_id=ctx.chat_id)
        if st.is_empty():
            print("\033[2m  session state ledger is empty  (use `/state +rule ...`, `+dec ...`, `+task ...`)\033[0m")
        else:
            print(f"\033[1mSLSC Session State Ledger\033[0m  \033[2m({st.event_count} events replayed)\033[0m")
            print("\033[2m" + ("─" * 74) + "\033[0m")
            if st.constraints:
                print("  \033[33mConstraints:\033[0m")
                for _, v in st.constraints.items():
                    print(f"    • {v}")
            if st.decisions:
                print("  \033[36mDecisions:\033[0m")
                for _, v in st.decisions.items():
                    print(f"    • {v}")
            if st.open_tasks:
                print("  \033[35mOpen Tasks:\033[0m")
                for k, v in st.open_tasks.items():
                    print(f"    [ ] \033[1m{k}\033[0m  {v}")
            if st.completed_tasks:
                print("  \033[32mCompleted:\033[0m")
                for k, v in list(st.completed_tasks.items())[-5:]:
                    print(f"    [x] \033[2m{k}  {v}\033[0m")
            if st.files:
                print(f"  \033[2mFiles ({len(st.files)}): {', '.join(st.files[-10:])}\033[0m")
    return CommandResult()


@command("/rewind", args=("/rewind",))
def _cmd_rewind(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    arg = line[7:].strip()
    n_pop = int(arg) if arg.isdigit() and int(arg) > 0 else 1
    popped = store.pop_turns(ctx.cwd, count=n_pop, chat_id=ctx.chat_id)
    if not popped:
        print("\033[2m  no turns to rewind\033[0m")
        return CommandResult()
    skey = session_key(ctx.cwd, ctx.chat_id)
    ctx.dismissed_rot_chats.discard(skey)
    ctx.engine.warm_pool.close_session(skey)
    store.clear_conversation_ids_for_chat(ctx.cwd, ctx.sessions.state, chat_id=ctx.chat_id)
    _invalidate_toolbar_cache()
    print(f"\033[33m  ↺ rewound {len(popped)} turn(s) & cleared upstream memory\033[0m")
    diffs = [t.diff for t in popped if t.diff.strip()]
    if diffs and (ctx.cwd / ".git").exists():
        if input("  Revert file changes from rewound turn(s)? [y/N] ").strip().lower() == "y":
            for d_txt in reversed(diffs):
                undo_patch(ctx.cwd, d_txt, apply=True)
            print("\033[32m  ✓ reverted file changes\033[0m")
    return CommandResult()


@command("/log", args=("/log",))
def _cmd_log(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    arg = line[4:].strip().lower()
    all_turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
    if not all_turns:
        print("\033[2m  this chat has no turns yet (/switch to open another)\033[0m")
        return CommandResult()
    count = len(all_turns) if arg == "all" else (int(arg) if arg.isdigit() and int(arg) > 0 else 5)
    first = max(0, len(all_turns) - count) + 1
    for n, t in enumerate(all_turns[first - 1 :], start=first):
        print(f"\n\033[90m── turn {n}/{len(all_turns)} · {t.agent} · {t.verdict} ──\033[0m")
        print(f"\033[1;36m>\033[0m \033[1m{t.prompt.strip()}\033[0m")
        print(render_markdown_ansi(t.response.strip() or "_(no response)_"))
    return CommandResult()


@command("/h", "/history")
def _cmd_h(line: str, ctx: CommandContext) -> CommandResult | None:
    for e in read_entries(ctx.engine.cfg.runlog_file)[-10:]:
        ic = "\033[32m✓\033[0m" if e.verdict == "verified" else ("\033[33m◐\033[0m" if e.verdict == "low" else "\033[31m✕\033[0m")
        print(f"  {ic} {e.task_id:<24} {e.agent:<11} {e.seconds:>5.1f}s  \033[2m{e.timestamp}\033[0m")
    return CommandResult()
