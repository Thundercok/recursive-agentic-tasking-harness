"""Single CLI entrypoint for `wakeup` (2-pane TUI + status, run, history, vitals, quota)."""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

from rat_core.adapters.base import Budget
from rat_core.config import load_config
from rat_core.engine import WakeupEngine, smooth_bar
from rat_core.runlog import read_entries
from rat_core.vitals import find_latest_sessions, inspect_antigravity_session, inspect_claude_session


def _use_color() -> bool:
    return sys.stdout.isatty() and not os.environ.get("NO_COLOR")


def _c(text: str, code: str) -> str:
    return f"\033[{code}m{text}\033[0m" if _use_color() else text


def _short_cwd() -> str:
    cwd, home = Path.cwd().resolve(), Path.home().resolve()
    if cwd == home:
        return "~"
    try:
        return "~/" + str(cwd.relative_to(home))
    except ValueError:
        return str(cwd)


def cmd_status(engine: WakeupEngine) -> int:
    runtimes = engine.probe_runtimes()
    dec = engine.choose_agent(runtimes=runtimes)
    width = 78
    left = f"wakeup · {_short_cwd()}"
    right = f"route ▸ {dec.agent}" + (" (triage: on)" if engine.cfg.auto_triage else "")
    gap = max(2, width - len(left) - len(right))
    print(_c(left, "1") + (" " * gap) + _c(right, "36"))
    print(_c("─" * width, "2"))

    for r in runtimes:
        if r.available and r.healthy:
            glyph, state = _c("●", "32"), ("local" if r.name == "ollama" else "ready")
        elif r.available:
            if r.d7_rem is not None and r.d7_rem <= 0.0:
                glyph, state = _c("✕", "31"), "credits"
            else:
                glyph, state = _c("◐", "33"), ("no key" if r.name == "gemini" else "quota low")
        else:
            glyph, state = _c("○", "2"), "off"

        detail = ""
        if r.d7_rem is not None and r.d7_rem <= 0.0:
            detail = _c(r.note, "31")
        elif r.d7_rem is not None:
            bc = "31" if r.d7_rem < 15 else ("33" if r.d7_rem < 40 else "32")
            t = "~" if r.quota_source == "estimated" else ""
            d7_col = f"{t}{r.d7_rem:.0f}%".rjust(4)
            detail = f"7d {d7_col} {_c(smooth_bar(r.d7_rem, 10), bc)}"
            if r.h5_rem is not None:
                h5_col = f"{t}{r.h5_rem:.0f}%".rjust(4)
                detail += _c(f"  5h {h5_col}", "2")
            detail += _c(f"  ({r.quota_source})", "2")
        elif r.available:
            detail = _c(r.note, "2")

        mark = _c("▸", "36") if r.name == dec.agent else " "
        name_col = _c(f"{r.name:<11}", "1") if r.name == dec.agent else f"{r.name:<11}"
        st_col = _c(f"{state:<10}", "33" if state in ("quota low", "no key") else "2")
        print(f"{mark} {glyph} {name_col} {st_col} {detail}".rstrip())
    return 0


def cmd_history(engine: WakeupEngine, limit: int) -> int:
    entries = read_entries(engine.cfg.runlog_file)
    if not entries:
        print(_c(f"no runs logged yet ({engine.cfg.runlog_file})", "2"))
        return 0
    for e in entries[-limit:]:
        ic = _c("✓", "32") if e.verdict == "verified" else (_c("◐", "33") if e.verdict == "low" else _c("✕", "31"))
        tok = f"{e.tokens} tok" if e.tokens is not None else "-"
        print(f"  {ic} {e.task_id:<24} {e.agent:<11} {e.seconds:>5.1f}s  {tok:<10} {_c(e.timestamp, '2')}")
    return 0


def cmd_vitals(engine: WakeupEngine) -> int:
    latest = find_latest_sessions()
    h5, d7 = engine.store.read_claude_limits()
    shown = False
    for src, path in latest.items():
        if path is not None:
            v = inspect_claude_session(path) if src == "claude" else inspect_antigravity_session(path)
            line = v.format_bar()
            if src == "claude" and (h5 is not None or d7 is not None):
                line += f" · 5h {h5:.0f}% · 7d {d7:.0f}%" if (h5 is not None and d7 is not None) else ""
            print(line)
            shown = True
    if not shown:
        print("No Claude Code or Antigravity session logs found.")
    return 0


