"""The `rat` command: the interactive shell (default) plus status, run, history, vitals, quota and friends."""
from __future__ import annotations

import argparse
import os
import re
import shlex
import stat
import sys
import time
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING

from rat.config import check_state_dir, load_config
from rat.lanes import LANES
from rat.runlog import read_entries
from rat.vitals import find_latest_sessions, inspect_antigravity_session, inspect_claude_session
from rat.style import BOLD, C_ACCENT, C_ERROR, C_MUTED, C_OK, C_WARN, paint

if TYPE_CHECKING:
    from rat.engine import WakeupEngine


def __getattr__(name: str):
    # rat.engine pulls in every adapter (~0.2 s); import it only once a command needs an engine, not for --help.
    if name == "WakeupEngine":
        from rat.engine import WakeupEngine

        return WakeupEngine
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


_LANE_NAMES: tuple[str, ...] = tuple(ln.name for ln in LANES)


def _use_color() -> bool:
    return sys.stdout.isatty() and not os.environ.get("NO_COLOR")


def _c(text: str, style: str) -> str:
    return paint(text, style) if _use_color() else text


def _short_cwd() -> str:
    cwd, home = Path.cwd().resolve(), Path.home().resolve()
    if cwd == home:
        return "~"
    try:
        return "~/" + str(cwd.relative_to(home))
    except ValueError:
        return str(cwd)


_PRODUCT = {"agy": "Antigravity", "claude": "Claude Code", "ollama": "Ollama", "gemini": "Gemini CLI", "codex": "Codex CLI"}


def _install_hint(engine: WakeupEngine, runtimes=None) -> str:
    """What to install when no lane rat routes to is on PATH, and which found CLIs it does not route to by itself."""
    binary = {ln.name: ln.binary for ln in LANES}
    routed = [n for n in engine.cfg.default_order if n in binary]
    bins: list[str] = []
    for n in routed:
        if binary[n] not in bins:
            bins.append(binary[n])
    shown = ", ".join(f"{b} ({_PRODUCT.get(b, b)})" for b in (bins or ["agy", "claude", "ollama"]))
    msg = f"no agent CLI that rat routes to is on PATH. Install one of: {shown}, then run `rat status`."
    found = [r.name for r in (runtimes or ()) if r.available and r.name not in routed]
    if found:
        msg += f" Found but not routed automatically: {', '.join(found)} (pin one with `rat run --agent <name>`)."
    return msg


def _missing_lanes(lanes: list[str]) -> list[str]:
    """`lane (binary)` for each lane whose agent CLI is not on PATH."""
    import shutil

    binary = {ln.name: ln.binary for ln in LANES}
    return [f"{ln} (`{binary[ln]}`)" for ln in lanes if ln in binary and not shutil.which(binary[ln])]


def _lane_of(outcome) -> str:
    """The lane name a run used (task ids are rat-<lane>-<hex>), not the adapter's internal name."""
    m = re.fullmatch(r"rat-(.+)-[0-9a-f]{6}", str(getattr(outcome, "task_id", "")))
    return m.group(1) if m else outcome.result.agent_name


def _diff_files(diff: str) -> list[str]:
    """Paths a unified git diff touches, in order."""
    files: list[str] = []
    for m in re.finditer(r"^diff --git a/(.+?) b/(.+)$", diff, re.MULTILINE):
        if m.group(2) not in files:
            files.append(m.group(2))
    return files


def _git_repo(path: Path) -> bool:
    from rat.worktree import repo_toplevel

    try:
        return repo_toplevel(path) is not None
    except OSError:
        return False


def cmd_status(engine: WakeupEngine) -> int:
    runtimes = engine.probe_runtimes()
    try:
        dec = engine.choose_agent(runtimes=runtimes)
    except RuntimeError:
        dec = None
    width = 78
    left = f"RAT · {_short_cwd()}"
    route = dec.agent if dec else "none"
    right = f"route ▸ {route}" + (" (triage: on)" if engine.cfg.auto_triage else "")
    gap = max(2, width - len(left) - len(right))
    print(_c(left, BOLD) + (" " * gap) + _c(right, C_ACCENT))
    print(_c("─" * width, C_MUTED))

    for r in runtimes:
        if r.available and r.healthy:
            glyph, state = _c("●", C_OK), ("local" if r.name == "ollama" else "ready")
        elif r.available:
            if r.d7_rem is not None and r.d7_rem <= 0.0:
                glyph, state = _c("✕", C_ERROR), "blocked"
            else:
                glyph, state = _c("◐", C_WARN), ("no key" if r.name == "gemini" else "low")
        elif r.binary:
            glyph, state = _c("○", C_MUTED), "unsupported"
        else:
            glyph, state = _c("○", C_MUTED), "off"

        detail = ""
        if r.d7_rem is not None and r.d7_rem <= 0.0:
            detail = _c(r.note, C_ERROR)
        elif r.d7_rem is not None:
            bc = C_ERROR if r.d7_rem < 15 else (C_WARN if r.d7_rem < 40 else C_OK)
            t = "~" if r.quota_source == "estimated" else ""
            d7_col = f"{t}{r.d7_rem:.0f}%".rjust(4)
            from rat.style import smooth_bar  # not rat.ui.text: the rat.ui package pulls in rich and prompt_toolkit

            detail = f"7d left {d7_col} {_c(smooth_bar(r.d7_rem, 10), bc)}"
            if r.h5_rem is not None:
                h5_col = f"{t}{r.h5_rem:.0f}%".rjust(4)
                detail += _c(f"  5h left {h5_col}", C_MUTED)
            detail += _c(f"  ({r.quota_source}{', below floor' if not r.healthy else ''})", C_MUTED)
        elif (r.available or r.binary) and r.note != state:
            detail = _c(r.note, C_MUTED)

        picked = dec is not None and r.name == dec.agent
        mark = _c("▸", C_ACCENT) if picked else " "
        name_col = _c(f"{r.name:<11}", BOLD) if picked else f"{r.name:<11}"
        st_col = _c(f"{state:<10}", C_WARN if state in ("low", "no key") else C_MUTED)
        print(f"{mark} {glyph} {name_col} {st_col} {detail}".rstrip())
    if dec is None:
        print()
        print(_c(_install_hint(engine, runtimes), C_WARN))
    return 0


