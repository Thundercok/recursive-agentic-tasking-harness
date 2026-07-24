"""Makes a project rule out of a correction, with one cheap model call whose answer code checks."""
from __future__ import annotations

from pathlib import Path

from rat.graph import _json_objects
from rat.lanes import HAIKU
from rat.rules import Rule, hits_in_diff, hits_in_project, load_rules, project_prefix, rule_errors, takes_back
from rat.turn_budget import FIX_DIFF_CAP

_FIELDS = ("kind", "files", "match", "message")

_ASK = """A user corrected a change to their project. Write one rule that a program can check on the added lines of later changes.
Do not read files or use tools. Answer with one JSON object and nothing else:
{{"kind": "pattern", "files": "<glob, like src/**/*.py>", "match": "<Python regex for one added line>", "message": "<what to do instead, short>"}}
or, for a module that must not be imported, "kind": "import" with the module's name as "match".
The rule must match a line that this change added. If no such rule can say it, answer {{"cannot": "<why, short>"}}.

Correction: {correction}

The change:
```diff
{diff}
```"""


def _lane(engine) -> tuple[str, str | None]:
    if any(r.name == "claude" and r.available for r in engine.probe_runtimes()):
        return "claude", HAIKU
    return engine.choose_agent("").agent, None


def propose_rule(engine, workdir: Path, diff: str, correction: str, cancel_event=None) -> tuple[Rule | None, str]:
    """One model call. The rule, or None and why there is none; a rule comes back only if it hits `diff`."""
    stop = {} if cancel_event is None else {"cancel_event": cancel_event}
    try:
        lane, model = _lane(engine)
        out = engine.execute_once(lane, _ASK.format(correction=correction, diff=diff[:FIX_DIFF_CAP]), workdir,
                                  use_worktree=False, mode="plan", model=model, **stop)
    except (RuntimeError, ValueError, OSError) as exc:
        return None, f"the call failed: {exc}"
    if out.result.exit_code != 0:
        return None, f"the call failed (exit {out.result.exit_code})"
    for obj in _json_objects(out.response_text):
        if obj.get("cannot"):
            return None, f"no rule can say this: {obj['cannot']}"
        if not all(isinstance(obj.get(k), str) for k in _FIELDS):
            continue
        rule = Rule(**{k: obj[k] for k in _FIELDS})
        if errors := rule_errors(rule):
            return None, f"the proposed rule cannot be used: {errors[0]}"
        if not hits_in_diff([rule], diff, project_prefix(workdir)):
            return None, f"the proposed rule does not match the change it should catch ({rule.match})"
        return rule, ""
    return None, "the answer held no rule"


def rule_from_turn(engine, workdir: Path, prompt: str, before: str, outcome, cancel_event=None) -> Rule | None:
    """The rule to offer after a turn whose `prompt` corrected the change `before`, or None. The model is asked only
    when the turn took back a line of `before`: a rule must hit that change and nothing in the project now."""
    now = outcome.result.diff if outcome.turn_diff is None else outcome.turn_diff
    if outcome.result.exit_code != 0 or outcome.worktree_path is not None:  # a worktree's fix is not in the project yet
        return None
    if not takes_back(before, now):
        return None
    rules = load_rules(workdir)
    rule, _why = propose_rule(engine, workdir, before, prompt, cancel_event=cancel_event)
    return None if rule is None or rule in rules or hits_in_project(rule, workdir) else rule
