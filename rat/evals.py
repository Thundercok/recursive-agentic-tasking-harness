"""`rat eval`: run bug-fix tasks through agent variants and compare them task by task.

A task (evals/tasks/<id>.toml) names a starting commit, a bug report for the agent, and a check command whose test
files come from the known fix. Each trial gets a fresh folder exported from the starting commit with one commit and
no history, so the agent can't read the fix or any later commit; the check's files are copied in only after the agent
is done. Calls, dollars and cache writes come from the trial's own run log, so every number traces to its rows.
"""
from __future__ import annotations

import io
import json
import random
import shlex
import shutil
import statistics
import subprocess
import sys
import tarfile
import tempfile
import time
import tomllib
import uuid
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Callable

from rat.runlog import read_entries
from rat.verifier import CheckResult, run_check

TIERS = ("easy", "medium", "multi", "big")
TASKS_DIR = Path(__file__).resolve().parent.parent / "evals" / "tasks"
# Appended to every task prompt: the trial folder is the whole project for this task.
WORK_HERE = "\n\nWork only in the current folder; it is the whole project. Do not commit."
# The project check /tree runs on its own (the agent may read and run it too): this repo's own test suite as it stands
# in the trial folder, the agent's new tests included. The hidden check files are not there yet. The installer tests
# are left out: they need a .venv inside the checkout, which a trial folder does not have.
PROJECT_CHECK = ("{python} -m pytest -q -p no:cacheprovider --ignore=tests/test_install_launcher.py "
                 "--ignore=tests/test_firstrun_r9.py")


@dataclass(frozen=True)
class EvalTask:
    id: str
    tier: str
    prompt: str
    check: str  # shell command run in the trial folder; {python} is this rat's Python
    tags: tuple[str, ...] = ()
    repo: Path | None = None  # git repo holding `base` and `fix`
    base: str = ""  # commit the agent starts from
    fix: str = ""  # the known fix: validation only, never shown to the agent
    check_files: tuple[str, ...] = ()  # files taken from `fix` and copied in after the agent finishes
    fixture: Path | None = None  # instead of repo: a folder with repo/ (start), fix/ and check/ (overlays)
    timeout_s: float = 900.0  # wall-time cap of each call
    est_steps: int = 1  # sub-tasks a split would need; sizes the /tree estimate in --dry-run
    project_check: str = PROJECT_CHECK  # what /tree checks its work with; "" for none


def load_task(path: Path) -> EvalTask:
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    tid = str(data.get("id") or "")
    if tid != path.stem:
        raise ValueError(f"{path.name}: id {tid!r} must match the file name")
    tier = str(data.get("tier") or "")
    if tier not in TIERS:
        raise ValueError(f"{path.name}: tier {tier!r} is not one of {', '.join(TIERS)}")
    for key in ("prompt", "check"):
        if not str(data.get(key) or "").strip():
            raise ValueError(f"{path.name}: {key} is empty")
    project = path.resolve().parents[2]  # <project>/evals/tasks/<id>.toml
    budget = data.get("budget") or {}
    repo = fixture = None
    if data.get("fixture"):
        fixture = (project / str(data["fixture"])).resolve()
        if not (fixture / "repo").is_dir():
            raise ValueError(f"{path.name}: fixture {fixture} has no repo/ folder")
    else:
        repo = (project / str(data.get("repo") or ".")).resolve()
        for key in ("base", "fix", "check_files"):
            if not data.get(key):
                raise ValueError(f"{path.name}: {key} is required without a fixture")
    return EvalTask(
        id=tid, tier=tier, prompt=str(data["prompt"]).strip(), check=str(data["check"]).strip(),
        tags=tuple(data.get("tags") or ()), repo=repo, base=str(data.get("base") or ""),
        fix=str(data.get("fix") or ""), check_files=tuple(data.get("check_files") or ()), fixture=fixture,
        timeout_s=float(budget.get("timeout_s", 900.0)),
        est_steps=max(1, int(budget.get("est_steps", 1))),
        project_check=str(data.get("project_check", PROJECT_CHECK)).strip(),
    )