def cmd_history(engine: WakeupEngine, limit: int) -> int:
    entries = read_entries(engine.cfg.runlog_file)
    if not entries:
        print(_c(f"no runs logged yet ({engine.cfg.runlog_file})", C_MUTED))
        return 0
    for e in entries[-limit:]:
        ic = _c("✓", C_OK) if e.verdict == "verified" else (_c("◐", C_WARN) if e.verdict == "low" else _c("✕", C_ERROR))
        tok = f"{e.tokens} tok" if e.tokens is not None else "-"
        lane = _lane_of(SimpleNamespace(task_id=e.task_id, result=SimpleNamespace(agent_name=e.agent)))
        print(f"  {ic} {e.task_id:<24} {lane:<11} {e.seconds:>5.1f}s  {tok:<10} {_c(_local_time(e.timestamp), C_MUTED)}")
    return 0


def _local_time(stamp: str) -> str:
    """An ISO timestamp from the run log as local `YYYY-MM-DD HH:MM`; anything else as it is."""
    from datetime import datetime

    try:
        return datetime.fromisoformat(stamp).astimezone().strftime("%Y-%m-%d %H:%M")
    except (TypeError, ValueError):
        return stamp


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


def _stdin_text(task_given: bool) -> str:
    """What was piped or redirected into `rat run`. With a task on the command line, stdin is read only when it is a
    pipe or a file: an IDE, CI runner or parent process often leaves rat a socket nobody writes to or closes."""
    stream = sys.stdin
    if stream is None:
        return ""
    try:
        if stream.isatty():
            return ""
        mode = os.fstat(stream.fileno()).st_mode
    except (OSError, ValueError):
        return ""
    if task_given and not (stat.S_ISFIFO(mode) or stat.S_ISREG(mode)):
        return ""
    return stream.read().strip()


def cmd_eval(engine: WakeupEngine, args: argparse.Namespace) -> int:
    from rat import evals
    from rat.turn_budget import claude_default_model

    baseline = evals.read_results(Path(args.baseline).expanduser()) if args.baseline else []
    if args.report:
        results = evals.read_results(Path(args.report).expanduser())
        variants = list(dict.fromkeys(r.variant for r in results))
        source = str(Path(args.report).expanduser())
        if baseline:
            results, variants = evals.with_baseline(results, baseline)
            source += f" + {Path(args.baseline).expanduser()}"
        print(evals.format_report(results, variants, source=source))
        return 0
    variants = [v.strip() for v in args.variant.split(",") if v.strip()]
    unknown = [v for v in variants if v not in evals.VARIANTS]
    if unknown or not variants:
        print(f"rat eval: unknown variant {', '.join(unknown) or '(none)'}; variants: {', '.join(evals.VARIANTS)}",
              file=sys.stderr)
        return 2
    tasks = evals.load_tasks(select=args.tasks)
    if not tasks:
        print(f"rat eval: no task matches {args.tasks!r}", file=sys.stderr)
        return 2
    if args.validate:
        import tempfile

        bad = 0
        with tempfile.TemporaryDirectory(prefix="rat-eval-validate-") as tmp:
            for t in tasks:
                v = evals.validate_task(t, Path(tmp))
                bad += not v.ok
                proj = "-" if v.project_exit is None else v.project_exit
                print(f"{t.id:28} start exit {v.start_exit:<3} fix exit {v.fix_exit:<3} project check at start "
                      f"{proj!s:<3} {'ok' if v.ok else 'BAD'}", flush=True)
                if not v.ok:
                    print(f"  start: {v.start_tail[-400:]}\n  fix: {v.fix_tail[-400:]}\n  project: {v.project_tail[-600:]}")
        print(f"{len(tasks) - bad}/{len(tasks)} task(s) fail before the fix, pass after it, and pass the project "
              f"check at the start")
        return 1 if bad else 0
    model = args.model or (claude_default_model() if args.agent == "claude" else None) or ""
    if args.dry_run:
        prices = [evals.price_per_call(engine.cfg.runlog_file, args.agent, model, s) for s in (0.0, 60.0)]
        print(evals.format_dry_run(tasks, variants, args.trials, prices, args.agent, model or "(lane default)",
                                   args.max_usd))
        return 0
    out = evals.new_run_dir(engine.cfg.state_dir)
    print(f"rat eval · {len(tasks)} task(s) × {variants} × {args.trials} trial(s) · rows in {out}", flush=True)
    results, not_run = evals.run_eval(tasks, variants, args.trials, out, agent=args.agent, model=args.model,
                                      max_usd=args.max_usd, keep=args.keep,
                                      log=lambda m: print(m, flush=True))  # progress shows in a redirected log
    print()
    source = str(out / "results.jsonl")
    if baseline:
        results, variants = evals.with_baseline(results, baseline)
        source += f" + {Path(args.baseline).expanduser()}"
    print(evals.format_report(results, variants, source=source))
    if not_run:
        print(f"not run: {not_run} trial(s) (--max-usd)")
    return 0


