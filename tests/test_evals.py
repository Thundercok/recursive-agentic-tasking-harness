"""rat eval: task files, trial folders that hide the fix, metrics from the trial's run log, --max-usd, --dry-run and
the paired per-task comparison."""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import evals
from rat.runlog import RunLogEntry, append_entry

REPO = Path(__file__).resolve().parent.parent


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *args],
                          cwd=cwd, capture_output=True, text=True, check=True).stdout.strip()


def _toy(tmp_path: Path) -> evals.EvalTask:
    """A repo whose second commit fixes add() and adds the test that proves it, then a later commit."""
    repo = tmp_path / "toy"
    repo.mkdir()
    _git(repo, "init", "-q")
    (repo / "calc.py").write_text("def add(a, b):\n    return a - b\n")
    _git(repo, "add", ".")
    _git(repo, "commit", "-qm", "start")
    base = _git(repo, "rev-parse", "HEAD")
    (repo / "calc.py").write_text("def add(a, b):\n    return a + b\n")
    (repo / "test_calc.py").write_text("from calc import add\n\ndef test_add():\n    assert add(2, 3) == 5\n")
    _git(repo, "add", ".")
    _git(repo, "commit", "-qm", "fix add")
    fix = _git(repo, "rev-parse", "HEAD")
    (repo / "later.txt").write_text("a later commit\n")
    _git(repo, "add", ".")
    _git(repo, "commit", "-qm", "later")
    return evals.EvalTask(id="toy", tier="easy", prompt="add() subtracts", repo=repo, base=base, fix=fix,
                          check="{python} -m pytest -q -p no:cacheprovider test_calc.py",
                          check_files=("test_calc.py",), project_check="")  # the toy has no test suite


def test_the_tasks_load_by_tier_with_real_commits():
    tasks = evals.load_tasks()
    assert len(tasks) == 15
    assert sorted(t.tier for t in tasks) == ["big"] * 3 + ["easy"] * 4 + ["medium"] * 4 + ["multi"] * 4
    for t in tasks:
        for ref in (t.base, t.fix):
            # In the history, not just on this disk: a rewritten commit stays readable here and nowhere else.
            subprocess.run(["git", "merge-base", "--is-ancestor", ref, "HEAD"], cwd=REPO, check=True)
        for rel in t.check_files:
            subprocess.run(["git", "cat-file", "-e", f"{t.fix}:{rel}"], cwd=REPO, check=True)
        assert t.fix not in t.prompt and "{python}" in t.check


def test_a_task_file_must_name_its_id_and_a_known_tier(tmp_path):
    d = tmp_path / "proj" / "evals" / "tasks"
    d.mkdir(parents=True)
    (d / "x.toml").write_text('id = "y"\ntier = "easy"\nprompt = "p"\ncheck = "c"\nfixture = "f"\n')
    with pytest.raises(ValueError, match="match the file name"):
        evals.load_task(d / "x.toml")
    (d / "x.toml").write_text('id = "x"\ntier = "hard"\nprompt = "p"\ncheck = "c"\nfixture = "f"\n')
    with pytest.raises(ValueError, match="tier"):
        evals.load_task(d / "x.toml")


def test_the_trial_folder_has_one_commit_no_fix_and_no_check_file(tmp_path):
    task = _toy(tmp_path)
    ws = tmp_path / "ws"
    evals.export_start(task, ws)
    assert _git(ws, "log", "--format=%s") == "start"
    assert subprocess.run(["git", "cat-file", "-e", task.fix], cwd=ws, capture_output=True).returncode != 0
    assert not (ws / "test_calc.py").exists() and not (ws / "later.txt").exists()
    assert "a - b" in (ws / "calc.py").read_text()


def test_validate_proves_the_check_fails_before_the_fix_and_passes_after(tmp_path):
    v = evals.validate_task(_toy(tmp_path), tmp_path / "val")
    assert v.start_exit != 0 and v.fix_exit == 0 and v.ok
    assert v.project_exit is None


def test_validate_refuses_a_task_whose_project_check_fails_at_the_start(tmp_path):
    from dataclasses import replace

    v = evals.validate_task(replace(_toy(tmp_path), project_check="{python} -c 'import calc; assert calc.add(1, 1) == 2'"),
                            tmp_path / "val")
    assert v.project_exit != 0 and not v.ok