def load_tasks(tasks_dir: Path = TASKS_DIR, select: str = "") -> list[EvalTask]:
    """Every task in `tasks_dir`, by id; `select` keeps those whose id, tier or a tag is in its comma list."""
    tasks = [load_task(p) for p in sorted(tasks_dir.glob("*.toml"))]
    want = {w.strip() for w in select.split(",") if w.strip()}
    if want:
        tasks = [t for t in tasks if want & {t.id, t.tier, *t.tags}]
    return tasks


# ── trial folders ──────────────────────────────────────────────────────────────

def _git(args: list[str], cwd: Path) -> bytes:
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, check=True).stdout


def _export_commit(repo: Path, ref: str, dest: Path) -> None:
    tar_bytes = _git(["archive", "--format=tar", ref], repo)
    with tarfile.open(fileobj=io.BytesIO(tar_bytes)) as tf:
        tf.extractall(dest, filter="data")


def _single_commit(dest: Path) -> None:
    """Make `dest` a git repo whose only commit is its current files, so the agent's diff can be read."""
    ident = ["-c", "user.name=rat-eval", "-c", "user.email=rat-eval@localhost", "-c", "commit.gpgsign=false"]
    _git(["init", "-q"], dest)
    _git(["add", "-A"], dest)
    _git([*ident, "commit", "-q", "--no-verify", "-m", "start"], dest)


def export_start(task: EvalTask, dest: Path) -> None:
    """The folder the agent works in: the starting files, one commit, no history, no check files."""
    dest.mkdir(parents=True, exist_ok=True)
    if task.fixture is not None:
        shutil.copytree(task.fixture / "repo", dest, dirs_exist_ok=True)
    else:
        _export_commit(task.repo, task.base, dest)
    _single_commit(dest)


def export_fixed(task: EvalTask, dest: Path) -> None:
    """The known fix, for validation."""
    dest.mkdir(parents=True, exist_ok=True)
    if task.fixture is not None:
        shutil.copytree(task.fixture / "repo", dest, dirs_exist_ok=True)
        if (task.fixture / "fix").is_dir():
            shutil.copytree(task.fixture / "fix", dest, dirs_exist_ok=True)
    else:
        _export_commit(task.repo, task.fix, dest)


def install_check_files(task: EvalTask, ws: Path) -> None:
    """Copy the check's files over whatever the agent left (it may have edited or added its own versions)."""
    if task.fixture is not None:
        if (task.fixture / "check").is_dir():
            shutil.copytree(task.fixture / "check", ws, dirs_exist_ok=True)
        return
    for rel in task.check_files:
        target = ws / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(_git(["show", f"{task.fix}:{rel}"], task.repo))


def _cmd(template: str) -> str:
    return template.replace("{python}", shlex.quote(sys.executable))


def run_task_check(task: EvalTask, ws: Path) -> CheckResult:
    return run_check(_cmd(task.check), ws, timeout=600.0)


@dataclass
class Validation:
    task_id: str
    start_exit: int
    fix_exit: int
    start_tail: str
    fix_tail: str
    project_exit: int | None = None  # the project check on the starting files, before the check files; None: none
    project_tail: str = ""

    @property
    def ok(self) -> bool:
        return self.start_exit != 0 and self.fix_exit == 0 and self.project_exit in (0, None)


def validate_task(task: EvalTask, scratch: Path) -> Validation:
    """Prove the check fails on the starting files and passes on the known fix, and that the project check passes on
    the starting files (else /tree could never pass its direct attempt)."""
    start, fixed = scratch / task.id / "start", scratch / task.id / "fix"
    for d in (start, fixed):
        shutil.rmtree(d, ignore_errors=True)
    export_start(task, start)
    project = run_check(_cmd(task.project_check), start, timeout=900.0) if task.project_check else None
    install_check_files(task, start)
    export_fixed(task, fixed)
    install_check_files(task, fixed)
    a, b = run_task_check(task, start), run_task_check(task, fixed)
    return Validation(task.id, a.exit_code, b.exit_code, a.tail, b.tail,
                      project.exit_code if project else None, project.tail if project else "")


