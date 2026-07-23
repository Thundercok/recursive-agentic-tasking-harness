"""/bench: multi-agent evaluation harness over `execute_race` + `runlog` + `verifier`."""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from rat.adapters.base import Budget
from rat.outcomes import TurnOutcome, score_candidate
from rat.runlog import read_entries
from rat.style import BOLD, C_ACCENT, C_ERROR, C_MUTED, C_OK, C_WARN, RESET
from rat.ui.text import diff_stats
from rat.verifier import evidence_log, last_test_outcome, run_check

_PASS_COUNT_RE = re.compile(r"\b(\d+)\s+passed\b")
_FAIL_COUNT_RE = re.compile(r"\b(\d+)\s+(?:failed|errors?)\b")


@dataclass(frozen=True)
class BenchRow:
    agent: str
    task_id: str
    verdict: str
    exit_code: int
    wall_seconds: float
    tokens: int
    diff_files: int
    ins: int
    dels: int
    test_summary: str
    pass_rate: float | None
    worktree_branch: str | None
    winner: bool = False


@dataclass(frozen=True)
class BenchReport:
    task: str
    rows: tuple[BenchRow, ...]
    winner_agent: str
    winner_worktree_path: Path | None = None
    winner_worktree_branch: str | None = None
    winner_diff: str = ""


def default_bench_agents(engine, count: int = 2) -> list[str]:
    """Pick the top `count` available agents from probed runtimes for `/bench <task>`."""
    probed = engine.probe_runtimes()
    avail = [r.name for r in probed if r.available and r.healthy]
    if len(avail) < count:
        for r in probed:
            if r.available and r.name not in avail:
                avail.append(r.name)
    return avail[:count]


def _score_test_output(raw_evidence: str, exit_code: int, check_passed: bool | None) -> tuple[str, float | None]:
    # Only the last summary line counts: an agent often runs the tests, fixes a failure and runs them again.
    summary = next(
        (ln for ln in reversed(raw_evidence.splitlines()) if _PASS_COUNT_RE.search(ln) or _FAIL_COUNT_RE.search(ln)),
        "",
    )
    passed_n = sum(int(m.group(1)) for m in _PASS_COUNT_RE.finditer(summary))
    failed_n = sum(int(m.group(1)) for m in _FAIL_COUNT_RE.finditer(summary))
    # RAT's own check run outranks the counts when the two disagree.
    agrees = check_passed is None or check_passed == (failed_n == 0)
    if (passed_n or failed_n) and agrees:
        tot = passed_n + failed_n
        rate = round((passed_n / tot) * 100.0, 1) if tot else None
        return f"{passed_n}/{tot} pass ({rate:.0f}%)", rate
    if check_passed is True:
        return "check ok (100%)", 100.0
    if check_passed is False:
        return "check fail (0%)", 0.0
    last_run = last_test_outcome(raw_evidence)
    if last_run == "pass":
        return "ok (100%)", 100.0
    if last_run == "fail" or exit_code != 0:
        return "fail (0%)", 0.0
    return "n/a", None


def run_bench(
    engine,
    agents: list[str],
    task: str,
    workdir: Path,
    *,
    budget: Budget | None = None,
    check_cmd: str | None = None,
) -> BenchReport:
    """Race `agents` on `task` in isolated worktrees and assemble a side-by-side scorecard."""
    outcomes, winner = engine.execute_race(agents, task, workdir, budget=budget)
    eff_check = check_cmd or engine.store.get_check_cmd(workdir)
    runlog_by_task = {e.task_id: e for e in read_entries(engine.cfg.runlog_file, last=50)}

    rows: list[BenchRow] = []
    # Keep track of runlog + check verification per candidate
    scored: list[tuple[tuple, TurnOutcome, bool | None]] = []
    for o in outcomes:
        chk_ok: bool | None = o.check.passed if o.check is not None else None
        if eff_check and o.worktree_path is not None and chk_ok is None:
            chk = run_check(eff_check, o.worktree_path, timeout=min(60.0, float(engine.cfg.default_timeout)))
            chk_ok = chk.passed
        base_score = score_candidate(o)
        adj_score = (1 if chk_ok is True else (0 if chk_ok is None else -1),) + base_score
        scored.append((adj_score, o, chk_ok))

    best_outcome = max(scored, key=lambda item: item[0])[1] if scored else winner
    for _sc, o, chk_ok in scored:
        ev = f"{evidence_log(o.result.stdout, agent_name=o.result.agent_name, agent_version=o.result.agent_version)}\n{o.result.stderr}"
        test_lbl, pass_rate = _score_test_output(ev, o.result.exit_code, chk_ok)
        nf, ins, dels = diff_stats(o.result.diff) if o.result.diff.strip() else (0, 0, 0)
        rl = runlog_by_task.get(o.task_id)
        tok = (rl.tokens if rl and rl.tokens is not None else None) or o.result.tokens or (rl.est_tokens if rl and rl.est_tokens else 0)
        secs = rl.seconds if rl else o.result.wall_seconds
        rows.append(
            BenchRow(
                agent=o.result.agent_name,
                task_id=o.task_id,
                verdict=o.verdict.status,
                exit_code=o.result.exit_code,
                wall_seconds=secs,
                tokens=int(tok or 0),
                diff_files=nf,
                ins=ins,
                dels=dels,
                test_summary=test_lbl,
                pass_rate=pass_rate,
                worktree_branch=o.worktree_branch,
                winner=(o is best_outcome),
            )
        )

    return BenchReport(
        task=task,
        rows=tuple(rows),
        winner_agent=best_outcome.result.agent_name,
        winner_worktree_path=best_outcome.worktree_path,
        winner_worktree_branch=best_outcome.worktree_branch,
        winner_diff=best_outcome.result.diff,
    )


def format_bench_report(report: BenchReport) -> str:
    """Format a side-by-side scorecard for terminal display."""
    lines = [
        f"\n{BOLD}Benchmark Scorecard{RESET}  {C_MUTED}{report.task[:64]}{RESET}",
        f"{C_MUTED}" + ("─" * 86) + f"{RESET}",
        f"  {'Agent':<14} {'Verdict':<10} {'Time':>7} {'Tokens':>9} {'Diff':>14} {'Tests / Check':<18} {'Status'}",
        f"  {'─'*14} {'─'*10} {'─'*7} {'─'*9} {'─'*14} {'─'*18} {'─'*8}",
    ]
    for r in report.rows:
        v_col = C_OK if r.verdict == "verified" else (C_WARN if r.verdict == "low" else C_ERROR)
        diff_s = f"{r.diff_files}f +{r.ins}/-{r.dels}" if r.diff_files else "0f"
        tok_s = f"{r.tokens:,}" if r.tokens else "—"
        win_s = f"{C_ACCENT}{BOLD}★ WINNER{RESET}" if r.winner else f"{C_MUTED}exit {r.exit_code}{RESET}"
        lines.append(
            f"  {BOLD if r.winner else ''}{r.agent:<14}{RESET} "
            f"{v_col}{r.verdict:<10}{RESET} "
            f"{r.wall_seconds:>6.1f}s "
            f"{tok_s:>9} "
            f"{diff_s:>14} "
            f"{r.test_summary:<18} "
            f"{win_s}"
        )
    if report.winner_worktree_path is not None and report.winner_diff.strip():
        lines.append(f"\n  {C_OK}winner worktree preserved ({report.winner_worktree_branch or report.winner_worktree_path}) · `/apply` or `/patch` to merge{RESET}")
    return "\n".join(lines)
