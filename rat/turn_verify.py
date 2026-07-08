"""After the agent runs: the turn's own diff, the project check RAT runs itself, and the hooks."""
from __future__ import annotations

from dataclasses import replace
from pathlib import Path

from rat.hooks import run_hooks
from rat.outcomes import TurnOutcome
from rat.store import WorkspaceStore
from rat.verifier import apply_check, run_check
from rat.worktree import diff_between, snapshot_tree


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
    snapshot_after = snapshot_tree(workdir)
    if snapshot_before and snapshot_after:
        turn_diff = diff_between(workdir, snapshot_before, snapshot_after)
        outcome = replace(outcome, result=replace(outcome.result, diff=turn_diff))

    # Project check: rat runs it itself, so "done" rests on evidence it produced, not the agent's word.
    check_cmd = store.get_check_cmd(workdir)
    changed = bool(outcome.result.diff.strip()) or outcome.worktree_path is not None
    hook_dir = outcome.worktree_path or workdir
    if check_cmd and not cancelled and mode == "build" and changed and outcome.result.exit_code == 0:
        check = run_check(check_cmd, hook_dir, timeout=timeout)
        store.save_last_check(workdir, check)
        outcome = replace(outcome, verdict=apply_check(outcome.verdict, check), check=check)

    if not cancelled:
        hook_env = {"RAT_AGENT": agent, "RAT_VERDICT": outcome.verdict.status}
        if outcome.result.exit_code == 0:
            tc_res = run_hooks("on_turn_complete", hook_dir, changed=changed, mode=mode, extra_env=hook_env)
            failed_tc = [h for h in tc_res if not h.passed]
            if failed_tc:
                claims = [
                    *outcome.verdict.unsupported_claims,
                    *(f"hook `{h.name}` failed (exit {h.exit_code}): {h.last_line}" for h in failed_tc),
                ]
                outcome = replace(outcome, verdict=replace(outcome.verdict, status="rejected", unsupported_claims=claims))
        if outcome.verdict.status in ("low", "rejected"):
            hook_env["RAT_VERDICT"] = outcome.verdict.status
            run_hooks("on_verify_fail", hook_dir, changed=changed, mode=mode, extra_env=hook_env)
    return outcome
