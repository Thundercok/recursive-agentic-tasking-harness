"""Learned (bandit) routing, the token-saving routing rules, and GitHub-aware context."""
from __future__ import annotations

import json
import os
import random
import re
import subprocess
import sys
from dataclasses import replace
from pathlib import Path

import pytest

from rat import github_ctx
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.learned_router import WARMUP, LearnedRouter, format_stats, rows_from_runlog, token_cost
from rat.outcomes import RouteDecision, RuntimeStatus, TurnOutcome
from rat.runlog import RunLogEntry
from rat.verifier import CheckResult, VerificationReport


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for name in ("RAT_ROUTER", "RAT_BANDIT_COST", "RAT_BANDIT_DECAY", "RAT_STICKY_ROUTING",
                 "RAT_CHEAP_LIGHT", "RAT_GITHUB", "RAT_RESOURCE_POLICY"):
        monkeypatch.delenv(name, raising=False)


def _router(tmp_path: Path, seed: int = 7) -> LearnedRouter:
    return LearnedRouter(tmp_path / "router.json", rng=random.Random(seed))


# ── bandit ──────────────────────────────────────────────────────────────────


def test_token_cost_is_linear_and_clipped() -> None:
    assert token_cost(None) is None and token_cost(0) is None and token_cost(-5) is None
    assert token_cost(True) is None and token_cost(False) is None
    assert token_cost(50_000) == pytest.approx(0.25) and token_cost(200_000) == 1.0
    assert token_cost(5_000_000) == 1.0