def _fake_variant(fix: bool, cost: float | None):
    def variant(engine, agent, task, ws):
        append_entry(engine.cfg.runlog_file, RunLogEntry(
            task_id="x", agent=agent, version="t", budget={}, tokens=10, seconds=1.0, verdict="verified",
            raw_log_paths=[], cost_usd=cost, cache_write_tokens=500))
        if fix:
            (ws / "calc.py").write_text("def add(a, b):\n    return a + b\n")
            (ws / "test_calc.py").write_text("def test_add():\n    assert False\n")  # the hidden check replaces it
    return variant


def _factory(cfg):
    return SimpleNamespace(cfg=cfg)


def test_a_trial_passes_on_the_hidden_check_and_counts_its_own_rows(tmp_path, monkeypatch):
    task = _toy(tmp_path)
    monkeypatch.setitem(evals.VARIANTS, "good", _fake_variant(True, 0.25))
    monkeypatch.setitem(evals.VARIANTS, "noop", _fake_variant(False, None))
    out = tmp_path / "run"
    results, not_run = evals.run_eval([task], ["noop", "good"], 2, out, engine_factory=_factory, log=lambda _m: None)
    assert not_run == 0 and len(results) == 4
    good = [r for r in results if r.variant == "good"]
    assert all(r.passed and r.calls == 1 and r.cost_usd == 0.25 and r.cache_write_tokens == 500 for r in good)
    noop = [r for r in results if r.variant == "noop"]
    assert all(not r.passed and r.cost_usd is None for r in noop)  # an unreported cost stays unknown, not $0
    assert "return a + b" in (out / "toy" / "good" / "t1" / "agent.diff").read_text()
    assert [r.passed for r in evals.read_results(out)] == [r.passed for r in results]


def test_max_usd_stops_starting_trials(tmp_path, monkeypatch):
    task = _toy(tmp_path)
    monkeypatch.setitem(evals.VARIANTS, "good", _fake_variant(True, 0.6))
    results, not_run = evals.run_eval([task], ["good"], 4, tmp_path / "run", max_usd=1.0, engine_factory=_factory,
                                      log=lambda _m: None)
    assert len(results) == 2 and not_run == 2


def test_a_crashing_variant_is_a_failed_trial_with_its_reason(tmp_path, monkeypatch):
    def boom(engine, agent, task, ws):
        raise RuntimeError("cli gone")

    monkeypatch.setitem(evals.VARIANTS, "boom", boom)
    (r,), _ = evals.run_eval([_toy(tmp_path)], ["boom"], 1, tmp_path / "run", engine_factory=_factory,
                             log=lambda _m: None)
    assert not r.passed and "cli gone" in r.error


def test_direct_is_one_build_call_in_the_trial_folder(tmp_path):
    calls = []
    eng = SimpleNamespace(execute_once=lambda *a, **k: calls.append((a, k)))
    evals._direct(evals._Pinned(eng, "sonnet"), "claude", _toy(tmp_path), tmp_path)
    (args, kw), = calls
    assert args[0] == "claude" and args[2] == tmp_path
    assert kw["mode"] == "build" and kw["use_worktree"] is False and kw["model"] == "sonnet"


def test_tree_tries_directly_with_the_task_project_check_and_the_same_lane(tmp_path):
    from dataclasses import replace

    calls, checks = [], {}

    def execute_once(lane, prompt, workdir, use_worktree=False, mode="build", **kw):
        calls.append((lane, mode, kw.get("model"), kw["call_meta"]["role"]))
        return SimpleNamespace(response_text="fixed", result=SimpleNamespace(exit_code=0, cost_usd=0.01,
                                                                             total_tokens=5, diff=""))

    store = SimpleNamespace(set_check_cmd=lambda wd, cmd: checks.__setitem__(wd, cmd),
                            get_check_cmd=lambda wd: checks.get(wd))
    eng = SimpleNamespace(execute_once=execute_once, store=store, choose_agent=lambda **_k: SimpleNamespace(agent="x"),
                          cfg=SimpleNamespace(state_dir=tmp_path / "state", default_timeout=30.0))
    evals._tree(evals._Pinned(eng, "haiku"), "claude", replace(_toy(tmp_path), project_check="true"), tmp_path)
    assert calls == [("claude", "build", "haiku", "leaf")]  # the direct attempt passed its check: no planner call
    assert checks[tmp_path] == "true"
    from rat.tree import list_trees
    (t,) = list_trees(tmp_path / "state")
    assert t.status == "done" and t.root_check == "true"


