"""/router (learned routing: mode, stats, warm start), /ladder (model ladder) and /gh (this project's GitHub repo, CI and PRs)."""
from __future__ import annotations

import json
import re
import shutil
import subprocess

from dataclasses import replace

from rat import cost_report, github_ctx, model_ladder, route_control
from rat.budget_guard import parse_token_amount
from rat.commands.registry import command
from rat.commands.types import CommandContext, CommandResult
from rat.learned_router import MODES, format_stats, rows_from_runlog
from rat.runlog import read_entries
from rat.style import BOLD, C_ACCENT, C_ERROR, C_MUTED, C_WARN, RESET

_ROUTER_USAGE = "/router [stats · order · shadow · learned · fit · reset]"


@command("/router", args=("/router",))
def _cmd_router(line: str, ctx: CommandContext) -> CommandResult | None:
    arg = line[len("/router"):].strip().lower()
    router = ctx.engine.router
    if arg in ("", "stats"):
        print(format_stats(router))
        print(f"{C_MUTED}  {_ROUTER_USAGE}{RESET}")
        return CommandResult()
    if arg in MODES:
        router.set_mode(arg)
        note = "  (RAT_ROUTER in the environment still wins)" if router.mode() != arg else ""
        print(f"{C_ACCENT}  router mode: {arg}{RESET}{C_MUTED}{note}{RESET}")
        return CommandResult()
    if arg == "fit":
        used = router.fit(rows_from_runlog(read_entries(ctx.engine.cfg.runlog_file)))
        print(f"{C_ACCENT}  learned from {used} logged calls{RESET} {C_MUTED}(runlog.jsonl; earlier state replaced){RESET}")
        return CommandResult()
    if arg == "reset":
        router.reset()
        print(f"{C_MUTED}  learned routing cleared{RESET}")
        return CommandResult()
    print(f"{C_ERROR}  usage: {_ROUTER_USAGE}{RESET}")
    return CommandResult()


_LADDER_USAGE = ("/ladder [big · small · off · top <rung, e.g. sonnet|opus|neon-high> · "
                 "cap <light|routine|complex> <N>k · calls <N> · forget (drop the kept rung) · reset]")


def _rung_for(name: str, lane: str | None) -> int | None:
    """The rung named in `/ladder top`, on the chat's lane first, then on any lane's ladder."""
    idx = model_ladder.rung_by_name(name, lane)
    if idx is not None:
        return idx
    for ln in model_ladder.LANE_LADDERS:
        idx = model_ladder.rung_by_name(name, ln)
        if idx is not None:
            return idx
    return None


@command("/ladder", args=("/ladder",))
def _cmd_ladder(line: str, ctx: CommandContext) -> CommandResult | None:
    parts = line[len("/ladder"):].strip().lower().split()
    store, cwd, chat = ctx.engine.store, ctx.cwd, ctx.chat_id
    cur = model_ladder.load_ladder(store, cwd, chat)
    pinned = ctx.sessions.get_config(cwd, chat)
    lane = pinned.agent
    new = None
    if not parts:
        print(f"{C_ACCENT}  {model_ladder.format_settings(cur, lane, pinned.model)}{RESET}")
        print(f"{C_MUTED}  {_LADDER_USAGE}{RESET}")
        return CommandResult()
    head, rest = parts[0], parts[1:]
    if head in ("big", "on", "small"):
        new = replace(cur, enabled=True, profile="small" if head == "small" else "big")
    elif head == "off":
        new = replace(cur, enabled=False, kept_rung=None)
    elif head == "top" and len(rest) == 1 and _rung_for(rest[0], lane) is not None:
        new = replace(cur, ceiling=_rung_for(rest[0], lane))
    elif head == "cap" and len(rest) == 2 and rest[0] in model_ladder.TIERS and parse_token_amount(rest[1]):
        new = replace(cur, caps={**cur.caps, rest[0]: parse_token_amount(rest[1])})
    elif head == "calls" and len(rest) == 1 and rest[0].isdigit() and int(rest[0]) > 0:
        new = replace(cur, max_model_calls=int(rest[0]))
    elif head == "forget":
        new = replace(cur, kept_rung=None)
    elif head == "reset":
        model_ladder.clear_ladder(store, cwd, chat)
        print(f"{C_MUTED}  ladder settings cleared for this chat{RESET}")
        return CommandResult()
    if new is None:
        print(f"{C_ERROR}  usage: {_LADDER_USAGE}{RESET}")
        return CommandResult()
    model_ladder.save_ladder(store, cwd, chat, new)
    print(f"{C_ACCENT}  {model_ladder.format_settings(new, lane, pinned.model)}{RESET}")
    return CommandResult()