def cmd_tree(engine: WakeupEngine, args: argparse.Namespace) -> int:
    """`rat tree "<goal>"`: the shell's /tree code path. With --json the tree goes to stdout and progress to stderr."""
    import json

    from rat import tree as T

    words = list(args.words)
    words += ["--split"] * args.split + ["--json"] * args.json
    words += ["--max-usd", str(args.max_usd)] if args.max_usd is not None else []
    words += ["--max-tokens", str(args.max_tokens)] if args.max_tokens is not None else []
    words += ["--parallel", str(args.parallel)] if args.parallel is not None else []
    try:
        opts = T.parse_tree_args(words)
    except ValueError as exc:
        print(f"rat tree: {exc}", file=sys.stderr)
        return 2
    if opts["list"]:
        trees = T.list_trees(engine.cfg.state_dir)
        if opts["json"]:
            print(json.dumps([t.to_dict() for t in trees], ensure_ascii=False))
        for t in [] if opts["json"] else trees:
            print(f"{t.id}  {t.status:10} ${t.budget.spent_usd:.4f}  {t.goal.splitlines()[0][:70]}")
        return 0
    progress = sys.stderr if opts["json"] else sys.stdout

    def show(ev: dict) -> None:
        text = T.format_event(ev)
        if text is not None:
            print(text, file=progress, flush=True)

    workdir = Path(args.workdir).expanduser().resolve()
    try:
        tree = T.run_tree_interruptible(
            engine, workdir, opts.get("goal"), resume_id=opts["resume"], force_split=opts["split"],
            max_usd=opts["max_usd"], max_tokens=opts["max_tokens"], parallel=opts["parallel"], on_event=show,
            on_cancel=lambda: print("cancelling… (rat tree resume <id> continues it)", file=progress, flush=True))
    except (FileNotFoundError, T.StillRunning) as exc:
        print(f"rat tree: {exc}", file=sys.stderr)
        return 2
    if opts["json"]:
        print(json.dumps(tree.to_dict(), ensure_ascii=False))
    else:
        print()
        print("\n".join(T.format_tree(tree) + T.pointer_rows(tree)))
    return 0 if tree.status == "done" else 3 if tree.status == "unverified" else 1


def cmd_run(engine: WakeupEngine, args: argparse.Namespace) -> int:
    task = " ".join(args.task).strip()
    piped = _stdin_text(bool(task))
    if piped:
        task = f"{task}\n\nStdin:\n{piped}" if task else piped
    if not task:
        print('rat run: give the task, e.g. rat run "fix the failing test", or pipe it on stdin.', file=sys.stderr)
        return 2
    workdir = Path(args.workdir).expanduser().resolve()
    if not workdir.is_dir():
        print(f"rat: --workdir {workdir} is not a folder.", file=sys.stderr)
        return 2
    from rat.adapters.base import Budget

    budget = Budget(max_steps=10, max_seconds=args.timeout)

    if args.race:
        from rat.lanes import canonical

        ignored = [flag for flag, on in (("--agent", args.agent), ("--local", args.local), ("--model", args.model),
                                         ("--no-worktree", args.no_worktree), ("--keep-worktree", args.keep_worktree))
                   if on]
        if ignored:
            print(f"rat: {', '.join(ignored)} can't be used with --race (each lane runs its own default model in its "
                  "own worktree, and the losers' worktrees are removed).", file=sys.stderr)
            return 2

        agents = [canonical(a) for a in args.race.split(",") if a.strip()]
        if len(agents) < 2:
            print("--race requires at least 2 agents, e.g. --race agy-claude,ollama", file=sys.stderr)
            return 2
        unknown = [a for a in agents if a not in _LANE_NAMES]
        if unknown:
            print(f"rat: unknown agent {', '.join(unknown)} in --race (known: {', '.join(_LANE_NAMES)}).", file=sys.stderr)
            return 2
        agents = list(dict.fromkeys(agents))
        if len(agents) < 2:
            print(f"rat: --race needs 2 different lanes (got {agents[0]} twice), e.g. --race claude,ollama", file=sys.stderr)
            return 2
        missing = _missing_lanes(agents)
        if missing:
            print(f"rat: --race: {', '.join(missing)} not on PATH, so it can't race. "
                  "`rat status` lists the lanes this machine has.", file=sys.stderr)
            return 2
        where = "isolated worktrees" if _git_repo(workdir) else "the folder itself (not a git repo, no worktrees)"
        print(_c(f"racing {', '.join(agents)} on {where}...", C_MUTED))
        try:
            outcomes, winner = engine.execute_race(agents, task, workdir, budget=budget)
        except RuntimeError as e:  # every lane crashed
            print(f"rat: {e}", file=sys.stderr)
            return 1
        print(_c("─" * 56, C_MUTED))
        for o in outcomes:
            ic = _c("✓", C_OK) if o.verdict.status == "verified" else (_c("◐", C_WARN) if o.verdict.status == "low" else _c("✕", C_ERROR))
            print(f"  {ic} {_lane_of(o):<11} {o.verdict.status:<9} exit={o.result.exit_code}  {o.result.wall_seconds}s")
        print(_c(f"\n▸ winner: {_lane_of(winner)} ({winner.task_id})", C_ACCENT))
        out = winner
    else:
        try:
            dec = engine.choose_agent(prompt=task, preferred=args.agent, local_only=args.local)
        except ValueError as e:  # an unknown --agent
            print(f"rat: {e}", file=sys.stderr)
            return 2
        except RuntimeError as e:  # the pinned CLI is missing, or nothing to route to
            if args.agent or args.local:
                print(f"rat: {e} (`rat status` lists what rat found)", file=sys.stderr)
            else:
                print(f"rat: {_install_hint(engine, engine.probe_runtimes())}", file=sys.stderr)
            return 2
        print(_c(f"▸ {dec.agent} · {dec.reason}", C_ACCENT))
        out = engine.execute_once(
            agent=dec.agent,
            prompt=task,
            workdir=workdir,
            budget=budget,
            model=args.model,
            use_worktree=not args.no_worktree,
            keep_worktree=args.keep_worktree,
            triaged_local=dec.triaged_local,
            call_meta={"route_reason": dec.reason, "task_tier": getattr(dec, "task_tier", "") or ""},
        )
        tok = out.result.tokens if out.result.tokens is not None else "?"
        print(_c(f"[{out.task_id}] {out.verdict.status} · exit={out.result.exit_code} · {out.result.wall_seconds}s · tok={tok}", C_MUTED))
        if out.result.exit_code != 0 and (out.result.wall_seconds or 0) >= args.timeout * 0.95:
            print(_c(f"  stopped at the --timeout of {args.timeout:g}s; give it longer with --timeout <seconds>", C_WARN))

    if out.verdict.unsupported_claims:
        for u in out.verdict.unsupported_claims:
            print(_c(f"  ! unverified: {u}", C_WARN))
    if out.response_text:
        print(out.response_text)
    elif out.result.stderr.strip():
        print(_c(out.result.stderr.strip(), C_ERROR))
    diff = out.result.diff.strip()
    if diff:
        files = _diff_files(diff)
        shown = ", ".join(files[:8]) + (f" and {len(files) - 8} more" if len(files) > 8 else "")
        print(_c(f"\n── diff ({len(diff.splitlines())} lines · {shown or 'no file names'} · raw: {out.raw_path})", C_MUTED))
    wt_path, wt_branch = getattr(out, "worktree_path", None), getattr(out, "worktree_branch", None)
    if not diff and not wt_path and not _git_repo(workdir):
        print(_c(f"(not a git repo: the agent worked in {workdir} directly, and rat can't list what it changed)", C_MUTED))
    if wt_path:
        # The run's edits sit uncommitted in a worktree (detached, or on its own branch); the user's checkout is untouched.
        from rat.worktree import repo_toplevel

        q = shlex.quote
        try:
            root = repo_toplevel(workdir) or Path(wt_path).parent.parent
        except OSError:
            root = Path(wt_path).parent.parent
        wt, top = q(str(wt_path)), q(str(root))
        on = f" (branch {wt_branch})" if wt_branch else ""
        if diff:
            print(_c(f"changes kept in {wt_path}{on}; your files are unchanged. Apply them with:\n"
                     f"  {_apply_worktree_command(wt, top)}", C_ACCENT))
        else:
            print(_c(f"worktree kept at {wt_path}{on}; the agent made no changes.", C_ACCENT))
        drop_branch = f" && git -C {top} branch -D {q(str(wt_branch))}" if wt_branch else ""
        print(_c(f"remove it when you are done:\n  git -C {top} worktree remove --force {wt}{drop_branch}", C_MUTED))
    return 0 if out.verdict.status != "rejected" and out.result.exit_code == 0 else 1


