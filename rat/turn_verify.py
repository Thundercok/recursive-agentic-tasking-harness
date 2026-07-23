"""After the agent runs: the turn's own diff, the project check RAT runs itself, and the hooks."""
from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path

from rat.hooks import run_hooks
from rat.outcomes import TurnOutcome
from rat.rules import RulesError, hits_in_diff, load_rules, project_prefix
from rat.store import WorkspaceStore
from rat.verifier import CheckResult, apply_check, run_check
from rat.worktree import diff_between, repo_toplevel, snapshot_tree

SLOW_CHECK_SECONDS = 120.0  # a check that took longer is not run after every turn


def _project_check(store: WorkspaceStore, workdir: Path, run_dir: Path, timeout: float,
                   cancel_event: threading.Event | None, on_node: Callable[[str], None] | None) -> tuple[CheckResult | None, str]:
    """The project check's result, or None and why there is none."""
    cmd = store.get_check_cmd(workdir)
    if not cmd:
        return None, "off" if store.check_is_off(workdir) else "none"
    last = store.load_last_check(workdir) or {}
    if last.get("cmd") != cmd:
        last = {}
    seconds, hung = float(last.get("seconds") or 0), bool(last.get("hang"))
    if seconds > SLOW_CHECK_SECONDS and not hung:
        return None, f"slow {seconds:.0f}"
    if on_node is not None:
        on_node("check")
    check = run_check(cmd, run_dir, timeout=timeout, cancel_event=cancel_event)
    if cancel_event is not None and cancel_event.is_set():
        return None, "cancelled"
    hangs = store.save_last_check(workdir, check)
    if check.timed_out and not hangs:  # it may just be slow: that says nothing about the change
        return None, f"slow {check.seconds:.0f}"
    return check, ""


def _judge_rules(workdir: Path, outcome: TurnOutcome) -> TurnOutcome:
    """The project's rules on everything the turn added, not only on this attempt's lines."""
    try:
        rules = load_rules(workdir)
    except RulesError as exc:
        return replace(outcome, rules_error=str(exc), verdict=replace(outcome.verdict, status="rejected"))
    if not rules:
        return outcome
    diff = outcome.result.diff if outcome.turn_diff is None else outcome.turn_diff
    hits = tuple(hits_in_diff(rules, diff, project_prefix(workdir)))
    return replace(outcome, rule_hits=hits, verdict=replace(outcome.verdict, status="rejected")) if hits else outcome


def verify_outcome(
    store: WorkspaceStore,
    workdir: Path,
    outcome: TurnOutcome,
    agent: str,
    mode: str,
    snapshot_before: str | None,
    *,
    cancelled: bool,
    timeout: float,
    turn_start: str | None = None,
    cancel_event: threading.Event | None = None,
    on_node: Callable[[str], None] | None = None,
) -> TurnOutcome:
    """Replace the diff with what this attempt changed, judge the rules, run the project check, then the hooks; returns the updated outcome.

    `turn_start` is the snapshot from before the turn's first attempt: with it the check runs when the whole turn
    changed something, also when this attempt did not."""
    # Task-scoped diff: only what this turn changed, so /undo never touches earlier edits.
    # In worktree mode the agent edits the worktree and the main tree doesn't change, so a main-tree diff came
    # back empty and replaced the agent's diff: /apply then had nothing to apply and the worktree was orphaned.
    snapshot_after = snapshot_tree(workdir) if (snapshot_before is not None and outcome.worktree_path is None) else None
    if snapshot_before and snapshot_after:
        turn_diff = diff_between(workdir, snapshot_before, snapshot_after)
        outcome = replace(outcome, result=replace(outcome.result, diff=turn_diff))
        if turn_start and turn_start != snapshot_before:
            outcome = replace(outcome, turn_diff=diff_between(workdir, turn_start, snapshot_after))

    # Project check: rat runs it itself, so "done" rests on evidence it produced, not the agent's word.
    changed = bool(outcome.result.diff.strip()) or outcome.worktree_path is not None
    if not changed and turn_start and snapshot_after:
        changed = turn_start != snapshot_after
    outcome = replace(outcome, changed=changed, start_tree=snapshot_before or "")
    hook_dir = _worktree_dir(workdir, outcome.worktree_path) if outcome.worktree_path else workdir
    if not cancelled and changed and outcome.result.exit_code == 0:
        check, note = (None, "not a build turn")
        if mode == "build":
            outcome = _judge_rules(workdir, outcome)
        if outcome.rule_hits or outcome.rules_error:
            note = ""  # a broken rule comes first: the check is not worth its time yet
        elif mode == "build":
            check, note = _project_check(store, workdir, hook_dir, timeout, cancel_event, on_node)
        outcome = replace(outcome, check=check, check_note=note)
        if check is not None:
            outcome = replace(outcome, verdict=apply_check(outcome.verdict, check))
        cancelled = note == "cancelled"

    if not cancelled:
        hook_env = {"RAT_AGENT": agent, "RAT_VERDICT": outcome.verdict.status}
        if outcome.result.exit_code == 0:
            tc_res = run_hooks(
                "on_turn_complete", workdir, changed=changed, mode=mode, extra_env=hook_env, cwd=hook_dir,
            )
            failed_tc = [h for h in tc_res if not h.passed]
            if failed_tc:
                claims = [
                    *outcome.verdict.unsupported_claims,
                    *(f"hook `{h.name}` failed (exit {h.exit_code}): {h.last_line}" for h in failed_tc),
                ]
                outcome = replace(outcome, hook_failed=True,
                                  verdict=replace(outcome.verdict, status="rejected", unsupported_claims=claims))
        if outcome.verdict.status in ("low", "rejected"):
            hook_env["RAT_VERDICT"] = outcome.verdict.status
            run_hooks("on_verify_fail", workdir, changed=changed, mode=mode, extra_env=hook_env, cwd=hook_dir)
    if outcome.check_note and outcome.verdict.status == "verified":
        outcome = replace(outcome, verdict=replace(outcome.verdict, status="low"))  # nothing checked the change
    return outcome


def _worktree_dir(workdir: Path, worktree: Path) -> Path:
    """The worktree's copy of `workdir`: the same subfolder when RAT runs below the repo root."""
    top = repo_toplevel(workdir)
    if top is None:
        return worktree
    try:
        rel = workdir.resolve().relative_to(top.resolve())
    except ValueError:
        return worktree
    sub = worktree / rel
    return sub if sub.is_dir() else worktree