def test_metered_unmetered_and_mixed_cost_observations(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_BANDIT_DECAY", "1.0")
    r = _router(tmp_path)
    # Unmetered only: updates success stats, leaves mean_cost at neutral prior 0.5
    r.observe("routine", "unmetered", True, None, save=False)
    r.observe("routine", "unmetered", False, 0, save=False)
    u = r.arms["routine|unmetered"]
    assert u.n == pytest.approx(2.0)
    assert u.cost_n == pytest.approx(0.0)
    assert (u.alpha, u.beta) == pytest.approx((2.0, 2.0))
    assert u.mean_cost == pytest.approx(0.5)

    # Metered only: mean_cost matches observed costs
    r.observe("routine", "metered", True, 100_000, save=False)  # 0.5
    r.observe("routine", "metered", True, 200_000, save=False)  # 1.0
    m = r.arms["routine|metered"]
    assert m.n == pytest.approx(2.0)
    assert m.cost_n == pytest.approx(2.0)
    assert m.mean_cost == pytest.approx(0.75)

    # Mixed: adding unmetered turns updates n/success without lowering mean_cost
    r.observe("routine", "metered", True, None, save=False)
    r.observe("routine", "metered", False, 0, save=False)
    assert m.n == pytest.approx(4.0)
    assert m.cost_n == pytest.approx(2.0)
    assert m.mean_cost == pytest.approx(0.75)

    # Round-trip preserves cost_n and legacy missing "cn" falls back safely
    r.save()
    reloaded = LearnedRouter(tmp_path / "router.json")
    assert reloaded.arms["routine|unmetered"].cost_n == pytest.approx(0.0)
    assert reloaded.arms["routine|unmetered"].mean_cost == pytest.approx(0.5)
    assert reloaded.arms["routine|metered"].cost_n == pytest.approx(2.0)
    assert reloaded.arms["routine|metered"].mean_cost == pytest.approx(0.75)

    legacy_path = tmp_path / "legacy.json"
    legacy_path.write_text(json.dumps({
        "arms": {
            "routine|legacy_unmetered": {"a": 3.0, "b": 1.0, "n": 2.0, "c": 0.0},
            "routine|legacy_metered": {"a": 3.0, "b": 1.0, "n": 2.0, "c": 1.0},
        }
    }), encoding="utf-8")
    legacy = LearnedRouter(legacy_path)
    assert legacy.arms["routine|legacy_unmetered"].cost_n == 0.0
    assert legacy.arms["routine|legacy_unmetered"].mean_cost == pytest.approx(0.5)
    assert legacy.arms["routine|legacy_metered"].cost_n == pytest.approx(2.0)
    assert legacy.arms["routine|legacy_metered"].mean_cost == pytest.approx(0.5)


def test_bandit_prefers_the_lane_that_succeeds_more_cheaply(tmp_path: Path) -> None:
    r = _router(tmp_path)
    for _ in range(30):
        r.observe("routine", "agy-claude", True, 150_000, save=False)
        r.observe("routine", "agy-gemini", True, 8_000, save=False)
        r.observe("routine", "claude", False, 150_000, save=False)
    picks = [r.pick("routine", ["agy-claude", "agy-gemini", "claude"]).lane for _ in range(50)]
    assert picks.count("agy-gemini") >= 45
    # Tiers are separate contexts: nothing learned for complex yet.
    assert r.observations("complex") == 0


def test_state_round_trips_and_bad_files_are_ignored(tmp_path: Path) -> None:
    r = _router(tmp_path)
    r.observe("light", "ollama", True, 500)
    r.set_mode("learned")
    again = LearnedRouter(tmp_path / "router.json")
    assert again.mode() == "learned"
    assert again.stats()[0][:2] == ("light", "ollama")
    (tmp_path / "router.json").write_text("{not json", encoding="utf-8")
    broken = LearnedRouter(tmp_path / "router.json")
    assert broken.stats() == [] and broken.mode() == "shadow"
    (tmp_path / "router.json").write_text(json.dumps({"arms": {"routine|x": {"a": "nan", "b": -3}}}), encoding="utf-8")
    weird = LearnedRouter(tmp_path / "router.json")
    arm = weird.stats()[0][2]
    assert arm.alpha == 1.0 and arm.beta == 1.0


def test_mode_defaults_to_shadow_and_env_wins(tmp_path: Path, monkeypatch) -> None:
    r = _router(tmp_path)
    assert r.mode() == "shadow"
    r.set_mode("order")
    assert r.mode() == "order"
    monkeypatch.setenv("RAT_ROUTER", "learned")
    assert r.mode() == "learned"
    with pytest.raises(ValueError):
        r.set_mode("greedy")


def test_correction_turns_the_last_success_into_a_failure(tmp_path: Path) -> None:
    r = _router(tmp_path)
    r.observe("routine", "agy-claude", True, 1000, chat_key="p:c1")
    arm = r.arms["routine|agy-claude"]
    before = (arm.alpha, arm.beta)
    assert r.penalize_last("p:c1") is True
    assert (arm.alpha, arm.beta) == pytest.approx((before[0] - 1, before[1] + 1))
    assert r.penalize_last("p:c1") is False  # only once per turn
    assert r.penalize_last("p:other") is False


def test_decay_pulls_old_evidence_back_toward_the_prior(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_BANDIT_DECAY", "0.5")
    r = _router(tmp_path)
    for _ in range(10):
        r.observe("routine", "a", True, None, save=False)
    a_before = r.arms["routine|a"].alpha
    r.observe("routine", "b", False, None, save=False)  # same tier: "a" decays
    assert r.arms["routine|a"].alpha == pytest.approx(1 + (a_before - 1) * 0.5)
    r.observe("complex", "c", False, None, save=False)  # other tier: "a" untouched
    assert r.arms["routine|a"].alpha == pytest.approx(1 + (a_before - 1) * 0.5)


def test_fit_from_runlog_uses_rows_with_a_known_outcome(tmp_path: Path) -> None:
    base = dict(task_id="t", version="1", budget={}, seconds=1.0, verdict="verified", raw_log_paths=[])
    entries = [
        RunLogEntry(agent="agy-claude", tokens=1000, task_tier="routine", completed=True, **base),
        RunLogEntry(agent="agy-gemini", tokens=None, est_tokens=400, task_tier="", completed=False, **base),
        RunLogEntry(agent="claude", tokens=5, completed=None, **base),  # predates the field
    ]
    rows = rows_from_runlog(entries)
    assert rows == [("routine", "agy-claude", True, 1000), ("routine", "agy-gemini", False, 400)]
    r = _router(tmp_path)
    assert r.fit(rows) == 2
    assert "agy-gemini" in format_stats(r)


# ── routing rules in choose_agent ──────────────────────────────────────────


def _runtimes(ollama: bool = True) -> tuple[RuntimeStatus, ...]:
    return (
        RuntimeStatus("agy-claude", True, "/usr/bin/agy", True, "7d 80%"),
        RuntimeStatus("agy-gemini", True, "/usr/bin/agy", True, "7d 90%"),
        RuntimeStatus("claude", True, "/usr/bin/claude", True, "7d 70%"),
        RuntimeStatus("ollama", ollama, "/usr/bin/ollama" if ollama else None, ollama, "local"),
    )


def _engine(tmp_path: Path) -> WakeupEngine:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng._router = LearnedRouter(eng.cfg.router_file, rng=random.Random(3))
    return eng


def test_sticky_lane_keeps_the_conversation_and_can_be_switched_off(tmp_path: Path, monkeypatch) -> None:
    eng = _engine(tmp_path)
    rts = _runtimes()
    assert eng.choose_agent(prompt="fix the parser bug in io.py", runtimes=rts).agent == "agy-claude"
    dec = eng.choose_agent(prompt="fix the parser bug in io.py", runtimes=rts, sticky_lane="agy-gemini")
    assert dec.agent == "agy-gemini" and dec.reason.startswith("sticky")
    # pinned beats sticky; an unhealthy sticky lane is not kept
    assert eng.choose_agent(prompt="x.py", preferred="claude", runtimes=rts, sticky_lane="agy-gemini").agent == "claude"
    sick = tuple(RuntimeStatus(r.name, r.available, r.binary, r.name != "agy-gemini", r.note) for r in rts)
    assert eng.choose_agent(prompt="x.py", runtimes=sick, sticky_lane="agy-gemini").agent == "agy-claude"
    monkeypatch.setenv("RAT_STICKY_ROUTING", "0")
    assert eng.choose_agent(prompt="x.py", runtimes=rts, sticky_lane="agy-gemini").agent == "agy-claude"


def test_light_question_without_local_model_goes_to_the_cheap_lane(tmp_path: Path, monkeypatch) -> None:
    eng = _engine(tmp_path)
    no_local = _runtimes(ollama=False)
    dec = eng.choose_agent(prompt="what is TCP?", runtimes=no_local)
    assert dec.agent == "agy-cheap" and dec.task_tier == "light"
    assert eng.choose_agent(prompt="what is TCP?", runtimes=_runtimes()).agent == "ollama"
    # a chat already on a cloud lane keeps it (triage off), and repo work is unaffected
    assert eng.choose_agent(prompt="what is TCP?", runtimes=no_local, allow_local_triage=False).agent == "agy-claude"
    assert eng.choose_agent(prompt="fix io.py", runtimes=no_local).agent == "agy-claude"
    monkeypatch.setenv("RAT_CHEAP_LIGHT", "0")
    assert eng.choose_agent(prompt="what is TCP?", runtimes=no_local).agent == "agy-claude"


def test_shadow_mode_routes_as_before_and_notes_the_learned_pick(tmp_path: Path) -> None:
    eng = _engine(tmp_path)
    for _ in range(20):
        eng.router.observe("routine", "agy-gemini", True, 2_000, save=False)
        eng.router.observe("routine", "agy-claude", False, 150_000, save=False)
    dec = eng.choose_agent(prompt="fix io.py", runtimes=_runtimes())
    assert dec.agent == "agy-claude"
    assert any("would pick agy-gemini" in n for n in dec.policy_notes)


def test_learned_mode_waits_for_warmup_then_routes_by_outcome(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_ROUTER", "learned")
    eng = _engine(tmp_path)
    eng.router.observe("routine", "agy-gemini", True, 2_000, save=False)
    assert eng.router.observations("routine") < WARMUP
    assert eng.choose_agent(prompt="fix io.py", runtimes=_runtimes()).agent == "agy-claude"
    for _ in range(20):
        eng.router.observe("routine", "agy-gemini", True, 2_000, save=False)
        eng.router.observe("routine", "agy-claude", False, 150_000, save=False)
        eng.router.observe("routine", "ollama", True, 10, save=False)  # never offered for repo work
    dec = eng.choose_agent(prompt="fix io.py", runtimes=_runtimes())
    assert dec.agent == "agy-gemini" and dec.reason.startswith("learned")
    monkeypatch.setenv("RAT_ROUTER", "order")
    assert eng.choose_agent(prompt="fix io.py", runtimes=_runtimes()).agent == "agy-claude"


# ── the engine learns from turns ────────────────────────────────────────────


def _turn_engine(tmp_path: Path, monkeypatch, outcomes: list[dict], seen_kw: list[dict], prompts: list[str]):
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    eng = _engine(tmp_path)

    def fake_choose(prompt="", preferred=None, **kw):
        seen_kw.append(kw)
        return RouteDecision(preferred or "agy-claude", "t", (), task_tier="routine")

    def fake_once(agent, prompt, **_kw):
        prompts.append(prompt)
        spec = outcomes.pop(0) if outcomes else {}
        res = AgentResult(stdout="ok", stderr="", exit_code=spec.get("exit", 0), diff="", agent_name=agent,
                          conversation_id="conv-1", tokens=spec.get("tokens", 1000))
        verdict = VerificationReport(status=spec.get("verdict", "verified"))
        return TurnOutcome("t", res, verdict, tmp_path / "raw", "done")

    monkeypatch.setattr(eng, "choose_agent", fake_choose)
    monkeypatch.setattr(eng, "execute_once", fake_once)
    monkeypatch.setattr("shutil.which", lambda _: None)
    return eng


def test_chat_turns_feed_the_router_and_corrections_count_as_failures(tmp_path: Path, monkeypatch) -> None:
    seen_kw: list[dict] = []
    prompts: list[str] = []
    eng = _turn_engine(tmp_path, monkeypatch, [{}, {}, {"verdict": "rejected"}], seen_kw, prompts)
    st = eng.store.load_state()
    work = tmp_path / "proj"
    work.mkdir()
    eng.execute_chat_turn("add a flag to cli.py", work, "c1", st)
    arm = eng.router.arms["routine|agy-claude"]
    assert (arm.alpha, arm.beta) == (2.0, 1.0)
    # second turn: the stateful lane holding the conversation is offered as sticky
    eng.execute_chat_turn("that's wrong, the flag must be --dry-run", work, "c1", st)
    assert seen_kw[-1]["sticky_lane"] == "agy-claude"
    arm = eng.router.arms["routine|agy-claude"]
    assert arm.beta > 1.5  # the first turn was re-counted as a failure
    eng.execute_chat_turn("now update the README", work, "c1", st)
    assert eng.router.arms["routine|agy-claude"].beta > arm.beta - 0.1
    on_disk = LearnedRouter(eng.cfg.router_file)
    assert "routine|agy-claude" in on_disk.arms


def test_order_mode_learns_nothing(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_ROUTER", "order")
    eng = _turn_engine(tmp_path, monkeypatch, [{}], [], [])
    eng.execute_chat_turn("add a flag to cli.py", tmp_path, "c1", eng.store.load_state())
    assert eng.router.arms == {}


def test_failed_project_check_is_a_failure(tmp_path: Path) -> None:
    eng = _engine(tmp_path)
    res = AgentResult(stdout="", stderr="", exit_code=0, diff="", agent_name="claude", tokens=10)
    out = TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path, "",
                      check=CheckResult(cmd="pytest", exit_code=1, seconds=1.0, tail="1 failed"))
    eng._learn_from_turn(RouteDecision("claude", "t", (), task_tier="complex"), "claude", None, out, "p", "k")
    assert eng.router.arms["complex|claude"].beta == 2.0


# ── GitHub context ──────────────────────────────────────────────────────────


def _fake_repo(root: Path, url: str = "git@github.com:Thundercok/agent-p.git", branch: str = "main") -> Path:
    git = root / ".git"
    git.mkdir(parents=True)
    (git / "config").write_text(
        '[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://example.com/x.git\n'
        f'[remote "origin"]\n\turl = {url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n',
        encoding="utf-8",
    )
    (git / "HEAD").write_text(f"ref: refs/heads/{branch}\n", encoding="utf-8")
    wf = root / ".github" / "workflows"
    wf.mkdir(parents=True)
    (wf / "ci.yml").write_text("on: push\n", encoding="utf-8")
    return root


@pytest.mark.parametrize("url,expected", [
    ("git@github.com:Thundercok/agent-p.git", ("Thundercok", "agent-p")),
    ("https://github.com/Thundercok/agent-p", ("Thundercok", "agent-p")),
    ("https://x-access-token@github.com/o/r.name.git/", ("o", "r.name")),
    ("ssh://git@github.com/o/r", ("o", "r")),
    ("https://gitlab.com/o/r.git", None),
])
def test_parse_remote_url(url: str, expected) -> None:
    assert github_ctx.parse_remote_url(url) == expected


def test_detect_repo_reads_git_files_including_worktrees(tmp_path: Path) -> None:
    root = _fake_repo(tmp_path / "rat")
    (root / "src").mkdir()
    repo = github_ctx.detect_repo(root / "src")
    assert repo is not None and repo.slug == "Thundercok/agent-p" and repo.branch == "main"
    assert repo.workflows == ("ci.yml",) and repo.root == root.resolve()
    # linked worktree: `.git` is a file; config lives in the main git dir
    wt_git = root / ".git" / "worktrees" / "wt"
    wt_git.mkdir(parents=True)
    (wt_git / "HEAD").write_text("ref: refs/heads/feature\n", encoding="utf-8")
    (wt_git / "commondir").write_text("../..\n", encoding="utf-8")
    wt = tmp_path / "wt"
    wt.mkdir()
    (wt / ".git").write_text(f"gitdir: {wt_git}\n", encoding="utf-8")
    wt_repo = github_ctx.detect_repo(wt)
    assert wt_repo is not None and wt_repo.slug == "Thundercok/agent-p" and wt_repo.branch == "feature"
    other = _fake_repo(tmp_path / "gl", url="https://gitlab.com/o/r.git")
    assert github_ctx.detect_repo(other) is None
    assert github_ctx.detect_repo(tmp_path / "nowhere") is None


def test_prompt_cues() -> None:
    assert github_ctx.wants_github("open a PR for this")
    assert github_ctx.wants_github("look at issue #12")
    assert not github_ctx.wants_github("rename the variable in io.py")
    assert github_ctx.wants_ci_log("why is CI red?")
    assert github_ctx.wants_ci_log("the build workflow failed")
    assert not github_ctx.wants_ci_log("add a CI job for lint")
    assert not github_ctx.wants_ci_log("refactor the action handler, why does it error")
    assert not github_ctx.wants_ci_log("check why the parser errors")


class _Runner:
    def __init__(self, runs: list[dict], log: str = "", fail: bool = False) -> None:
        self.runs, self.log, self.fail, self.calls = runs, log, fail, []

    def __call__(self, cmd, **_kw):
        self.calls.append(cmd)
        if self.fail:
            raise subprocess.TimeoutExpired(cmd, 15)
        out = json.dumps(self.runs) if cmd[1:3] == ["run", "list"] else self.log
        return subprocess.CompletedProcess(cmd, 0, out, "")


def test_ci_block_attaches_failing_log_only_for_failed_runs(tmp_path: Path) -> None:
    repo = github_ctx.detect_repo(_fake_repo(tmp_path / "r"))
    ok = _Runner([{"databaseId": 9, "status": "completed", "conclusion": "success", "workflowName": "CI", "headSha": "abcdef123"}])
    block = github_ctx.ci_block(repo, runner=ok)
    assert block.startswith("[CI] latest run on main: CI #9 (abcdef1) completed/success")
    assert len(ok.calls) == 1 and ok.calls[0][3:5] == ["--branch", "main"]
    log = "\n".join(f"test\tstep\tline {i} ok" for i in range(400)) + "\ntest\tstep\tFAILED tests/test_x.py::test_y - assert 3 == 1"
    bad = _Runner([{"databaseId": 10, "status": "completed", "conclusion": "failure", "workflowName": "CI", "headSha": "1234567"}], log)
    block = github_ctx.ci_block(repo, runner=bad, max_chars=1500)
    assert "completed/failure" in block and "assert 3 == 1" in block
    assert bad.calls[1] == ["gh", "run", "view", "10", "--log-failed"]
    assert len(block) < 2200
    assert github_ctx.ci_block(repo, runner=_Runner([], fail=True)) == ""


def test_turn_block_is_empty_unless_the_prompt_is_about_github(tmp_path: Path, monkeypatch) -> None:
    root = _fake_repo(tmp_path / "r")
    runner = _Runner([{"databaseId": 1, "status": "completed", "conclusion": "success"}])
    assert github_ctx.turn_block(root, "rename foo to bar in io.py", runner=runner) == ""
    block = github_ctx.turn_block(root, "draft the PR description", runner=runner)
    assert block.startswith("[GITHUB] Thundercok/agent-p · branch main · workflows: ci.yml")
    assert runner.calls == []  # no CI fetch unless asked about a failing run
    assert "[CI]" in github_ctx.turn_block(root, "why did CI fail?", runner=runner)
    monkeypatch.setenv("RAT_GITHUB", "0")
    assert github_ctx.turn_block(root, "why did CI fail?", runner=runner) == ""


def test_github_workspace_lists_catalogued_projects(tmp_path: Path) -> None:
    ws = tmp_path / "github"
    (ws / "rat").mkdir(parents=True)
    (ws / "vrptw").mkdir()
    (ws / "old").mkdir()
    (ws / "projects.json").write_text(json.dumps({"root_directory": str(ws), "projects": [
        {"id": "rat", "path": "rat", "status": "live"},
        {"id": "vrptw", "path": "vrptw", "status": "live"},
        {"id": "old", "path": "old", "status": "archived"},
    ]}), encoding="utf-8")
    assert github_ctx.is_github_workspace(ws)
    assert [p for p, _ in github_ctx.workspace_projects(ws)] == ["rat", "vrptw"]
    block = github_ctx.turn_block(ws, "which projects have no tests?")
    assert "[WORKSPACE github] live projects: rat, vrptw" in block
    assert github_ctx.turn_block(ws, "compare vrptw with rat") != ""
    assert github_ctx.turn_block(ws, "what time is it") == ""
    # a folder named github without a catalog: its git subfolders
    bare = tmp_path / "x" / "GitHub"
    _fake_repo(bare / "one")
    (bare / "notes").mkdir()
    assert [p for p, _ in github_ctx.workspace_projects(bare)] == ["one"]


def test_engine_adds_github_block_only_to_github_prompts(tmp_path: Path, monkeypatch) -> None:
    prompts: list[str] = []
    eng = _turn_engine(tmp_path, monkeypatch, [], [], prompts)
    root = _fake_repo(tmp_path / "proj")
    st = eng.store.load_state()
    eng.execute_chat_turn("rename foo in io.py", root, "c1", st)
    assert "[GITHUB]" not in prompts[-1]
    eng.execute_chat_turn("write the PR description", root, "c1", st)
    assert "[GITHUB] Thundercok/agent-p · branch main" in prompts[-1]


def test_turn_cap_stop_teaches_the_router_nothing(tmp_path: Path) -> None:
    """RAT's own budget stopped the run (exit -9): not evidence that the lane fails."""
    eng = _engine(tmp_path)
    res = AgentResult(stdout="", stderr="", exit_code=-9, diff="", agent_name="claude", tokens=30_000,
                      stopped_reason="turn_cap", stopped_detail="turn token cap 120,000 reached")
    out = TurnOutcome("t", res, VerificationReport(status="rejected", exit_code=-9), tmp_path, "")
    eng._learn_from_turn(RouteDecision("claude", "t", (), task_tier="routine"), "claude", None, out, "p", "k")
    assert "routine|claude" not in eng.router.arms


@pytest.mark.parametrize("exit_code, taught", [(0, False), (1, True)])
def test_a_changed_turn_without_a_check_teaches_only_when_it_crashed(tmp_path: Path, exit_code, taught) -> None:
    eng = _engine(tmp_path)
    res = AgentResult(stdout="", stderr="", exit_code=exit_code, diff="+x", agent_name="claude", tokens=30_000)
    out = TurnOutcome("t", res, VerificationReport(status="low"), tmp_path, "", changed=True, check_note="none")
    eng._learn_from_turn(RouteDecision("claude", "t", (), task_tier="routine"), "claude", None, out, "p", "k")
    assert ("routine|claude" in eng.router.arms) is taught


# ── routing.jsonl: what the project check said about a turn ─────────────────


def _checked_turn(tmp_path: Path, monkeypatch, checks: list[int | None], other: str = "claude") -> list[dict]:
    """The routing rows of one turn whose attempts end with these exit codes of the project check (None: no check)."""
    from rat.routing_log import read_routing

    monkeypatch.setenv("RAT_LADDER", "off")
    eng = _turn_engine(tmp_path, monkeypatch, [], [], [])
    monkeypatch.setattr(eng, "_escalation_lane", lambda tried: other)

    def verify(_store, _workdir, outcome, *_a, **_kw):
        code = checks.pop(0)
        if code is None:
            return replace(outcome, changed=True, check_note="none")
        return replace(outcome, changed=True, check=CheckResult("pytest", code, 1.0, "1 failed" if code else "1 passed"))

    monkeypatch.setattr("rat.engine.verify_outcome", verify)
    work = tmp_path / "proj"
    work.mkdir()
    out = eng.execute_chat_turn("add a flag to cli.py", work, "c1", eng.store.load_state())
    assert not checks and out.route_row is None  # it is in the log now, not in the saved turn
    return read_routing(eng.cfg.routing_file)


def test_a_checked_turn_writes_a_label(tmp_path: Path, monkeypatch) -> None:
    from rat.routing_log import check_label

    [row] = _checked_turn(tmp_path, monkeypatch, [0])
    assert (row["final_agent"], row["end"], check_label(row)) == ("agy-claude", "passed", True)


def test_a_fix_by_the_same_lane_is_one_label(tmp_path: Path, monkeypatch) -> None:
    rows = _checked_turn(tmp_path, monkeypatch, [1, 0])
    assert [r["end"] for r in rows] == ["", "passed"]


def test_a_lane_gets_no_credit_for_another_lanes_fix(tmp_path: Path, monkeypatch) -> None:
    from rat.routing_log import lane_labels

    rows = _checked_turn(tmp_path, monkeypatch, [1, 1, 0])
    assert [(r["final_agent"], r["end"]) for r in rows] == [("agy-claude", ""), ("agy-claude", "failed"), ("claude", "passed")]
    assert lane_labels(rows) == {"agy-claude": (0, 1), "claude": (1, 0)}


def test_not_checked_and_cancelled_are_no_label(tmp_path: Path, monkeypatch) -> None:
    from rat.routing_log import check_label

    [row] = _checked_turn(tmp_path, monkeypatch, [None])
    assert row["end"] == "not checked" and check_label(row) is None
    assert [check_label({"end": e}) for e in ("cancelled", "answered", "stopped", "")] == [None] * 4
    assert [check_label({"end": e}) for e in ("passed", "proven", "failed")] == [True, True, False]


def test_old_rows_without_end_still_load(tmp_path: Path) -> None:
    from rat.routing_log import check_label, lane_labels, read_routing

    log = tmp_path / "routing.jsonl"
    log.write_text('{"final_agent": "claude", "triaged_local": false, "escalated": false, "label": ""}\n')
    [row] = read_routing(log)
    assert check_label(row) is None and lane_labels([row]) == {}


def test_a_turn_that_crashes_still_leaves_its_rows(tmp_path: Path, monkeypatch) -> None:
    from rat.routing_log import read_routing

    monkeypatch.setenv("RAT_LADDER", "off")
    eng = _turn_engine(tmp_path, monkeypatch, [], [], [])
    monkeypatch.setattr("rat.turn_flow.next_edge", lambda *a, **k: 1 / 0)
    with pytest.raises(ZeroDivisionError):
        eng.execute_chat_turn("add a flag", tmp_path, "c1", eng.store.load_state())
    assert [r["end"] for r in read_routing(eng.cfg.routing_file)] == [""]


def test_the_report_prints_labels_per_lane(tmp_path: Path) -> None:
    rows = [{"final_agent": lane, "end": end, "triaged_local": False, "escalated": False, "label": ""}
            for lane, end in (("claude", "passed"), ("claude", "proven"), ("claude", "failed"), ("agy-claude", "answered"))]
    (tmp_path / "routing.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
    root = Path(__file__).resolve().parents[1]
    out = subprocess.run([sys.executable, "tools/routing_report.py"], cwd=root, capture_output=True, text=True,
                         env={**os.environ, "RAT_STATE_DIR": str(tmp_path)}).stdout
    assert re.search(r"claude\s+2 passed or proven\s+1 failed", out) and "agy-claude" not in out
