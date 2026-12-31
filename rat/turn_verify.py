"""After the agent runs: the turn's own diff, the project check RAT runs itself, and the hooks."""
from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path

from rat.check_finder import runnable_check, scoped_check_cmd
from rat.docx_check import changed_docx_files, check_docx_files
from rat.hooks import run_hooks
from rat.outcomes import OLD_RED, TurnOutcome
from rat.proof import check_old_code
from rat.rules import RulesError, hits_in_diff, load_rules, project_prefix
from rat.store import WorkspaceStore
from rat.verifier import CheckResult, apply_check, count_whole_turn, failing_name, run_check, telling_line
from rat.worktree import diff_between, repo_toplevel, snapshot_tree

SLOW_CHECK_SECONDS = 120.0  # a check that took longer in each of its last five runs is not run after every turn
OLD_CODE_SECONDS = 30.0  # a red check is tried on the turn's start too, unless it takes longer


def _old_failure(store: WorkspaceStore, workdir: Path, start: str, check: CheckResult,
                 cancel_event: threading.Event | None, limit: float = OLD_CODE_SECONDS) -> str:
    """A test that `check` found red now and at the turn's start alike; "" when the turn may have broken something.
    The turn's start is tried only for a check that took up to `limit` seconds."""
    before = store.check_on_tree(workdir, check.cmd, start)
    if before is None and check.seconds <= limit:
        old = check_old_code(workdir, start, check.cmd, 2 * limit, cancel_event=cancel_event)
        if old is not None:
            store.save_start_check(workdir, old, start)
            before = store.check_on_tree(workdir, check.cmd, start)
    if before is None or before["exit_code"] == 0:
        return ""
    then, now = set(before["failing"]), check.failing_tests
    if now:
        return failing_name(min(now)) if now <= then else ""
    # No test is named. In the same folder the same last line will do; a clean copy may fail for a reason of its own.
    # The script runner's own exit message is the same for every failure: alone it says nothing.
    line = telling_line(check.tail)
    if then or before["in_copy"] or telling_line(before["tail"]) != line or (check.last_line and not line):
        return ""
    return line or check.cmd


def _cannot_run(check: CheckResult) -> bool:
    """The check's own tools are missing (nothing was installed here): that says nothing about the change."""
    return check.exit_code in (126, 127) or "No module named pytest" in check.tail