def _apply_worktree_command(wt: str, top: str) -> str:
    """Shell line that copies a kept worktree's edits into the user's checkout (both paths already shell-quoted).

    --binary carries new or changed binary files (without it git apply refuses the whole patch), and RAT's
    _DIFF_ARGS keep the user's diff.noprefix / color.diff / diff.external settings from breaking the patch.
    """
    from rat.worktree import _DIFF_ARGS

    diff_args = " ".join(shlex.quote(a) for a in _DIFF_ARGS)
    return f"git -C {wt} add -A && git -C {wt} {diff_args} --binary --cached HEAD | git -C {top} apply"


def _print_quota_readings(engine: WakeupEngine) -> None:
    """`rat quota` with no lane: the readings rat routes by, and how to record a new one."""
    def _age(at: object) -> str:
        if not isinstance(at, (int, float)) or at <= 0:
            return ""
        mins = max(0, int(time.time() - at) // 60)
        return f" · read {mins // 60}h {mins % 60}m ago" if mins >= 60 else f" · read {mins}m ago"

    def _pct(v: object) -> str:
        return f"{v:g}%" if isinstance(v, (int, float)) else "?"

    st = engine.store
    lines: list[str] = []
    h5, d7 = st.read_claude_limits()
    if h5 is not None or d7 is not None:
        age = st.claude_limits_age()
        lines.append(f"  claude      7d {_pct(d7)} · 5h {_pct(h5)} left"
                     + (_age(time.time() - age) if age is not None else ""))
    agy = st.read_agy_limits()
    for lane in ("agy-claude", "agy-gemini"):
        e = agy.get(lane)
        if isinstance(e, dict):
            five = f" · 5h {_pct(e.get('five_hour_rem'))}" if "five_hour_rem" in e else ""
            lines.append(f"  {lane:<11} 7d {_pct(e.get('seven_day_rem'))}{five} left (as recorded){_age(e.get('updated_at'))}")
    credits = st.read_credits()
    if credits is not None:
        lines.append(f"  credits     about {credits} AI credits left")
    if lines:
        print("quota readings (what rat routes by):")
        print("\n".join(lines))
    else:
        print("no quota readings yet.")
    print(_c("record one from the agent's own usage screen: rat quota <lane> <weekly % left> [5-hour % left], "
             "e.g. rat quota claude 80 45", C_MUTED))


def _positive_int(raw: str) -> int:
    try:
        n = int(raw)
    except ValueError:
        raise argparse.ArgumentTypeError(f"{raw!r} is not a whole number") from None
    if n < 1:
        raise argparse.ArgumentTypeError(f"{n} must be at least 1")
    return n


def _positive_seconds(raw: str) -> float:
    try:
        n = float(raw)
    except ValueError:
        raise argparse.ArgumentTypeError(f"{raw!r} is not a number of seconds") from None
    if not n > 0:
        raise argparse.ArgumentTypeError(f"{raw} must be more than 0 seconds")
    return n


def _whole_number(raw: str) -> int:
    """A whole number; a trailing % (as the agent's usage screen shows it) is allowed."""
    try:
        return int(raw.strip().removesuffix("%"))
    except ValueError:
        raise argparse.ArgumentTypeError(f"{raw!r} is not a whole number") from None


def _percent(raw: str) -> int:
    try:
        n = int(raw.strip().removesuffix("%"))
    except ValueError:
        raise argparse.ArgumentTypeError(f"{raw!r} is not a whole percent") from None
    if not 0 <= n <= 100:
        raise argparse.ArgumentTypeError(f"{n} is not a percent between 0 and 100")
    return n


def _version() -> str:
    """The checkout's pyproject.toml first: rat runs from a checkout that is never installed as a package
    (tools/install_rat.sh, `[tool.uv] package = false`), where importlib.metadata (~20 ms) always misses. An installed
    copy without rat's own pyproject next to it falls back to the package metadata."""
    import tomllib

    try:
        data = tomllib.loads((Path(__file__).resolve().parent.parent / "pyproject.toml").read_text(encoding="utf-8"))
        if data["project"]["name"] == "rat":
            return str(data["project"]["version"])
    except (OSError, ValueError, KeyError, TypeError):
        pass
    from importlib.metadata import PackageNotFoundError, version

    try:
        return version("rat")
    except PackageNotFoundError:
        return "unknown"


_EPILOG = """\
free text runs a task: `rat "fix the failing test"` is `rat run fix the failing test` (with the installed launcher).
background jobs: rat job run -- <command> | rat job list | rat job cancel <id>
settings are environment variables, see docs/CONFIG.md; state lives in ~/.local/state/rat (RAT_STATE_DIR)."""


_COMMANDS: tuple[str, ...] = ("shell", "status", "vitals", "efficiency", "router", "history", "quota", "evolve", "agents", "run",
                              "job", "ptr", "eval", "tree", "slim-chats", "clean")


def cmd_slim_chats(engine: WakeupEngine, *, dry_run: bool) -> int:
    """List (or slim) the chat files that hold a diff over MAX_DIFF_BYTES; a real run backs each file up first."""
    import shutil

    from rat.worktree import MAX_DIFF_BYTES
    from datetime import datetime

    store = engine.store
    backup = engine.cfg.state_dir / "backups" / f"slim-chats-{datetime.now():%Y%m%d-%H%M%S}"
    total = 0
    for fp in sorted(engine.cfg.sessions_dir.glob("*/*.jsonl")):
        size = fp.stat().st_size
        if size <= MAX_DIFF_BYTES:  # a file this small cannot hold a diff over the cap
            continue
        would = store.slim_chat_file(fp, dry_run=True)
        if not would:
            continue
        if not dry_run:
            dest = backup / fp.parent.name / fp.name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(fp, dest)
            would = store.slim_chat_file(fp)
        total += would
        print(f"{fp.parent.name}/{fp.name}  {size / 1e6:.1f} MB → {(size - would) / 1e6:.1f} MB")
    verb = "would save" if dry_run else "saved"
    print(f"{verb} {total / 1e6:.1f} MB" + ("" if dry_run or not total else f"; originals in {backup}"))
    return 0


def _command_index(argv: list[str]) -> int:
    """Index of the first word after the leading -p/--project option (len(argv) when there is none)."""
    i = 0
    while i < len(argv):
        a = argv[i]
        if a in ("-p", "--project"):
            i += 2
        elif a.startswith("--project=") or (a.startswith("-p") and not a.startswith("--") and len(a) > 2):
            i += 1
        else:
            break
    return min(i, len(argv))


def _normalize_argv(argv: list[str]) -> list[str]:
    """What the installed launcher does, for `python -m rat` / `uv run rat` too: free text is `run <text>`,
    `help [command]` and `version` are the options."""
    i = _command_index(argv)
    if i >= len(argv):
        return argv
    head, word, rest = argv[:i], argv[i], argv[i + 1:]
    if word == "help" and not rest:
        return [*head, "--help"]
    if word == "help" and rest[0] in _COMMANDS and len(rest) == 1:
        return [*head, rest[0], "--help"]
    if word == "version" and not rest:
        return [*head, "--version"]
    if word.startswith("-") or word in _COMMANDS:
        return argv
    return [*head, "run", *argv[i:]]


def _in_project_roots(roots, query: str) -> tuple[Path | None, list[Path]]:
    """(the folder named `query` in one of `roots`, other candidates): an exact name first (any case), else the one
    folder whose name contains it. Several partial matches give no pick, only the candidates."""
    low = query.strip().lower()
    folders: list[Path] = []
    for root in roots:
        try:
            folders += sorted(c for c in Path(root).expanduser().iterdir() if c.is_dir() and not c.name.startswith("."))
        except OSError:
            continue
    exact = [f for f in folders if f.name.lower() == low]
    if exact:
        return exact[0].resolve(), []
    partial = [f for f in folders if low in f.name.lower()]
    if len(partial) == 1:
        return partial[0].resolve(), []
    return None, partial


def _project_or_none(engine: WakeupEngine, query: str) -> Path | None:
    """The folder `-p query` means, or None after saying where rat looked."""
    proj = engine.store.resolve_project(query, engine.store.load_state())
    if proj is None:
        cand = Path(query).expanduser()
        if cand.is_dir():
            proj = cand.resolve()
    several: list[Path] = []
    if proj is None:
        proj, several = _in_project_roots(engine.cfg.project_roots, query)
    if proj is None:
        roots = ", ".join(str(r) + ("" if Path(r).expanduser().is_dir() else " (missing)") for r in engine.cfg.project_roots)
        if several:
            print(f"rat: {query} matches more than one project: {', '.join(f.name for f in several[:8])}. "
                  "Give the full name or a folder path.", file=sys.stderr)
        else:
            print(f"rat: project not found: {query}. Give a folder path, or the name of a project under {roots} "
                  "(RAT_PROJECTS_DIR sets these folders).", file=sys.stderr)
    return proj


def main(argv: list[str] | None = None) -> int:
    """`rat ...`: Ctrl-C is one line and exit 130, and output into a closed pipe (`rat status | head -3`) stops quietly."""
    try:
        code = _main(argv)
        sys.stdout.flush()
        return code
    except KeyboardInterrupt:
        print("\nrat: interrupted", file=sys.stderr)
        return 130
    except BrokenPipeError:
        # Point stdout at /dev/null so the interpreter's own flush at exit does not raise again.
        try:
            devnull = os.open(os.devnull, os.O_WRONLY)
            os.dup2(devnull, sys.stdout.fileno())
            os.close(devnull)
        except (OSError, ValueError):
            pass
        return 141


class _StatusEngine:
    """What `rat status` and `rat router` ask of the engine: the config, the probe of each lane, the route and the
    learned router, by the same functions WakeupEngine.probe_runtimes, choose_agent and router use, without importing
    rat.engine and its adapters."""

    def __init__(self, cfg) -> None:
        from rat.store import WorkspaceStore

        self.cfg, self.store, self._router = cfg, WorkspaceStore(cfg), None

    @property
    def router(self):
        if self._router is None:
            from rat.learned_router import LearnedRouter

            self._router = LearnedRouter(self.cfg.router_file)
        return self._router

    def probe_runtimes(self):
        from rat import probe

        return probe.probe_runtimes(self.cfg, self.store)

    def choose_agent(self, runtimes):
        from rat import routing

        return routing.choose_agent(self.cfg, self.router, runtimes, "", None, False, True, None)


def _engine_for(cmd: str | None, cfg) -> WakeupEngine:
    """The engine a command needs. history, quota, vitals, efficiency and clean read only the config and the store, so
    they get just those, status a probe and the route, and router only the learned router: rat.engine imports every
    adapter (~0.15 s) before anything is printed."""
    if cmd in ("history", "quota", "vitals", "efficiency", "clean"):
        from rat.store import WorkspaceStore

        return SimpleNamespace(cfg=cfg, store=WorkspaceStore(cfg))  # type: ignore[return-value]
    if cmd in ("status", "router"):
        return _StatusEngine(cfg)  # type: ignore[return-value]
    from rat.engine import WakeupEngine

    return WakeupEngine(cfg)


class _VersionAction(argparse.Action):
    """`--version`, looked up only when asked: importlib.metadata costs ~20 ms on every other command."""

    def __init__(self, option_strings, dest=argparse.SUPPRESS, default=argparse.SUPPRESS, help="show program's version number and exit"):
        super().__init__(option_strings=option_strings, dest=dest, default=default, nargs=0, help=help)

    def __call__(self, parser, namespace, values, option_string=None):
        parser._print_message(f"rat {_version()}\n", sys.stdout)
        parser.exit()


def _run_agents_or_job(raw_argv: list[str]) -> int:
    if raw_argv[0] == "ptr":  # pointers: their own parser (rat.ptr.cli)
        from rat.ptr.cli import main as ptr_main

        return ptr_main(raw_argv[1:])
    if raw_argv[0] == "agents":
        from rat.agents import main as agents_main

        if raw_argv[1:2] == ["stop"] and len(raw_argv) >= 3:
            from rat.agents import _project_from_env_or_cwd
            from rat.desk_children import stop

            store, project, _chat = _project_from_env_or_cwd()
            n = stop(store, project, raw_argv[2])
            print(f"stopped {n}")
            return 0
        return agents_main(raw_argv[1:])
    from rat import jobs

    if not os.environ.get("RAT_JOBS_DIR") and raw_argv[1:2] in (["run"], ["list"], ["cancel"]):
        problem = check_state_dir(load_config().state_dir)
        if problem:
            print(f"rat: {problem}", file=sys.stderr)
            return 2
    return jobs.main(raw_argv[1:])


def _main(argv: list[str] | None = None) -> int:
    raw_argv = _normalize_argv(list(sys.argv[1:] if argv is None else argv))
    argv = raw_argv
    if raw_argv[:1] in (["agents"], ["job"], ["ptr"]):
        return _run_agents_or_job(raw_argv)

    p = argparse.ArgumentParser(
        prog="rat",
        description="RAT: route a prompt to an agent CLI (Claude Code, Antigravity, Ollama), verify the result, track quota.",
        epilog=_EPILOG,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    p.add_argument("--version", action=_VersionAction)
    p.add_argument("-p", "--project", dest="top_project", default=None, metavar="PROJECT",
                   help="open the shell in this project, or run a task there (a folder, or a project name rat knows)")
    sub = p.add_subparsers(dest="cmd")  # the usage line lists the parsers added below, so it cannot fall behind

    p_shell = sub.add_parser("shell", help="Open the interactive shell (the default with no command)")
    p_shell.add_argument("-p", "--project", default=None, help="Jump straight into a git project")

    sub.add_parser("status", help="Show runtimes, weekly quota bars, and default route")
    sub.add_parser("vitals", help="Show Claude Code + Antigravity session context vitals")

    p_eff = sub.add_parser("efficiency", help="Calls, tokens (actual vs estimated), retries and why each lane was picked")
    p_eff.add_argument("--recent", type=_positive_int, default=10, help="How many recent calls to list")
    p_router = sub.add_parser(
        "router", help="Learned routing: per-tier lane stats, mode, warm start from the run log",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        description="Show what the learned router knows, or change it. The mode is saved in the state folder and "
                    "stays until you change it (RAT_ROUTER in the environment wins).\n\n"
                    "  stats    show the mode and per-tier lane stats (the default)\n"
                    "  order    route by RAT_ORDER only; learn nothing\n"
                    "  shadow   route by RAT_ORDER, learn from every run and log the lane it would pick\n"
                    "  learned  let the learned router pick among the lanes rat may use\n"
                    "  fit      relearn from the run log (replaces what was learned)\n"
                    "  reset    forget everything learned")
    p_router.add_argument("action", nargs="?", default="stats", choices=("stats", "order", "shadow", "learned", "fit", "reset"),
                          help="what to do (default: stats)")
    p_hist = sub.add_parser("history", help="Show recent runs and their verdicts")
    p_hist.add_argument("--limit", type=_positive_int, default=10, help="How many runs to list (default 10)")

    p_quota = sub.add_parser(
        "quota", help="Calibrate Antigravity/Claude lane quota or AI credits",
        description="Record how much quota a lane has LEFT, as shown by the agent's own usage screen. "
                    "Example: `rat quota claude 80 45` = 80% of the weekly and 45% of the 5-hour limit left; "
                    "`rat quota credits 1200` = 1200 AI credits left.")
    p_quota.add_argument("lane", nargs="?", choices=("agy-claude", "agy-gemini", "claude", "credits"),
                         help="lane to record; leave out to show the readings rat has now")
    p_quota.add_argument("seven_day", type=_whole_number, nargs="?",
                         help="weekly (7-day) %% left, 0-100; for credits: credits left")
    p_quota.add_argument("five_hour", type=_percent, nargs="?", default=None, help="5-hour %% left, 0-100 (optional)")

    p_evo = sub.add_parser("evolve", help="Analyze runlog + corrections and propose 1 regression-gated improvement")
    p_evo.add_argument("--propose", action="store_true", help="Draft 1 concrete patch proposal via local Ollama (0 quota)")

    sub.add_parser("job", help="Background commands that outlive a turn: job run -- <cmd> | job list | job cancel <id>",
                   add_help=False)
    sub.add_parser("ptr", help="Pointers and the project's object store (experimental): ptr deref|peek|grep|ask|diff|"
                               "put|set-ref|card|ref|summary", add_help=False)

    sub.add_parser("agents", help="Named agents: list, remember, recall, send, workers, stop, redirect, tasks",
                   add_help=False)

    lanes = ", ".join(_LANE_NAMES)
    p_run = sub.add_parser("run", help="Run a one-shot routed or raced task",
                           description="Run one task and print the answer. Piped stdin is added to the task.")
    p_run.add_argument("--agent", default=None, help=f"pin a lane instead of routing: {lanes}")
    p_run.add_argument("--race", default=None, help="run 2+ lanes side by side and keep the verified winner, e.g. claude,ollama")
    p_run.add_argument("--local", action="store_true", help="route to the local model (ollama) only")
    p_run.add_argument("--model", default=None, help="model for the lane, e.g. sonnet or mesakh123/nemotron-3.5-bolt-abliterated:e4b")
    p_run.add_argument("--timeout", type=_positive_seconds, default=300.0, help="stop the agent after this many seconds (default 300)")
    p_run.add_argument("--workdir", default=".", help="folder to run in (default: the current one)")
    p_run.add_argument("--no-worktree", action="store_true", help="edit the folder directly instead of a git worktree")
    p_run.add_argument("--keep-worktree", action="store_true", help="keep the task's worktree afterwards to inspect it")
    p_run.add_argument("task", nargs=argparse.REMAINDER, help="the task prompt")

    p_eval = sub.add_parser(
        "eval", help="Run the bug-fix tasks in evals/tasks through variants and compare them",
        description="Each trial gets a fresh folder exported from the task's starting commit (no history), runs the "
                    "variant, then runs the task's hidden check. Reports pass rate, dollars, cache-write tokens, calls "
                    "and wall time per task, and the paired per-task difference between variants.")
    p_eval.add_argument("--variant", default="direct,tree",
                        help="comma list of variants, first is the baseline: direct, tree, tree-split (no direct "
                             "attempt), tree-serial (one step at a time), tree-fork (tree-split, leaves fork the "
                             "planner's session) (default direct,tree)")
    p_eval.add_argument("--trials", type=_positive_int, default=1, help="trials per task and variant (default 1)")
    p_eval.add_argument("--tasks", default="", help="comma list of task ids, tiers or tags (default: all)")
    p_eval.add_argument("--agent", default="claude", help="lane for every call, planner included (default claude)")
    p_eval.add_argument("--model", default=None, help="model for every call (default: the lane's default)")
    p_eval.add_argument("--max-usd", type=float, default=None, help="start no trial once this much was spent")
    p_eval.add_argument("--dry-run", action="store_true", help="print the planned calls and estimated cost; call no model")
    p_eval.add_argument("--validate", action="store_true",
                        help="prove each task's check fails on its starting commit and passes on its known fix")
    p_eval.add_argument("--report", default=None, metavar="RUN", help="print the report of a past run (folder or results.jsonl)")
    p_eval.add_argument("--keep", action="store_true", help="keep each trial's folder to inspect it")
    p_eval.add_argument("--baseline", default=None, metavar="RUN",
                        help="report a past run next to this one; its variants that this run also has become old-<name>")

    p_tree = sub.add_parser(
        "tree", help="Try a task directly; if its check fails, plan it once and run the plan's leaves",
        description="The shell's /tree. The project check decides \"done\"; without one, without a change, or when no "
                    "test fails without the change, the result is unverified. "
                    "Exit 0 done, 3 unverified, 1 failed, stopped or cancelled. `rat tree resume <id>` continues a "
                    "saved tree; `rat tree list` lists them.")
    p_tree.add_argument("words", nargs="*", metavar="goal", help='the goal, or "resume <id>", or "list"')
    p_tree.add_argument("--split", action="store_true", help="skip the direct attempt and plan at once")
    p_tree.add_argument("--json", action="store_true", help="print the final tree as JSON on stdout")
    p_tree.add_argument("--max-usd", type=float, default=None, help="dollar cap (default 2.00)")
    p_tree.add_argument("--max-tokens", type=_positive_int, default=None, help="token cap (default 4,000,000)")
    p_tree.add_argument("--parallel", type=int, default=None, metavar="N",
                        help="steps that may run at the same time, 1 to 8 (default 3)")
    p_tree.add_argument("--workdir", default=".", help="folder to run in (default: the current one)")

    p_slim = sub.add_parser(
        "slim-chats", help="Move diffs over 2 MB out of chat files into raw/ patches (old chats from before the cap)",
        description="Each chat file is copied to backups/ first, then rewritten with the big diffs moved to raw/.")
    p_slim.add_argument("--dry-run", action="store_true", help="list the files and the space saved; change nothing")

    p_clean = sub.add_parser(
        "clean", help="Remove old raw logs, backups and cache_dedup files, and old images and Desk attachments no chat mentions",
        description="Dry-run by default; pass --yes to delete.")
    p_clean.add_argument("--days", type=int, default=14, help="age threshold in days (default 14)")
    p_clean.add_argument("--yes", action="store_true", help="actually delete listed files")

    args, extra = p.parse_known_args(argv)
    if extra:
        msg = f"unrecognized arguments: {' '.join(extra)}"
        if args.cmd not in (None, "run") and not extra[0].startswith("-"):
            words = " ".join(argv[_command_index(argv):])
            msg += f'\n  to run a task that starts with "{args.cmd}", quote it: rat run "{words}"'
        p.error(msg)
    if args.top_project and args.cmd not in (None, "shell", "run"):
        print(f"rat: -p/--project picks the folder for the shell and for `rat run`; `rat {args.cmd}` does not take it.",
              file=sys.stderr)
        return 2
    cfg = load_config()
    for w in cfg.warnings:
        print(f"rat: {w}", file=sys.stderr)
    problem = check_state_dir(cfg.state_dir)
    if problem:
        print(f"rat: {problem}", file=sys.stderr)
        return 2
    if args.cmd == "quota" and args.lane is not None:
        if args.seven_day is None:
            p_quota.error(f"give what {args.lane} has left, e.g. `rat quota {args.lane} 80`"
                          + ("" if args.lane == "credits" else " (80% of the week left)"))
        if args.lane == "credits" and args.seven_day < 0:
            p_quota.error(f"credits left can't be negative (got {args.seven_day}); use 0 or more")
        if args.lane == "credits" and args.five_hour is not None:
            p_quota.error("credits takes one number: the credits left")
        if args.lane != "credits" and not 0 <= args.seven_day <= 100:
            p_quota.error(f"{args.seven_day} is not a percent between 0 and 100")

    engine = _engine_for(args.cmd, cfg)

    if args.cmd in (None, "shell"):
        proj: Path | None = None
        proj_q = getattr(args, "project", None) or args.top_project
        if proj_q:
            proj = _project_or_none(engine, proj_q)
            if proj is None:
                return 2
        from rat.shell import run_shell

        runtimes = engine.probe_runtimes()
        if not any(r.available and r.name in engine.cfg.default_order for r in runtimes):
            # The shell still opens (/env, /projects work), but every prompt would fail until a CLI is installed.
            print(f"rat: {_install_hint(engine, runtimes)} Prompts will fail until then.", file=sys.stderr)
        return run_shell(engine, initial_project=proj)

    if args.cmd == "slim-chats":
        return cmd_slim_chats(engine, dry_run=args.dry_run)
    if args.cmd == "clean":
        from rat.clean import run_clean

        return run_clean(engine.cfg.state_dir, days=args.days, yes=args.yes)
    if args.cmd == "status":
        return cmd_status(engine)
    if args.cmd == "vitals":
        return cmd_vitals(engine)
    if args.cmd == "efficiency":
        from rat.efficiency import format_report, summarize

        print(format_report(summarize(read_entries(engine.cfg.runlog_file), recent=args.recent)))
        return 0
    if args.cmd == "router":
        from rat.learned_router import MODES, format_stats, rows_from_runlog

        router = engine.router
        if args.action in MODES:
            router.set_mode(args.action)
        elif args.action == "fit":
            print(f"learned from {router.fit(rows_from_runlog(read_entries(engine.cfg.runlog_file)))} logged calls")
        elif args.action == "reset":
            router.reset()
        print(format_stats(router))
        return 0
    if args.cmd == "history":
        return cmd_history(engine, args.limit)
    if args.cmd == "quota":
        if args.lane is None:
            _print_quota_readings(engine)
            return 0
        if args.lane == "credits":
            engine.store.write_credits(args.seven_day)
            print(f"saved AI credits: {args.seven_day} (rat status shows them on an Antigravity lane that has used up "
                  "its weekly quota)")
        elif args.lane == "claude":
            engine.store.write_claude_limit(args.seven_day, args.five_hour)
            print(f"saved claude: 7d {args.seven_day}%" + (f" · 5h {args.five_hour}%" if args.five_hour is not None else ""))
        else:
            engine.store.write_agy_limit(args.lane, args.seven_day, args.five_hour)
            print(f"saved {args.lane}: 7d {args.seven_day}%" + (f" · 5h {args.five_hour}%" if args.five_hour is not None else ""))
        return 0
    if args.cmd == "evolve":
        from rat.evolve import analyze_runs, draft_proposal_with_ollama

        rep = analyze_runs(engine.cfg)
        print(_c(f"rat evolve · {rep.total_runs} logged runs", BOLD))
        print(_c("─" * 64, C_MUTED))
        for ag, st in rep.by_agent.items():
            print(f"  {ag:<12} runs={st['runs']:<3} verified={st['verified_pct']:>5.1f}%  avg={st['avg_seconds']}s  tok={st['avg_tokens']}")
        print(_c("\nFindings & Recommendations:", C_ACCENT))
        for r in rep.recommendations:
            print(f"  · {r}")
        if args.propose:
            import shutil

            if not shutil.which("ollama"):
                print(_c(f"\n  --propose needs the local model: ollama is not on PATH. Install Ollama, then run "
                         f"`ollama pull {engine.cfg.local_model}`.", C_WARN))
                return 1
            print(_c("\nDrafting 1 minimal proposal via local Ollama (0 quota)...", C_MUTED))
            out = draft_proposal_with_ollama(rep, engine.cfg)
            if out:
                print(_c(f"  ✓ saved proposal: {out}", C_OK))
                print(out.read_text(encoding="utf-8"))
            else:
                print(_c(f"  could not draft a proposal: `ollama run {engine.cfg.local_model}` failed or said nothing "
                         f"(is the model pulled? `ollama pull {engine.cfg.local_model}`)", C_WARN))
                return 1
        return 0
    if args.cmd == "eval":
        return cmd_eval(engine, args)
    if args.cmd == "tree":
        return cmd_tree(engine, args)
    if args.cmd == "run":
        if args.top_project:
            if args.workdir != ".":
                print("rat: give -p/--project or --workdir, not both.", file=sys.stderr)
                return 2
            proj = _project_or_none(engine, args.top_project)
            if proj is None:
                return 2
            args.workdir = str(proj)
        return cmd_run(engine, args)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