# ── variants ───────────────────────────────────────────────────────────────────

class _Pinned:
    """The engine with a model pinned on every call, so both variants run the same model."""

    def __init__(self, engine, model: str | None) -> None:
        self._engine, self._model = engine, model

    def __getattr__(self, name):
        return getattr(self._engine, name)

    def execute_once(self, agent, prompt, workdir, *args, **kwargs):
        if self._model and not kwargs.get("model"):
            kwargs["model"] = self._model
        return self._engine.execute_once(agent, prompt, workdir, *args, **kwargs)


def _direct(engine, agent: str, task: EvalTask, ws: Path) -> None:
    """One build call with the bug report: no planner, no retry."""
    engine.execute_once(agent, task.prompt + WORK_HERE, ws, use_worktree=False, mode="build",
                        call_meta={"role": "primary"})


def _tree(engine, agent: str, task: EvalTask, ws: Path, parallel: int | None = None) -> None:
    """/tree as the shell runs it: direct first, then one plan if the project check fails. Planner and leaves use
    `agent`; the project check is the task's `project_check`."""
    from rat.tree import run_tree

    engine.store.set_check_cmd(ws, _cmd(task.project_check) if task.project_check else None)
    run_tree(engine, ws, task.prompt + WORK_HERE, planner=agent, builder=agent, quota_floor=False,  # measure, never pause
             parallel=parallel)


def _tree_serial(engine, agent: str, task: EvalTask, ws: Path) -> None:
    """/tree with one step at a time: what running steps side by side is measured against."""
    _tree(engine, agent, task, ws, parallel=1)


def _tree_split(engine, agent: str, task: EvalTask, ws: Path, fork: bool = False) -> None:
    """/tree --split: no direct attempt, so every trial plans and runs leaves. Leaves start cold."""
    from rat.tree import run_tree

    engine.store.set_check_cmd(ws, _cmd(task.project_check) if task.project_check else None)
    run_tree(engine, ws, task.prompt + WORK_HERE, planner=agent, builder=agent, quota_floor=False,
             force_split=True, fork=fork)


def _tree_fork(engine, agent: str, task: EvalTask, ws: Path) -> None:
    """/tree --split where every leaf starts from a fork of the planner's saved session (the shared-cache test)."""
    _tree_split(engine, agent, task, ws, fork=True)


VARIANTS: dict[str, Callable] = {"direct": _direct, "tree": _tree, "tree-serial": _tree_serial,
                                 "tree-split": _tree_split, "tree-fork": _tree_fork}


def planned_calls(variant: str, task: EvalTask) -> int:
    """Calls a trial is expected to make. /tree: the direct attempt; a task sized for several steps is counted as if
    it failed and was planned once (planner + one call per step, no replans)."""
    if variant in ("tree-split", "tree-fork"):
        return 1 + max(task.est_steps, 1)  # no direct attempt: planner + one call per step
    if variant == "direct" or task.est_steps <= 1:
        return 1
    return 2 + task.est_steps


# ── running ────────────────────────────────────────────────────────────────────

@dataclass
class TrialResult:
    task_id: str
    tier: str
    variant: str
    trial: int
    passed: bool
    check_exit: int
    cost_usd: float | None  # sum over the trial's calls; None when any call had no reported cost
    cache_write_tokens: int | None
    calls: int
    wall_s: float
    error: str
    runlog: str  # the rows these numbers come from


def _metrics(runlog: Path) -> tuple[float | None, int | None, int]:
    rows = read_entries(runlog) if runlog.exists() else []
    costs = [r.cost_usd for r in rows]
    cost = None if (not rows or any(c is None for c in costs)) else round(sum(costs), 6)
    writes = [r.cache_write_tokens for r in rows if r.cache_write_tokens is not None]
    return cost, (sum(writes) if writes else None), len(rows)