def _gh_json(args: list[str], cwd) -> list | None:
    try:
        proc = subprocess.run(["gh", *args], cwd=str(cwd), capture_output=True, text=True, timeout=15.0,
                              stdin=subprocess.DEVNULL, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    try:
        data = json.loads(proc.stdout or "[]")
    except ValueError:
        return None
    return data if isinstance(data, list) else None


@command("/gh")
def _cmd_gh(line: str, ctx: CommandContext) -> CommandResult | None:
    if github_ctx.is_github_workspace(ctx.cwd):
        projects = github_ctx.workspace_projects(ctx.cwd)
        print(f"{BOLD}github workspace{RESET}  {C_MUTED}{len(projects)} projects{RESET}")
        for pid, root in projects[:60]:
            repo = github_ctx.detect_repo(root)
            where = f"{repo.slug} · {repo.branch or 'detached'}" if repo else "not a GitHub repo"
            print(f"  {pid:<28} {C_MUTED}{where}{RESET}")
        if len(projects) > 60:
            print(f"  {C_MUTED}… +{len(projects) - 60} more{RESET}")
        return CommandResult()
    repo = github_ctx.detect_repo(ctx.cwd)
    if repo is None:
        print(f"{C_MUTED}  this project has no GitHub remote{RESET}")
        return CommandResult()
    print(f"{BOLD}{repo.slug}{RESET}  {C_MUTED}branch {repo.branch or 'detached'}"
          f"{' · ' + ', '.join(repo.workflows) if repo.workflows else ''}{RESET}")
    if not shutil.which("gh"):
        print(f"{C_WARN}  install and sign in to the GitHub CLI (`gh`) to see runs and pull requests{RESET}")
        return CommandResult()
    run_args = ["run", "list", "--limit", "5", "--json", "databaseId,workflowName,status,conclusion,headSha"]
    if repo.branch:
        run_args[2:2] = ["--branch", repo.branch]
    runs = _gh_json(run_args, repo.root)
    if runs is None:
        print(f"{C_WARN}  `gh run list` failed (signed in? `gh auth status`){RESET}")
    else:
        print(f"  {C_MUTED}runs{RESET}" if runs else f"  {C_MUTED}no runs on this branch{RESET}")
        for r in runs:
            concl = r.get("conclusion") or r.get("status") or "?"
            color = C_ACCENT if concl == "success" else (C_ERROR if concl in ("failure", "timed_out") else C_MUTED)
            print(f"    {color}{concl:<10}{RESET} {r.get('workflowName') or ''} #{r.get('databaseId')} "
                  f"{C_MUTED}{str(r.get('headSha') or '')[:7]}{RESET}")
    prs = _gh_json(["pr", "list", "--limit", "5", "--json", "number,title,headRefName,isDraft"], repo.root)
    if prs:
        print(f"  {C_MUTED}open pull requests{RESET}")
        for p in prs:
            draft = " (draft)" if p.get("isDraft") else ""
            print(f"    #{p.get('number')} {p.get('title') or ''}{C_MUTED}{draft} · {p.get('headRefName') or ''}{RESET}")
    elif prs is not None:
        print(f"  {C_MUTED}no open pull requests{RESET}")
    print(f"{C_MUTED}  ask about a red CI run and RAT attaches its failing log lines to the prompt{RESET}")
    return CommandResult()


@command("/cost", args=("/cost",))
def _cmd_cost(line: str, ctx: CommandContext) -> CommandResult | None:
    arg = line[len("/cost"):].strip()
    if arg == "backfill":
        from rat import cost_backfill  # noqa: PLC0415
        r = cost_backfill.backfill(ctx.engine.cfg.runlog_file)
        print(f"{C_ACCENT}  filled {r['filled']} runs from raw logs{RESET}{C_MUTED} ({r['no_cost_in_raw']} had no cost; backup: runlog.jsonl.bak){RESET}")
        return CommandResult()
    if arg == "resets":
        from rat.reset_log import read_resets  # noqa: PLC0415
        cfg = ctx.engine.cfg
        s = cost_report.summarize_resets(read_entries(cfg.runlog_file), read_resets(cfg.resets_file))
        print(f"{C_ACCENT}{cost_report.format_resets(s)}{RESET}")
        return CommandResult()
    if arg == "burn":
        claude_map, gemini_map = ctx.engine.store._scan_ide_tokens_uncached()  # noqa: SLF001
        print(f"{C_ACCENT}{cost_report.format_burn(cost_report.top_burners({'claude': claude_map, 'gemini': gemini_map}))}{RESET}")
        return CommandResult()
    by_lane = arg.startswith("lanes")
    if by_lane:
        arg = arg[len("lanes"):].strip()
    m = re.fullmatch(r"(\d+)\s*(?:d|days?)?", arg.lower() or "7")
    n = m.group(1) if m else ""
    if not (n.isdigit() and int(n) > 0):
        # "/cost 30d" or "/cost week" used to show the default 7 days as if that was what was asked for
        print(f"{C_WARN}  usage: /cost [days · lanes [days] · backfill · resets]  (e.g. /cost 30){RESET}")
        return CommandResult()
    days = int(n)
    if by_lane:
        entries = read_entries(ctx.engine.cfg.runlog_file)
        s = cost_report.summarize_lane_tier(entries, days)
        from rat.config import DEFAULT_TOKENS_PER_PCT_7D
        limits = ctx.engine.store.read_agy_limits()
        tpp = {k: int(v.get("tokens_per_pct_7d") or DEFAULT_TOKENS_PER_PCT_7D)
               for k, v in limits.items() if isinstance(v, dict)}
        windows = {**cost_report.lane_windows(ctx.engine.store), **cost_report.claude_window(ctx.engine.store)}
        claude_share = cost_report.summarize_claude_share(entries, days)
        out = cost_report.format_lane_tier(s, days, tpp, windows, claude_share=claude_share)
        print(f"{C_ACCENT}{out}{RESET}")
        return CommandResult()
    summary = cost_report.summarize(read_entries(ctx.engine.cfg.runlog_file), days)
    print(f"{C_ACCENT}{cost_report.format_report(summary, days)}{RESET}")
    return CommandResult()


@command("/route", args=("/route",))
def _cmd_route(line: str, ctx: CommandContext) -> CommandResult | None:
    """Show or set lane, model and effort together (/agent, /model and /effort one at a time still work)."""
    from rat.models import get_model_effort, set_model_effort
    from rat.session import SessionConfig
    from rat.ui import EFFORT_LEVELS, _invalidate_toolbar_cache

    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    args = line[len("/route"):].split()
    if not args:
        ladder = model_ladder.format_settings(model_ladder.load_ladder(ctx.engine.store, ctx.cwd, ctx.chat_id),
                                              cfg.agent, cfg.model)
        print(route_control.format_route_status(cfg.agent, cfg.model, cfg.mode, cfg.effort, ladder))
        return CommandResult()
    change = route_control.parse_route_args(args, tuple(EFFORT_LEVELS))
    if change == "history":
        rows = read_entries(ctx.engine.cfg.runlog_file, last=route_control.parse_history_count(args) * 4)
        print(route_control.format_route_history(rows, route_control.parse_history_count(args)))
        return CommandResult()
    if isinstance(change, str):
        print(f"{C_WARN}  {change}{RESET}")
        return CommandResult()
    lane = cfg.agent
    if change.set_lane:
        lane = None
        if change.lane is not None:
            try:
                lane = ctx.engine.choose_agent(preferred=change.lane).agent
            except Exception as exc:
                print(f"{C_ERROR}  {exc}{RESET}")
                return CommandResult()
    model = change.model if change.set_model else cfg.model
    if change.effort:
        set_model_effort(ctx.sessions.state, lane, model, change.effort)
        ctx.sessions.state.effort = change.effort
        effort = change.effort
    else:
        effort = get_model_effort(ctx.sessions.state, lane, model, cfg.effort)
    ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(lane, model, cfg.mode, effort))
    _invalidate_toolbar_cache()
    print(f"{C_ACCENT}  route ▸ {lane or 'auto'} · {model or 'lane default'} · {effort}{RESET}")
    return CommandResult()