def cmd_run(engine: WakeupEngine, args: argparse.Namespace) -> int:
    task = " ".join(args.task).strip()
    if not task:
        print("Missing task prompt.", file=sys.stderr)
        return 2
    workdir = Path(args.workdir).resolve()
    budget = Budget(max_steps=10, max_seconds=args.timeout, max_tokens=16000)

    if args.race:
        agents = [a.strip() for a in args.race.split(",") if a.strip()]
        if len(agents) < 2:
            print("--race requires at least 2 agents, e.g. --race agy-claude,ollama", file=sys.stderr)
            return 2
        print(_c(f"racing {agents} on isolated worktrees...", "2"))
        outcomes, winner = engine.execute_race(agents, task, workdir, budget=budget)
        print(_c("─" * 56, "2"))
        for o in outcomes:
            ic = _c("✓", "32") if o.verdict.status == "verified" else (_c("◐", "33") if o.verdict.status == "low" else _c("✕", "31"))
            print(f"  {ic} {o.result.agent_name:<11} {o.verdict.status:<9} exit={o.result.exit_code}  {o.result.wall_seconds}s")
        print(_c(f"\n▸ winner: {winner.result.agent_name} ({winner.task_id})", "36"))
        out = winner
    else:
        dec = engine.choose_agent(prompt=task, preferred=args.agent, local_only=args.local)
        print(_c(f"▸ {dec.agent} ({dec.reason})", "36"))
        out = engine.execute_once(
            agent=dec.agent,
            prompt=task,
            workdir=workdir,
            budget=budget,
            model=args.model,
            use_worktree=not args.no_worktree,
            keep_worktree=args.keep_worktree,
            triaged_local=dec.triaged_local,
        )
        print(_c(f"[{out.task_id}] {out.verdict.status} · exit={out.result.exit_code} · {out.result.wall_seconds}s · tok={out.result.tokens}", "2"))

    if out.verdict.unsupported_claims:
        for u in out.verdict.unsupported_claims:
            print(_c(f"  ! unverified: {u}", "33"))
    if out.response_text:
        print(out.response_text)
    elif out.result.stderr.strip():
        print(_c(out.result.stderr.strip(), "31"))
    if out.result.diff.strip():
        print(_c(f"\n── diff ({len(out.result.diff.splitlines())} lines · raw: {out.raw_path})", "2"))
    return 0 if out.verdict.status != "rejected" and out.result.exit_code == 0 else 1


def main(argv: list[str] | None = None) -> int:
    engine = WakeupEngine(load_config())
    p = argparse.ArgumentParser(prog="wakeup", description="Multi-agent terminal workspace")
    sub = p.add_subparsers(dest="cmd")

    p_shell = sub.add_parser("shell", help="Open native Terminal session (default)")
    p_shell.add_argument("-p", "--project", default=None, help="Jump straight into a git project")

    p_tui = sub.add_parser("tui", help="Optional full-screen Textual TUI")
    p_tui.add_argument("-p", "--project", default=None, help="Jump straight into a git project")

    sub.add_parser("status", help="Show runtimes, weekly quota bars, and default route")
    sub.add_parser("vitals", help="Show Claude Code + Antigravity session context vitals")

    p_hist = sub.add_parser("history", help="Show recent verified runs")
    p_hist.add_argument("--limit", type=int, default=10)

    p_quota = sub.add_parser("quota", help="Calibrate Antigravity lane quota or AI credits")
    p_quota.add_argument("lane", choices=("agy-claude", "agy-gemini", "credits"))
    p_quota.add_argument("seven_day", type=int)
    p_quota.add_argument("five_hour", type=int, nargs="?", default=None)

    p_evo = sub.add_parser("evolve", help="Analyze runlog + corrections and propose 1 regression-gated improvement")
    p_evo.add_argument("--propose", action="store_true", help="Draft 1 concrete patch proposal via local Ollama (0 quota)")

    p_run = sub.add_parser("run", help="Run a one-shot routed or raced task")
    p_run.add_argument("--agent", default=None)
    p_run.add_argument("--race", default=None)
    p_run.add_argument("--local", action="store_true")
    p_run.add_argument("--model", default=None)
    p_run.add_argument("--timeout", type=float, default=300.0)
    p_run.add_argument("--workdir", default=".")
    p_run.add_argument("--no-worktree", action="store_true")
    p_run.add_argument("--keep-worktree", action="store_true")
    p_run.add_argument("task", nargs=argparse.REMAINDER)

    args = p.parse_args(argv)

    if args.cmd in (None, "shell", "tui"):
        proj: Path | None = None
        proj_q = getattr(args, "project", None)
        if proj_q:
            proj = engine.store.resolve_project(proj_q, engine.store.load_state())
            if proj is None:
                print(f"project not found: {proj_q}", file=sys.stderr)
                return 2
        if args.cmd == "tui":
            from rat_core.tui import WakeupTUI

            WakeupTUI(engine=engine, initial_project=proj).run()
            return 0
        from rat_core.shell import run_shell

        return run_shell(engine, initial_project=proj)

    if args.cmd == "status":
        return cmd_status(engine)
    if args.cmd == "vitals":
        return cmd_vitals(engine)
    if args.cmd == "history":
        return cmd_history(engine, args.limit)
    if args.cmd == "quota":
        if args.lane == "credits":
            engine.store.write_credits(args.seven_day)
            print(f"saved AI credits: {args.seven_day}")
        else:
            engine.store.write_agy_limit(args.lane, args.seven_day, args.five_hour)
            print(f"saved {args.lane}: 7d {args.seven_day}%" + (f" · 5h {args.five_hour}%" if args.five_hour is not None else ""))
        return 0
    if args.cmd == "evolve":
        from rat_core.evolve import analyze_runs, draft_proposal_with_ollama

        rep = analyze_runs(engine.cfg)
        print(_c(f"wakeup evolve · {rep.total_runs} logged runs", "1"))
        print(_c("─" * 64, "2"))
        for ag, st in rep.by_agent.items():
            print(f"  {ag:<12} runs={st['runs']:<3} verified={st['verified_pct']:>5.1f}%  avg={st['avg_seconds']}s  tok={st['avg_tokens']}")
        print(_c("\nFindings & Recommendations:", "36"))
        for r in rep.recommendations:
            print(f"  · {r}")
        if args.propose:
            print(_c("\nDrafting 1 minimal proposal via local Ollama (0 quota)...", "2"))
            out = draft_proposal_with_ollama(rep, engine.cfg)
            if out:
                print(_c(f"  ✓ saved proposal: {out}", "32"))
                print(out.read_text(encoding="utf-8"))
            else:
                print(_c("  could not draft proposal (check ollama)", "33"))
        return 0
    if args.cmd == "run":
        return cmd_run(engine, args)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