def run_trial(task: EvalTask, variant: str, trial: int, out_dir: Path, agent: str, model: str | None,
              engine_factory: Callable | None = None, keep: bool = False) -> TrialResult:
    from rat.config import load_config

    tdir = out_dir / task.id / variant / f"t{trial}"
    tdir.mkdir(parents=True, exist_ok=True)
    ws = Path(tempfile.mkdtemp(prefix="rat-eval-"))  # outside the repo and the run folder
    cfg = replace(load_config(), state_dir=tdir / "state", default_timeout=task.timeout_s)
    error = ""
    t0 = time.monotonic()
    try:
        export_start(task, ws)
        if engine_factory is None:
            from rat.engine import WakeupEngine

            engine = WakeupEngine(cfg)
        else:
            engine = engine_factory(cfg)
        VARIANTS[variant](_Pinned(engine, model), agent, task, ws)
    except Exception as exc:  # a crashed trial is a failed trial, with the reason kept
        error = f"{type(exc).__name__}: {exc}"[:300]
    wall = round(time.monotonic() - t0, 1)
    passed, check_exit = False, -1
    try:
        _git(["add", "-A"], ws)
        (tdir / "agent.diff").write_bytes(_git(["diff", "--cached", "--binary", "--no-ext-diff", "--no-color"], ws))
        install_check_files(task, ws)
        check = run_task_check(task, ws)
        passed, check_exit = check.exit_code == 0, check.exit_code
        (tdir / "check.log").write_text(f"$ {check.cmd}\nexit {check.exit_code}\n{check.tail}\n", encoding="utf-8")
    except Exception as exc:
        error = error or f"check: {type(exc).__name__}: {exc}"[:300]
    finally:
        if keep:
            (tdir / "workdir.txt").write_text(str(ws), encoding="utf-8")
        else:
            shutil.rmtree(ws, ignore_errors=True)
    cost, writes, calls = _metrics(cfg.runlog_file)
    return TrialResult(task.id, task.tier, variant, trial, passed, check_exit, cost, writes, calls, wall, error,
                       str(cfg.runlog_file))


def run_eval(tasks: list[EvalTask], variants: list[str], trials: int, out_dir: Path, agent: str = "claude",
             model: str | None = None, max_usd: float | None = None, engine_factory: Callable | None = None,
             keep: bool = False, log: Callable[[str], None] = print) -> tuple[list[TrialResult], int]:
    """Run every (trial, task, variant), trial rounds outermost so a stop leaves whole rounds of pairs.
    Stops starting trials once known spend reaches `max_usd` (a trial in flight finishes). Returns the results
    and how many trials were not run."""
    out_dir.mkdir(parents=True, exist_ok=True)
    results_file = out_dir / "results.jsonl"
    plan = [(k, t, v) for k in range(1, trials + 1) for t in tasks for v in variants]
    results: list[TrialResult] = []
    spent = 0.0
    for i, (k, task, variant) in enumerate(plan):
        if max_usd is not None and spent >= max_usd:
            log(f"stopped: ${spent:.4f} spent, --max-usd {max_usd}; {len(plan) - i} trial(s) not run")
            return results, len(plan) - i
        r = run_trial(task, variant, k, out_dir, agent, model, engine_factory, keep)
        results.append(r)
        spent += r.cost_usd or 0.0
        with results_file.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(asdict(r)) + "\n")
        cost = "?" if r.cost_usd is None else f"${r.cost_usd:.4f}"
        log(f"[{i + 1}/{len(plan)}] {task.id} · {variant} · t{k}: {'PASS' if r.passed else 'fail'} · {cost} · "
            f"{r.calls} call(s) · {r.wall_s}s" + (f" · {r.error}" if r.error else ""))
    return results, 0


def read_results(path: Path) -> list[TrialResult]:
    f = path / "results.jsonl" if path.is_dir() else path
    return [TrialResult(**json.loads(ln)) for ln in f.read_text(encoding="utf-8").splitlines() if ln.strip()]


# ── estimate ───────────────────────────────────────────────────────────────────

@dataclass
class CallPrice:
    rows: int
    median: float | None
    p90: float | None
    source: str