_BUDGET_USAGE = "/budget [<N>k · off · mode ask|downgrade|block · lane <agent>]"


@command("/budget", args=("/budget",))
def _cmd_budget(line: str, ctx: CommandContext) -> CommandResult | None:
    """This chat's token cap. The budget breaker and the dock tell users to type /budget, so it must exist."""
    from rat.budget_guard import (
        clear_chat_budget,
        evaluate_chat_budget,
        load_chat_budget,
        save_chat_budget,
    )
    from rat.ui import _invalidate_toolbar_cache

    store, cwd, chat = ctx.engine.store, ctx.cwd, ctx.chat_id
    parts = line[len("/budget"):].strip().lower().split()
    cur = load_chat_budget(store, cwd, chat)
    if not parts:
        if cur.cap_tokens is None:
            print(f"{C_MUTED}  no budget for this chat · /budget 200k sets one{RESET}")
        else:
            ev = evaluate_chat_budget(store, cwd, chat)
            print(f"{C_ACCENT}  budget: {ev.spent_tokens // 1000}k of {cur.cap_tokens // 1000}k tok "
                  f"({ev.pct_used:.0f}%) · over it: {cur.on_exceed} · downgrade to {cur.downgrade_lane}{RESET}")
        print(f"{C_MUTED}  {_BUDGET_USAGE}{RESET}")
        return CommandResult()
    head, rest = parts[0], parts[1:]
    new = None
    if head in ("off", "clear", "none") and not rest:
        clear_chat_budget(store, cwd, chat)
        _invalidate_toolbar_cache()
        print(f"{C_MUTED}  budget off for this chat{RESET}")
        return CommandResult()
    if head == "mode" and len(rest) == 1 and rest[0] in ("ask", "downgrade", "block"):
        new = replace(cur, on_exceed=rest[0])
    elif head == "lane" and len(rest) == 1:
        new = replace(cur, downgrade_lane=rest[0])
    elif not rest and parse_token_amount(head):
        new = replace(cur, cap_tokens=parse_token_amount(head))
    if new is None:
        print(f"{C_ERROR}  usage: {_BUDGET_USAGE}{RESET}")
        return CommandResult()
    save_chat_budget(store, cwd, chat, new)
    _invalidate_toolbar_cache()
    cap = f"{new.cap_tokens // 1000}k tok" if new.cap_tokens else "no cap"
    print(f"{C_ACCENT}  budget ▸ {cap} · over it: {new.on_exceed} · downgrade to {new.downgrade_lane}{RESET}")
    return CommandResult()
