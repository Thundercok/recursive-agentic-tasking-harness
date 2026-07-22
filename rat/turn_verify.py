"""After the agent runs: the turn's own diff, the project check RAT runs itself, and the hooks."""
from __future__ import annotations

from dataclasses import replace
from pathlib import Path

from rat.hooks import run_hooks
from rat.outcomes import TurnOutcome
from rat.store import WorkspaceStore
from rat.verifier import apply_check, run_check
from rat.worktree import diff_between, repo_toplevel, snapshot_tree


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
) -> TurnOutcome:
    """Replace the diff with what this turn changed, run the project check, then the hooks; returns the updated outcome."""
    # Task-scoped diff: only what this turn changed, so /undo never touches earlier edits.
    # In worktree mode the agent edits the worktree and the main tree doesn't change, so a main-tree diff came
    # back empty and replaced the agent's diff: /apply then had nothing to apply and the worktree was orphaned.
    snapshot_after = snapshot_tree(workdir) if (snapshot_before is not None and outcome.worktree_path is None) else None
    if snapshot_before and snapshot_after:
        turn_diff = diff_between(workdir, snapshot_before, snapshot_after)
        outcome = replace(outcome, result=replace(outcome.result, diff=turn_diff))

    # Project check: rat runs it itself, so "done" rests on evidence it produced, not the agent's word.
    check_cmd = store.get_check_cmd(workdir)
    changed = bool(outcome.result.diff.strip()) or outcome.worktree_path is not None
    hook_dir = _worktree_dir(workdir, outcome.worktree_path) if outcome.worktree_path else workdir
    if check_cmd and not cancelled and mode == "build" and changed and outcome.result.exit_code == 0:
        check = run_check(check_cmd, hook_dir, timeout=timeout)
        store.save_last_check(workdir, check)
        outcome = replace(outcome, verdict=apply_check(outcome.verdict, check), check=check)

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
                outcome = replace(outcome, verdict=replace(outcome.verdict, status="rejected", unsupported_claims=claims))
        if outcome.verdict.status in ("low", "rejected"):
            hook_env["RAT_VERDICT"] = outcome.verdict.status
            run_hooks("on_verify_fail", workdir, changed=changed, mode=mode, extra_env=hook_env, cwd=hook_dir)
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
