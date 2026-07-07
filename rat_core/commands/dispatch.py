"""Slash-command and `!` shell-escape dispatcher."""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

from rich.markdown import Markdown
from rich.panel import Panel

from rat_core.commands.helpers import _pick_effort, _pick_mode, _pick_model, _remember_model, _short_cwd_for
from rat_core.commands.pickers import pick_agent_or_setting, pick_and_switch_session, pick_project
from rat_core.commands.table import SLASH_COMMANDS
from rat_core.commands.types import CommandContext, CommandResult
from rat_core.engine import diff_stats, format_age, smooth_bar
from rat_core.ledger import StateEvent
from rat_core.runlog import read_entries
from rat_core.runtime import format_step_phrase
from rat_core.session import SessionConfig, session_key
from rat_core.token_diet import format_diet_report, scout_candidate_targets
from rat_core.ui import AGENT_MODES, EFFORT_LEVELS, MODE_ORDER, _invalidate_toolbar_cache, _print_color_diff, render_markdown_ansi
from rat_core.worktree import undo_patch


def _run_inline_shell(cmd_str: str, cwd: Path) -> None:
    if not cmd_str:
        return
    print(f"\n  \033[38;5;245m$ {cmd_str}\033[0m")
    try:
        proc = subprocess.run(cmd_str, cwd=str(cwd), shell=True)
        if proc.returncode != 0:
            print(f"\033[33m  exit={proc.returncode}\033[0m")
    except KeyboardInterrupt:
        print("\n\033[33m  ✕ cancelled shell command\033[0m")


def _run_subshell(cwd: Path) -> None:
    shell = os.environ.get("SHELL") or "/bin/zsh"
    env = dict(os.environ, WAKEUP_SUBSHELL="1")
    print(f"\033[2m  subshell: {shell} in {cwd}  (type `exit` or press Ctrl+D to return)\033[0m")
    try:
        subprocess.run([shell, "-i"], cwd=str(cwd), env=env)
    except KeyboardInterrupt:
        pass
    print("\033[2m  back in wakeup\033[0m")