def price_per_call(runlog: Path, agent: str, model: str, min_seconds: float = 0.0) -> CallPrice:
    """Median and 90th-percentile dollars of past calls of this lane and model, from the user's own run log.
    `min_seconds` keeps only calls that ran at least that long (coding calls, not quick chat answers)."""
    names = {agent, "claude_code"} if agent == "claude" else {agent}
    rows = [r.cost_usd for r in (read_entries(runlog) if runlog.exists() else [])
            if r.agent in names and r.cost_usd is not None and (r.model or "") == model and r.seconds >= min_seconds]
    src = f"{len(rows)} rows of {runlog} with agent in {sorted(names)}, model={model!r}, cost_usd set"
    if min_seconds:
        src += f", seconds >= {min_seconds:g}"
    if not rows:
        return CallPrice(0, None, None, src)
    rows.sort()
    return CallPrice(len(rows), statistics.median(rows), rows[min(len(rows) - 1, int(len(rows) * 0.9))], src)


def format_dry_run(tasks: list[EvalTask], variants: list[str], trials: int, prices: list[CallPrice], agent: str,
                   model: str, max_usd: float | None) -> str:
    lines = [f"rat eval --dry-run · {len(tasks)} task(s) × {len(variants)} variant(s) × {trials} trial(s) · "
             f"agent {agent} · model {model}", ""]
    lines.append(f"{'task':28} {'tier':7} " + " ".join(f"{v + ' calls':>12}" for v in variants))
    totals = dict.fromkeys(variants, 0)
    for t in tasks:
        per = {v: planned_calls(v, t) * trials for v in variants}
        for v in variants:
            totals[v] += per[v]
        lines.append(f"{t.id:28} {t.tier:7} " + " ".join(f"{per[v]:>12}" for v in variants))
    calls = sum(totals.values())
    lines.append(f"{'total':28} {'':7} " + " ".join(f"{totals[v]:>12}" for v in variants) + f"   = {calls} calls")
    lines.append("")
    for price in prices:
        lines.append(f"price per call from {price.source}")
        if price.median is None:
            lines.append("  estimated cost: unknown (no priced rows)")
        else:
            lines.append(f"  median ${price.median:.4f} · p90 ${price.p90:.4f} per call → "
                         f"${calls * price.median:.2f} at the median, ${calls * price.p90:.2f} at p90")
    lines.append("/tree: a failed direct attempt on an easy task, a repair or a replan would add calls")
    lines.append(f"--max-usd: {max_usd if max_usd is not None else 'not set'}; no model was called")
    return "\n".join(lines)


# ── report ─────────────────────────────────────────────────────────────────────

def _mean(xs: list[float]) -> float | None:
    return statistics.fmean(xs) if xs else None


def per_task(results: list[TrialResult]) -> dict[tuple[str, str], dict[str, float | int | None]]:
    """(task, variant) → the mean of each metric over that task's trials (trials of one task are one group)."""
    groups: dict[tuple[str, str], list[TrialResult]] = {}
    for r in results:
        groups.setdefault((r.task_id, r.variant), []).append(r)
    out = {}
    for key, rs in groups.items():
        costs = [r.cost_usd for r in rs]
        writes = [r.cache_write_tokens for r in rs if r.cache_write_tokens is not None]
        out[key] = {
            "n": len(rs),
            "passed": sum(r.passed for r in rs),
            "pass": sum(r.passed for r in rs) / len(rs),
            "usd": None if any(c is None for c in costs) else statistics.fmean(costs),
            "cache_write": _mean(writes),
            "calls": statistics.fmean(r.calls for r in rs),
            "wall": statistics.fmean(r.wall_s for r in rs),
        }
    return out


def paired(results: list[TrialResult], a: str, b: str, metric: str, boot: int = 2000,
           seed: int = 0) -> tuple[float | None, tuple[float, float] | None, int]:
    """Mean over tasks of (b − a) for `metric`, a 95% bootstrap interval resampling tasks, and the task count."""
    tab = per_task(results)
    diffs = []
    for task in sorted({t for t, _ in tab}):
        x, y = tab.get((task, a)), tab.get((task, b))
        if x and y and x[metric] is not None and y[metric] is not None:
            diffs.append(float(y[metric]) - float(x[metric]))
    if not diffs:
        return None, None, 0
    rng = random.Random(seed)
    means = sorted(statistics.fmean(rng.choices(diffs, k=len(diffs))) for _ in range(boot))
    return statistics.fmean(diffs), (means[int(boot * 0.025)], means[int(boot * 0.975) - 1]), len(diffs)