def test_tree_serial_is_tree_with_one_step_at_a_time_and_is_priced_the_same(tmp_path, monkeypatch):
    from dataclasses import replace

    from rat import tree

    seen = []
    monkeypatch.setattr(tree, "run_tree", lambda *a, **kw: seen.append(kw.get("parallel")))
    eng = SimpleNamespace(store=SimpleNamespace(set_check_cmd=lambda wd, cmd: None))
    task = replace(_toy(tmp_path), est_steps=4)
    for v in ("tree", "tree-serial"):
        evals.VARIANTS[v](eng, "claude", task, tmp_path)
    assert seen == [None, 1]  # None is /tree's own default
    assert evals.planned_calls("tree-serial", task) == evals.planned_calls("tree", task) == 6


def _r(task, variant, passed, usd, trial=1):
    return evals.TrialResult(task, "easy", variant, trial, passed, 0 if passed else 1, usd, None, 1, 10.0, "", "")


def test_trials_of_one_task_are_one_group_in_the_paired_difference():
    results = [
        _r("t1", "a", False, 1.0), _r("t1", "b", True, 0.5),
        _r("t2", "a", True, 1.0, 1), _r("t2", "a", True, 1.0, 2), _r("t2", "a", True, 1.0, 3),
        _r("t2", "b", True, 2.0, 1), _r("t2", "b", False, 2.0, 2), _r("t2", "b", True, 2.0, 3),
    ]
    tab = evals.per_task(results)
    assert tab[("t2", "b")]["pass"] == pytest.approx(2 / 3) and tab[("t2", "a")]["n"] == 3
    mean, ci, n = evals.paired(results, "a", "b", "pass")
    assert n == 2 and mean == pytest.approx((1 + (2 / 3 - 1)) / 2)
    assert ci[0] <= mean <= ci[1]
    usd_mean, _, _ = evals.paired(results, "a", "b", "usd")
    assert usd_mean == pytest.approx(((0.5 - 1.0) + (2.0 - 1.0)) / 2)
    text = evals.format_report(results, ["a", "b"])
    assert "paired by task: b − a" in text and "over 2 task(s)" in text


def test_dry_run_prints_calls_and_cost_and_calls_no_model(tmp_path, monkeypatch, capsys):
    from rat import cli
    from rat.engine import WakeupEngine

    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.setattr(WakeupEngine, "execute_once", lambda *a, **k: pytest.fail("a model was called"))
    append_entry(tmp_path / "state" / "runlog.jsonl", RunLogEntry(
        task_id="x", agent="claude", version="t", budget={}, tokens=10, seconds=1.0, verdict="verified",
        raw_log_paths=[], model="sonnet", cost_usd=0.01))
    monkeypatch.delenv("RAT_CLAUDE_DEFAULT_MODEL", raising=False)
    assert cli.main(["eval", "--dry-run", "--tasks", "easy"]) == 0
    out = capsys.readouterr().out
    assert "= 8 calls" in out  # 4 easy tasks: 1 direct call + 1 /tree call (its direct attempt) each
    assert "1 rows of" in out and "$0.08 at the median" in out and "no model was called" in out
    assert "0 rows of" in out and "seconds >= 60" in out  # the one logged call was short: no coding-call price


def test_an_unknown_variant_is_refused(tmp_path, monkeypatch, capsys):
    from rat import cli

    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    assert cli.main(["eval", "--variant", "direct,nope", "--dry-run"]) == 2
    assert "nope" in capsys.readouterr().err


def test_python_placeholder_is_this_interpreter(tmp_path):
    task = evals.EvalTask(id="p", tier="easy", prompt="p", check="{python} -c 'import sys; print(sys.executable)'")
    assert sys.executable in evals.run_task_check(task, tmp_path).tail


def test_a_past_run_is_reported_next_to_this_one_and_every_pair_is_compared():
    old = [_r("t1", "direct", True, 0.03), _r("t1", "tree", True, 0.09)]
    new = [_r("t1", "tree", True, 0.05)]
    results, order = evals.with_baseline(new, old)
    assert order == ["direct", "old-tree", "tree"]
    text = evals.format_report(results, order)
    for pair in ("old-tree − direct", "tree − direct", "tree − old-tree"):
        assert f"paired by task: {pair}" in text