def dispatch_command(line: str, ctx: CommandContext) -> CommandResult:
    """Handle slash commands and `!` shell escapes. Returns CommandResult(handled=False) for normal prompts."""
    store = ctx.engine.store
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)

    if line in ("!", "/sh", "/shell"):
        _run_subshell(ctx.cwd)
        return CommandResult()

    if line.startswith("!"):
        bang = line[1:].strip()
        if bang == "cd" or bang.startswith("cd "):
            target = Path(bang[2:].strip() or "~").expanduser()
            target = target if target.is_absolute() else ctx.cwd / target
            if target.is_dir():
                os.chdir(target.resolve())
                ctx.cwd = Path.cwd().resolve()
                print(f"\033[2m  cwd: {ctx.cwd}\033[0m")
            else:
                print(f"\033[31m  not a directory: {target}\033[0m")
            return CommandResult()
        _run_inline_shell(bang, ctx.cwd)
        return CommandResult()

    if line in ("/q", "/quit", "/exit", "exit", "quit"):
        wc = ctx.runtime.working_count()
        if wc > 0 and not ctx.confirm_exit:
            ctx.confirm_exit = True
            print(f"\033[33m  {wc} session(s) still working — type /quit or press ^D again to stop & exit\033[0m")
            return CommandResult()
        ctx.runtime.cancel_all()
        return CommandResult(exit_code=0)

    if line in ("/clear", "/cls", "clear", "cls"):
        print("\033[2J\033[H", end="", flush=True)
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return CommandResult()

    if line.startswith("/cd "):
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

    if line in ("/p", "/project"):
        pick_project(ctx)
        return CommandResult()

    if line.startswith("/p ") or line.startswith("/project "):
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

    if line in ("/c", "/chats", "/switch"):
        pick_and_switch_session(ctx)
        return CommandResult()

    if line == "/archive":
        if ctx.runtime.is_running(session_key(ctx.cwd, ctx.chat_id)):
            print("\033[33m  cannot archive while this session is working — stop it first with ^C\033[0m")
            return CommandResult()
        old_t = store.get_chat_title(ctx.cwd, ctx.chat_id)
        ctx.chat_id = store.archive_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
        print(f"\033[33m  archived ▸ {old_t}  (/unarchive to restore)\033[0m")
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return CommandResult()

    if line == "/archived":
        arch = store.list_archived_chats(ctx.cwd)
        if not arch:
            print("\033[38;5;245m  no archived chats in this project\033[0m")
        else:
            for c in arch:
                print(f"  \033[38;5;245m○\033[0m {c.title[:40]:<40}  \033[38;5;245m{c.turns}t · {c.chat_id}\033[0m")
        return CommandResult()

    if line == "/recall" or line.startswith("/recall "):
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

    if line == "/unarchive":
        restored = store.unarchive_last_chat(ctx.cwd, ctx.sessions.state)
        if restored:
            ctx.chat_id = restored
            print(f"\033[36m  restored ▸ {store.get_chat_title(ctx.cwd, ctx.chat_id)}\033[0m")
            ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        else:
            print("\033[2m  no archived chats in this project\033[0m")
        return CommandResult()

    if line.startswith("/queue") or line == "/qu" or line.startswith("/qu "):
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

    if line in ("/reload", "/restart"):
        if ctx.runtime.working_count() > 0:
            ctx.runtime.cancel_all()
        print("\033[36m  reloading wakeup...\033[0m")
        os.execv(sys.executable, [sys.executable, *sys.argv])

    if line in ("/new", "/reset") or line.startswith("/new "):
        title = line[4:].strip() or None if line.startswith("/new ") else None
        ctx.dismissed_rot_chats.discard(session_key(ctx.cwd, ctx.chat_id))
        ctx.chat_id = store.create_chat(ctx.cwd, ctx.sessions.state, title=title)
        _invalidate_toolbar_cache()
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return CommandResult()

    if line in ("/handoff", "/compact"):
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

    if line.startswith("/rename "):
        new_t = line[8:].strip()
        if new_t:
            store.rename_chat(ctx.cwd, ctx.chat_id, new_t)
            _invalidate_toolbar_cache()
            print(f"\033[36m  renamed ▸ {new_t}\033[0m")
        return CommandResult()

    if line == "/state" or line.startswith("/state "):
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

    if line.startswith("/verify "):
        q = line[8:].strip()
        if not q:
            print("\033[33m  usage: /verify <question>\033[0m")
            return CommandResult()
        try:
            print("\033[2m  · running ollama SLSC k=3 verify...\033[0m")
            best, ep_lbl, ep_note, _ = ctx.engine.execute_slsc_verify(q, ctx.cwd, k=3)
            if ep_lbl == "verified":
                print(f"  \033[32m✓ SLSC verified\033[0m \033[2m({ep_note} · 0 cloud quota)\033[0m")
            else:
                print(f"  \033[33m⚠ SLSC low confidence\033[0m \033[2m({ep_note} · recommend cloud agent)\033[0m")
            ctx.console.print(Markdown(best))
        except Exception as exc:
            print(f"\033[31m  verify failed: {exc}\033[0m")
        return CommandResult()

    if line == "/diff":
        turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
        diff_txt = turns[-1].diff if (turns and turns[-1].diff.strip()) else ""
        if not diff_txt and (ctx.cwd / ".git").exists():
            proc = subprocess.run(["git", "diff"], cwd=str(ctx.cwd), capture_output=True, text=True, check=False)
            diff_txt = proc.stdout.strip()
        if diff_txt:
            _print_color_diff(diff_txt)
        else:
            print("\033[2m  no diff in last turn or working tree\033[0m")
        return CommandResult()

    if line == "/open" or line.startswith("/open "):
        from rat_core.commands.open_file import run_open

        last = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
        run_open(line[5:], last[-1].diff if last else "", ctx.cwd)
        return CommandResult()

    if line == "/why":
        last = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
        claims = last[-1].unsupported_claims if last else []
        if not claims:
            print("\033[2m  no unverified claims in the last turn\033[0m")
            return CommandResult()
        for n, u in enumerate(claims, start=1):
            reason, sep, claim = u.partition(": ")
            if not sep:
                reason, claim = "unverified", u
            print(f"\n  \033[33m{n}. {reason}\033[0m")
            print(render_markdown_ansi(claim.strip()))
        return CommandResult()

    if line == "/allow":
        from rat_core.permissions import add_allow_rules, rule_state, settings_path

        last = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
        denied = last[-1].denied if last else []
        if not denied:
            print("\033[2m  nothing was blocked in the last turn\033[0m")
            return CommandResult()
        granted: list[str] = []
        for d in denied:
            print(f"\n  \033[31m⛔ {d.get('target') or d.get('action', 'tool') + ' (target not reported)'}\033[0m")
            rules = d.get("rules") or []
            if not rules:
                print(f"\033[2m  agy didn't report the target; add a rule by hand in {settings_path()}\033[0m")
                continue
            for rule in rules:
                state = rule_state(rule)
                if state == "deny":
                    print(f"\033[2m  {rule} is in your deny list; edit {settings_path()} to change that\033[0m")
                elif state == "allow":
                    print(f"\033[2m  {rule} is already allowed\033[0m")
                elif input(f"  Always allow {rule}? [y/N] ").strip().lower() == "y":
                    granted += add_allow_rules([rule])
        if granted:
            print(f"\033[32m  ✓ added to {settings_path()}: {', '.join(granted)}\033[0m")
            print("\033[2m  /retry to rerun the turn with the new rules\033[0m")
        return CommandResult()

    if line == "/review":
        if not (ctx.cwd / ".git").exists():
            print("\033[33m  /review requires a git repository\033[0m")
            return CommandResult()
        proc = subprocess.run(["git", "diff", "HEAD"], cwd=str(ctx.cwd), capture_output=True, text=True, check=False)
        diff_txt = proc.stdout.strip()
        if not diff_txt:
            print("\033[2m  no changes to review\033[0m")
            return CommandResult()
        review_prompt = (
            "Review this git diff concisely for bugs, edge cases, and regressions. "
            "Bullet points only, max 150 words.\n\n```diff\n"
            + diff_txt[:12000]
            + "\n```"
        )
        return CommandResult(handled=True, inline_prompt=review_prompt)

    if line == "/commit":
        if not (ctx.cwd / ".git").exists():
            print("\033[33m  /commit requires a git repository\033[0m")
            return CommandResult()
        proc = subprocess.run(["git", "diff", "--staged"], cwd=str(ctx.cwd), capture_output=True, text=True, check=False)
        staged = proc.stdout.strip()
        if not staged:
            print("\033[2m  nothing staged (use `!git add ...` first)\033[0m")
            return CommandResult()
        if not shutil.which("ollama"):
            print("\033[33m  ollama not found on PATH\033[0m")
            return CommandResult()
        msg_prompt = (
            "Write a single-line conventional git commit message (max 72 chars, no quotes, no preamble) "
            "for this staged diff:\n\n" + staged[:8000]
        )
        try:
            print("\033[2m  · drafting commit [ollama]...\033[0m")
            draft = subprocess.run(
                ["ollama", "run", ctx.engine.cfg.local_model, msg_prompt],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=30.0,
                check=False,
            )
            commit_msg = (draft.stdout.strip().splitlines()[0] if draft.stdout.strip() else "").strip("`\"' ")
            if not commit_msg:
                print("\033[33m  could not draft commit message\033[0m")
                return CommandResult()
            print(f"  \033[36mcommit:\033[0m {commit_msg}")
            if input("  Commit with this message? [y/N] ").strip().lower() == "y":
                res = subprocess.run(["git", "commit", "-m", commit_msg], cwd=str(ctx.cwd), capture_output=True, text=True, check=False)
                print("\033[32m  ✓ committed\033[0m" if res.returncode == 0 else f"\033[31m  commit failed: {res.stderr.strip()}\033[0m")
            else:
                print("\033[2m  commit cancelled\033[0m")
        except KeyboardInterrupt:
            print("\n\033[33m  ✕ cancelled commit\033[0m")
        except Exception as exc:
            print(f"\033[31m  commit failed: {exc}\033[0m")
        return CommandResult()

    if line == "/undo":
        if not (ctx.cwd / ".git").exists():
            print("\033[33m  /undo requires a git repository\033[0m")
            return CommandResult()
        turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
        diff_txt = turns[-1].diff if (turns and turns[-1].diff.strip()) else ""
        ok, msg = undo_patch(ctx.cwd, diff_txt)
        if not ok:
            print(f"\033[33m  cannot undo: {msg}\033[0m")
            return CommandResult()
        _print_color_diff(diff_txt)
        if input("  Revert exactly these changes? [y/N] ").strip().lower() != "y":
            print("\033[2m  undo cancelled\033[0m")
            return CommandResult()
        ok, msg = undo_patch(ctx.cwd, diff_txt, apply=True)
        print("\033[33m  ↺ reverted last turn\033[0m" if ok else f"\033[31m  undo failed: {msg}\033[0m")
        return CommandResult()

    if line == "/bg" or line.startswith("/bg "):
        bg_prompt = line[3:].strip()
        if not bg_prompt:
            statuses = ctx.runtime.active_statuses()
            if not statuses:
                print("\033[2m  no active background runs (/bg <prompt> to start one)\033[0m")
            else:
                for skey, (st, det) in statuses.items():
                    print(f"  \033[36m●\033[0m {skey} [{st}] {det}")
            return CommandResult()
        ctx.runtime.submit(ctx.cwd, ctx.chat_id, bg_prompt, config=cfg, use_worktree=True)
        print("\033[36m  ▸ started in background worktree\033[0m")
        return CommandResult()

    if line == "/trim":
        turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
        if not turns:
            print("\033[2m  nothing to trim yet\033[0m")
            return CommandResult()
        before_t, after_t = ctx.engine.trim_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
        ctx.dismissed_rot_chats.discard(session_key(ctx.cwd, ctx.chat_id))
        _invalidate_toolbar_cache()
        print(f"\033[32m  ✓ trimmed in-place: ~{before_t // 1000}k -> ~{after_t} tok (same chat kept)\033[0m")
        return CommandResult()

    if line == "/rewind" or line.startswith("/rewind "):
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

    if line == "/health":
        turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
        h = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
        col = {"ok": "green", "drifting": "yellow", "rot": "red"}[h.level]
        pfx = "" if h.tokens_exact else "~"
        used_pct = min(100, int((h.last_tokens / max(1, h.token_cap)) * 100))
        rw_s = f" (+{h.burn_per_turn // 1000}k/turn · ~{h.est_turns_left}t left)" if h.est_turns_left is not None else ""
        ca_s = f"\nKV Cache: [bold]{h.cache_hit_pct}%[/bold] cached on last turn" if h.cache_hit_pct > 0 else ""
        thr_s = f" · thrashing [red]{h.thrash_file} ×{h.thrash_count}[/red]" if h.thrash_count >= 3 else ""
        rx_s = f"\nPrescription: [bold]{h.prescription}[/bold]" if h.prescription else ""
        body = (
            f"[bold {col}]Vitality: ♥ {h.score}% ({h.syndrome.upper()})[/bold {col}]  [dim]({h.reason})[/dim]\n"
            f"Window: [bold]{pfx}{h.last_tokens:,}[/bold] / {h.token_cap:,} ({used_pct}%){rw_s}\n"
            f"Signal vs Noise: [bold]{h.signal_pct}%[/bold] dialogue/code"
            f"{ca_s}\n"
            f"Stability: [bold]{h.corrections}[/bold] corrections · [bold]{h.verifier_flags}[/bold] flags{thr_s}"
            f"{rx_s}"
        )
        ctx.console.print(Panel(body, title="Chat Health (5-Signal)", border_style=col, expand=False))
        return CommandResult()

    if line == "/log" or line.startswith("/log "):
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

    if line in ("/h", "/history"):
        for e in read_entries(ctx.engine.cfg.runlog_file)[-10:]:
            ic = "\033[32m✓\033[0m" if e.verdict == "verified" else ("\033[33m◐\033[0m" if e.verdict == "low" else "\033[31m✕\033[0m")
            print(f"  {ic} {e.task_id:<24} {e.agent:<11} {e.seconds:>5.1f}s  \033[2m{e.timestamp}\033[0m")
        return CommandResult()

    if line.startswith("/quota "):
        parts = line.split()
        if parts[1] == "sync":
            from rat_core.agy_usage import fetch_usage

            try:
                usage = fetch_usage()
            except Exception as e:  # agy missing / timeout
                usage = {}
                print(f"\033[31m  sync failed: {e}\033[0m")
            for lane, v in usage.items():
                d7 = v["seven_day_rem"]
                if d7 is None:
                    continue
                h5 = v["five_hour_rem"]
                if h5 is None and d7 == 0:
                    h5 = 0  # exhausted week pauses the 5h window
                store.write_agy_limit(lane, d7, h5)
                print(f"\033[36m  synced {lane}: 7d {d7}%" + (f" · 5h {h5}%" if h5 is not None else "") + "\033[0m")
            if not usage:
                print("\033[33m  no quota lines parsed from `agy -p /usage`\033[0m")
        elif len(parts) >= 3 and parts[1] == "credits":
            try:
                c_val = int(parts[2])
                store.write_credits(c_val)
                print(f"\033[36m  saved AI credits: {c_val}\033[0m")
            except ValueError:
                print("\033[31m  invalid credit number\033[0m")
        elif len(parts) >= 3 and parts[1] in ("agy-claude", "agy-gemini", "agy-orch"):
            lane = "agy-gemini" if parts[1] == "agy-orch" else parts[1]
            try:
                d7 = int(parts[2].rstrip("%"))
                h5 = int(parts[3].rstrip("%")) if len(parts) >= 4 else None
                store.write_agy_limit(lane, d7, h5)
                print(f"\033[36m  saved {lane}: 7d {d7}%" + (f" · 5h {h5}%" if h5 is not None else "") + "\033[0m")
            except ValueError:
                print("\033[31m  invalid percentage\033[0m")
        else:
            print("\033[33m  usage: /quota <agy-claude|agy-gemini|agy-orch> <7d%> [5h%]  or  /quota credits <amount>\033[0m")
        return CommandResult()

    if line == "/status":
        for r in ctx.engine.probe_runtimes():
            dot = "\033[32m●\033[0m" if (r.available and r.healthy) else ("\033[33m◐\033[0m" if r.available else "\033[2m○\033[0m")
            print(f"  {dot} {r.name:<11} \033[2m{r.note}\033[0m")
        wc = ctx.runtime.working_count()
        uc = ctx.sessions.unread_count()
        qc = len(ctx.sessions.list_queue(ctx.cwd, ctx.chat_id))
        if wc or uc or qc:
            print(f"  \033[2msessions: {wc} working · {uc} unread · {qc} queued here\033[0m")
        return CommandResult()

    if line in ("/retry", "/r"):
        turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
        if not turns:
            print("\033[2m  nothing to retry yet\033[0m")
            return CommandResult()
        return CommandResult(handled=True, inline_prompt=turns[-1].prompt)

    if line.startswith("/race "):
        parts = line.split(maxsplit=2)
        if len(parts) < 3:
            print("\033[33m  usage: /race <agent1,agent2> <prompt>\033[0m")
            return CommandResult()
        agents = [a.strip() for a in parts[1].split(",") if a.strip()]
        race_prompt = parts[2].strip()
        if len(agents) < 2 or not race_prompt:
            print("\033[33m  /race requires at least 2 agents, e.g. /race agy-claude,agy-orch <prompt>\033[0m")
            return CommandResult()
        print(f"\033[2m  · racing {', '.join(agents)} on isolated worktrees...\033[0m")
        ctx.runtime.submit_race(ctx.cwd, ctx.chat_id, agents, race_prompt)
        return CommandResult()

    if line == "/steps":
        skey = session_key(ctx.cwd, ctx.chat_id)
        entry = ctx.view.last_steps.get(skey)
        if not entry:
            print("\033[2m  no recorded steps for this session yet\033[0m")
            return CommandResult()
        el_tot, steps = entry
        print(f"\n  \033[1m▾ Worked for {el_tot:.1f}s · {len(steps)} step(s)\033[0m")
        for st in steps:
            phrase = format_step_phrase(st.verb, st.summary, False)
            print(f"    \033[36m{phrase}\033[0m  \033[2m({st.elapsed:.1f}s)\033[0m")
            if st.raw_detail and st.raw_detail != st.summary:
                print(f"      \033[2m{st.raw_detail}\033[0m")
        return CommandResult()

    if line == "/apply":
        wt_info = ctx.sessions.get_last_worktree(ctx.cwd, ctx.chat_id)
        if wt_info is None:
            print("\033[2m  no pending worktree diff to apply for this session\033[0m")
            return CommandResult()
        wt_path, wt_branch, wt_diff = wt_info
        nf, ins, dels = diff_stats(wt_diff)
        print(f"  \033[36mworktree {wt_branch}:\033[0m {nf} file(s) \033[32m+{ins}\033[0m \033[31m-{dels}\033[0m")
        _print_color_diff(wt_diff[:4000])
        if input("  Apply this patch to working tree? [y/N] ").strip().lower() == "y":
            proc = subprocess.run(
                ["git", "apply", "--whitespace=nowarn", "-"],
                cwd=str(ctx.cwd),
                input=wt_diff,
                capture_output=True,
                text=True,
                check=False,
            )
            if proc.returncode == 0:
                ctx.sessions.clear_last_worktree(ctx.cwd, ctx.chat_id)
                print("\033[32m  ✓ applied worktree changes\033[0m")
            else:
                print(f"\033[31m  apply failed: {proc.stderr.strip()}\033[0m")
        else:
            print("\033[2m  apply cancelled\033[0m")
        return CommandResult()

    if line == "/assist" or line.startswith("/assist "):
        arg = line[7:].strip().lower()
        if arg in ("on", "1", "true"):
            ctx.sessions.state.assist_mode = True
        elif arg in ("off", "0", "false"):
            ctx.sessions.state.assist_mode = False
        else:
            ctx.sessions.state.assist_mode = not ctx.sessions.state.assist_mode
        store.save_state(ctx.sessions.state)
        print(f"\033[36m  assist ▸ {'on' if ctx.sessions.state.assist_mode else 'off'}\033[0m")
        return CommandResult()

    if line == "/lean" or line.startswith("/lean "):
        arg = line[5:].strip().lower()
        if arg in ("on", "1", "true"):
            ctx.sessions.state.lean_mode = True
        elif arg in ("off", "0", "false"):
            ctx.sessions.state.lean_mode = False
        else:
            ctx.sessions.state.lean_mode = not ctx.sessions.state.lean_mode
        store.save_state(ctx.sessions.state)
        print(f"\033[36m  lean ▸ {'on' if ctx.sessions.state.lean_mode else 'off'} (--disable-slash-commands)\033[0m")
        return CommandResult()

    if line == "/diet":
        print(format_diet_report(ctx.sessions.state.diet_stats))
        return CommandResult()

    if line == "/agent" or line.startswith("/agent ") or line.startswith("/a "):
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
                print(f"\033[31m  {exc}\033[0m")
                return CommandResult()
        ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(new_ag, cfg.model, cfg.mode, cfg.effort))
        _invalidate_toolbar_cache()
        print(f"\033[36m  route ▸ {new_ag or 'auto (triage: on)'}\033[0m")
        return CommandResult()

    if line == "/model" or line.startswith("/model "):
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
        ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, new_m, cfg.mode, cfg.effort))
        _invalidate_toolbar_cache()
        print(f"\033[36m  model ▸ {new_m or 'default'}\033[0m")
        return CommandResult()

    if line == "/mode" or line.startswith("/mode "):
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
                print(f"\033[33m  unknown mode `{val}` (choose: {', '.join(MODE_ORDER)})\033[0m")
                return CommandResult()
            new_md = val
        ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, cfg.model, new_md, cfg.effort))
        _invalidate_toolbar_cache()
        ro = " (read-only enforced)" if new_md != "build" else " (read/write)"
        print(f"\033[36m  mode ▸ {new_md}\033[0m\033[2m{ro}\033[0m")
        return CommandResult()

    for m_cand in MODE_ORDER:
        if line == f"/{m_cand}" or line.startswith(f"/{m_cand} "):
            inline_rest = line[len(m_cand) + 1 :].strip()
            ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, cfg.model, m_cand, cfg.effort))
            _invalidate_toolbar_cache()
            ro = " (read-only enforced)" if m_cand != "build" else " (read/write)"
            print(f"\033[36m  mode ▸ {m_cand}\033[0m\033[2m{ro}\033[0m")
            return CommandResult(handled=True, inline_prompt=inline_rest or None)

    if line == "/effort" or line.startswith("/effort "):
        parts = line.split(maxsplit=1)
        if len(parts) < 2:
            picked_ef = _pick_effort(cfg.effort)
            if not picked_ef:
                return CommandResult()
            new_ef = picked_ef
        else:
            val = parts[1].strip().lower()
            if val not in EFFORT_LEVELS:
                print(f"\033[33m  unknown effort `{val}` (choose: {', '.join(EFFORT_LEVELS)})\033[0m")
                return CommandResult()
            new_ef = val
        ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, cfg.model, cfg.mode, new_ef))
        _invalidate_toolbar_cache()
        print(f"\033[36m  effort ▸ {new_ef}\033[0m")
        return CommandResult()

    if line in ("/help", "/?"):
        print("\033[1mQuotas & Runtimes\033[0m  \033[2m(no ~ = exact API · ~ = estimated from calibration + live tokens)\033[0m")
        print("\033[2m" + ("─" * 78) + "\033[0m")
        agy_raw = store.read_agy_limits()
        for r in ctx.engine.probe_runtimes():
            dot = "\033[32m●\033[0m" if (r.available and r.healthy) else ("\033[33m◐\033[0m" if r.available else "\033[2m○\033[0m")
            if r.d7_rem is not None:
                q_col = "31" if r.d7_rem < 15 else ("33" if r.d7_rem < 40 else "32")
                t = "~" if r.quota_source == "estimated" else ""
                d7_col = f"{t}{r.d7_rem:.0f}%".rjust(4)
                h5_part = f"  5h {(t + f'{r.h5_rem:.0f}%').rjust(4)}" if r.h5_rem is not None else "          "
                age = format_age(r.quota_age_seconds)
                src_tag = f"{r.quota_source}" + (f", {age}" if age else "")
                spent = int((agy_raw.get(r.name) or {}).get("spent_tokens") or 0)
                sp_part = f" · +{spent // 1000}k" if spent > 0 else ""
                print(f"  {dot} {r.name:<11} 7d {d7_col} \033[{q_col}m{smooth_bar(r.d7_rem, 10)}\033[0m{h5_part}  \033[2m({src_tag}{sp_part})\033[0m")
            else:
                print(f"  {dot} {r.name:<11} \033[2m{r.note}\033[0m")

        turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
        h = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
        h_col = {"ok": "32", "drifting": "33", "rot": "31"}[h.level]
        exact_tag = "exact API tokens" if h.tokens_exact else "estimated tokens"
        print(
            f"\n\033[1mChat Health\033[0m  \033[{h_col}m{h.short_badge()}\033[0m  "
            f"\033[2m· {exact_tag} · turns {h.turns} · fix {h.corrections} · flags {h.verifier_flags}\033[0m"
        )
        print("\n\033[1mCommands & Hotkeys\033[0m")
        print("\033[2m" + ("─" * 74) + "\033[0m")
        for cmd, desc in SLASH_COMMANDS:
            print(f"  \033[36m{cmd:<12}\033[0m \033[2m{desc}\033[0m")
        print("\033[2m  !<cmd>       run shell command inline (!git status, !pytest)\033[0m")
        print("\033[2m  @file        attach file contents (Tab completes repo files)\033[0m")
        print("\033[2m  Hotkeys:     ⇧Tab/^T mode · ^A agent · ^G pin · ^P proj · ^O switch · ^N new · ^X archive · ^R history · ^Z suspend · Alt+Enter newline\033[0m")
        return CommandResult()

    if line == "/doctor":
        turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
        h = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
        if not turns or h.level == "ok":
            print(f"\033[32m  ♥ {h.score}% ({h.syndrome}) · {h.reason}\033[0m")
        else:
            print(f"\033[33m  ♥ {h.score}% ({h.syndrome}) · {h.reason}\033[0m")
            print(f"\033[2m  prescription: {h.prescription}\033[0m")
        return CommandResult()

    if line == "/pin" or line.startswith("/pin "):
        raw_p = line[4:].strip()
        if not raw_p:
            print("\033[2m  usage: /pin <prompt>  (or type @file#Symbol / @file:start-end inline; Tab completes both)\033[0m")
            return CommandResult()
        hits = scout_candidate_targets(raw_p, ctx.cwd)
        if hits:
            top_refs = " ".join(f"@{h.rel_path}:{h.start_line}-{h.end_line}" for h in hits[:3])
            return CommandResult(handled=True, inline_prompt=f"{raw_p} {top_refs}")
        return CommandResult(handled=True, inline_prompt=raw_p)

    return CommandResult(handled=False)
