"""Slash commands: diffs, edits, verification, retries and races."""
from __future__ import annotations

import shutil
import subprocess

from rich.markdown import Markdown

from rat_core.commands.types import CommandContext, CommandResult
from rat_core.engine import diff_stats
from rat_core.runtime import format_step_phrase
from rat_core.session import session_key
from rat_core.ui import _print_color_diff, render_markdown_ansi
from rat_core.worktree import undo_patch
from rat_core.commands.registry import command


@command(args=("/verify",))
def _cmd_verify(line: str, ctx: CommandContext) -> CommandResult | None:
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


@command("/diff")
def _cmd_diff(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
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


@command("/open", args=("/open",))
def _cmd_open(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    from rat_core.commands.open_file import run_open

    last = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
    run_open(line[5:], last[-1].diff if last else "", ctx.cwd)
    return CommandResult()


@command("/why")
def _cmd_why(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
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


@command("/allow", "/allow all")
def _cmd_allow(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    from rat_core.permissions import add_allow_rules, rule_state, settings_path

    allow_all = line == "/allow all"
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
            elif allow_all:
                granted += add_allow_rules([rule])
            else:
                ans = input(f"  Always allow {rule}? [y/a(ll)/N] ").strip().lower()
                if ans in ("a", "all"):
                    allow_all = True
                    granted += add_allow_rules([rule])
                elif ans == "y":
                    granted += add_allow_rules([rule])
    if granted:
        print(f"\033[32m  ✓ added to {settings_path()}: {', '.join(granted)}\033[0m")
        if last and last[-1].prompt.strip():
            if input("  Retry last turn now? [Y/n] ").strip().lower() in ("", "y", "yes"):
                return CommandResult(handled=True, inline_prompt=last[-1].prompt)
    return CommandResult()


@command("/review")
def _cmd_review(line: str, ctx: CommandContext) -> CommandResult | None:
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


@command("/commit")
def _cmd_commit(line: str, ctx: CommandContext) -> CommandResult | None:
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


@command("/undo")
def _cmd_undo(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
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


@command("/bg", args=("/bg",))
def _cmd_bg(line: str, ctx: CommandContext) -> CommandResult | None:
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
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


@command("/retry", "/r")
def _cmd_retry(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
    if not turns:
        print("\033[2m  nothing to retry yet\033[0m")
        return CommandResult()
    return CommandResult(handled=True, inline_prompt=turns[-1].prompt)


@command(args=("/race",))
def _cmd_race(line: str, ctx: CommandContext) -> CommandResult | None:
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


@command("/steps")
def _cmd_steps(line: str, ctx: CommandContext) -> CommandResult | None:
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


@command("/apply")
def _cmd_apply(line: str, ctx: CommandContext) -> CommandResult | None:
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