def _fmt(v, kind: str) -> str:
    if v is None:
        return "?"
    return {"usd": f"${v:.4f}", "pass": f"{v:.0%}", "wall": f"{v:.0f}s"}.get(kind, f"{v:.0f}" if kind != "calls"
                                                                              else f"{v:.1f}")


def with_baseline(results: list[TrialResult], baseline: list[TrialResult]) -> tuple[list[TrialResult], list[str]]:
    """Results of a past run next to these: a past variant that this run also has is renamed old-<name>.
    Returns all results and the variant order (the past run's first)."""
    new_vs = list(dict.fromkeys(r.variant for r in results))
    old = [replace(r, variant=f"old-{r.variant}" if r.variant in new_vs else r.variant) for r in baseline]
    order = list(dict.fromkeys([*(r.variant for r in old), *new_vs]))
    return [*old, *results], order


def format_report(results: list[TrialResult], variants: list[str], source: str = "") -> str:
    tab = per_task(results)
    tasks = sorted({(r.tier, r.task_id) for r in results}, key=lambda x: (TIERS.index(x[0]), x[1]))
    lines = [f"rat eval report · {len(results)} trial(s)" + (f" · rows: {source}" if source else ""), ""]
    for v in variants:
        lines.append(f"── {v}")
        lines.append(f"{'task':28} {'tier':7} {'pass':>7} {'$/trial':>9} {'cache-wr':>9} {'calls':>6} {'wall':>6}")
        for tier, tid in tasks:
            m = tab.get((tid, v))
            if not m:
                lines.append(f"{tid:28} {tier:7} {'not run':>7}")
                continue
            lines.append(f"{tid:28} {tier:7} {m['passed']:>3}/{m['n']:<3} {_fmt(m['usd'], 'usd'):>9} "
                         f"{_fmt(m['cache_write'], 'n'):>9} {_fmt(m['calls'], 'calls'):>6} {_fmt(m['wall'], 'wall'):>6}")
        ms = [tab[(tid, v)] for _, tid in tasks if (tid, v) in tab]
        if ms:
            usd = [m["usd"] for m in ms]
            total = None if any(u is None for u in usd) else sum(
                r.cost_usd for r in results if r.variant == v)
            lines.append(f"{'overall (mean of tasks)':36} {_fmt(_mean([m['pass'] for m in ms]), 'pass'):>7} "
                         f"{_fmt(None if total is None else _mean(usd), 'usd'):>9} "
                         f"{_fmt(_mean([m['cache_write'] for m in ms if m['cache_write'] is not None]), 'n'):>9} "
                         f"{_fmt(_mean([m['calls'] for m in ms]), 'calls'):>6} "
                         f"{_fmt(_mean([m['wall'] for m in ms]), 'wall'):>6}")
            lines.append(f"total spend: {_fmt(total, 'usd')}")
        lines.append("")
    for i, a in enumerate(variants):
        for b in variants[i + 1:]:
            lines.append(f"── paired by task: {b} − {a} (mean over tasks, 95% bootstrap CI over tasks)")
            for metric, kind in (("pass", "pp"), ("usd", "usd"), ("cache_write", "n"), ("calls", "calls"),
                                 ("wall", "wall")):
                mean, ci, n = paired(results, a, b, metric)
                if mean is None:
                    lines.append(f"  {metric:12} no task ran both")
                    continue
                f = (lambda x: f"{x * 100:+.0f}pp") if kind == "pp" else (lambda x: f"{x:+.4f}") if kind == "usd" \
                    else (lambda x: f"{x:+.1f}")
                lines.append(f"  {metric:12} {f(mean):>10}  [{f(ci[0])}, {f(ci[1])}]  over {n} task(s)")
    return "\n".join(lines).rstrip()


def new_run_dir(state_dir: Path) -> Path:
    return state_dir / "evals" / f"{time.strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:4]}"