def _project_check(store: WorkspaceStore, workdir: Path, run_dir: Path, timeout: float,
                   cancel_event: threading.Event | None, on_node: Callable[[str], None] | None,
                   start: str = "", now: str = "", diff: str = "",
                   docx_files: list[str] | None = None) -> tuple[CheckResult | None, str]:
    """The project check's result, or None and why there is none. A project that never chose a check gets the one
    RAT finds in it, from its first changed turn on (`/check off` stops that). `now` is the snapshot of the files it
    judges; with `start`, the turn's first snapshot, a failure that was there before the turn is no result."""
    if store.check_is_off(workdir):
        return None, "off"
    docx_res = check_docx_files(run_dir, docx_files or ())
    if docx_res is not None and not docx_res.passed:
        return docx_res, ""
    cmd = store.get_check_cmd(workdir)
    found = not cmd
    if not cmd:
        cmd = runnable_check(workdir)
        if not cmd:
            return (docx_res, "") if docx_res is not None else (None, "none")
    run_cmd, is_scoped = scoped_check_cmd(cmd, run_dir, diff)
    if is_scoped and not run_cmd:
        return (docx_res, "") if docx_res is not None else (None, "docs only")
    last = store.load_last_check(workdir) or {}
    if last.get("cmd") != cmd:
        last = {}
    seconds, hung = float(last.get("seconds") or 0), bool(last.get("hang"))
    if not is_scoped and min(last.get("recent") or [seconds]) > SLOW_CHECK_SECONDS and not hung:
        return (docx_res, "") if docx_res is not None else (None, f"slow {seconds:.0f}")
    if on_node is not None:
        on_node("check")
    check = run_check(run_cmd, run_dir, timeout=timeout, cancel_event=cancel_event)
    if cancel_event is not None and cancel_event.is_set():
        return None, "cancelled"
    if (found or run_dir != workdir) and _cannot_run(check):
        return None, f"the check cannot run here: {check.last_line[:80]}"
    if found:
        store.set_check_cmd(workdir, cmd)
    if is_scoped:
        if start and not check.passed and not check.timed_out:
            old = _old_failure(store, workdir, start, check, cancel_event, OLD_CODE_SECONDS)
            if cancel_event is not None and cancel_event.is_set():
                return None, "cancelled"
            if old:
                return None, f"{OLD_RED}: {old}"
        return check, ""
    after = (snapshot_tree(workdir) or "") if now and run_dir == workdir else ""
    # A found check's first run may be a cold build: it does not count as a slow check yet.
    cold = found and check.seconds > SLOW_CHECK_SECONDS
    hangs = False if cold else store.save_last_check(workdir, check, now, after)
    if check.timed_out and not hangs:  # it may just be slow: that says nothing about the change
        return None, f"slow {check.seconds:.0f}"
    if start and not check.passed and not check.timed_out:
        old = _old_failure(store, workdir, start, check, cancel_event, SLOW_CHECK_SECONDS if found else OLD_CODE_SECONDS)
        if cancel_event is not None and cancel_event.is_set():
            return None, "cancelled"
        if old:
            return None, f"{OLD_RED}: {old}"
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
    repairs: bool = False,
    docx_before: dict[str, tuple[int, int]] | None = None,
) -> TurnOutcome:
    """Replace the diff with what this attempt changed, judge the rules, run the project check, then the hooks; returns the updated outcome.

    `turn_start` is the snapshot from before the turn's first attempt: with it the check runs when the whole turn
    changed something, also when this attempt did not. `repairs`: the user wants the check itself repaired, so a failure
    from before the turn counts too."""
    # Task-scoped diff: only what this turn changed, so /undo never touches earlier edits.
    # In worktree mode the agent edits the worktree and the main tree doesn't change, so a main-tree diff came
    # back empty and replaced the agent's diff: /apply then had nothing to apply and the worktree was orphaned.
    snapshot_after = snapshot_tree(workdir) if (snapshot_before is not None and outcome.worktree_path is None) else None
    if snapshot_before and snapshot_after:
        turn_diff = diff_between(workdir, snapshot_before, snapshot_after)
        outcome = replace(outcome, result=replace(outcome.result, diff=turn_diff))
        if turn_start and turn_start != snapshot_before:
            whole = diff_between(workdir, turn_start, snapshot_after)
            outcome = replace(outcome, turn_diff=whole, verdict=count_whole_turn(outcome.verdict, whole))

    # Project check: rat runs it itself, so "done" rests on evidence it produced, not the agent's word.
    hook_dir = _worktree_dir(workdir, outcome.worktree_path) if outcome.worktree_path else workdir
    whole_diff = outcome.turn_diff if outcome.turn_diff is not None else outcome.result.diff
    docx_touched = changed_docx_files(hook_dir, whole_diff, docx_before if hook_dir == workdir else None)
    changed = bool(outcome.result.diff.strip()) or outcome.worktree_path is not None or bool(docx_touched)
    if not changed and turn_start and snapshot_after:
        changed = turn_start != snapshot_after
    outcome = replace(outcome, changed=changed, start_tree=snapshot_before or "")
    if not cancelled and changed and outcome.result.exit_code == 0:
        check, note = (None, "not a build turn")
        if mode == "build":
            outcome = _judge_rules(workdir, outcome)
        if outcome.rule_hits or outcome.rules_error:
            note = ""  # a broken rule comes first: the check is not worth its time yet
        elif mode == "build":
            check, note = _project_check(
                store, workdir, hook_dir, timeout, cancel_event, on_node,
                "" if repairs else turn_start or snapshot_before or "", snapshot_after or "",
                diff=whole_diff, docx_files=docx_touched,
            )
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
