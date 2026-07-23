"""/correct: what the user corrects once becomes a rule that code checks on every later turn."""
from __future__ import annotations

from pathlib import Path

from rat.commands.registry import command
from rat.commands.types import CommandContext, CommandResult
from rat.graph import _json_objects
from rat.rules import (
    Rule,
    RulesError,
    hits_in_diff,
    hits_in_project,
    load_rules,
    project_prefix,
    rule_errors,
    save_rules,
)
from rat.style import C_ACCENT, C_MUTED, C_OK, C_TEXT, C_WARN, RESET
from rat.turn_budget import FIX_DIFF_CAP

_FIELDS = ("kind", "files", "match", "message")
_SHOWN = 5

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
    from rat.tree import HAIKU

    if any(r.name == "claude" and r.available for r in engine.probe_runtimes()):
        return "claude", HAIKU
    return engine.choose_agent("").agent, None


def propose_rule(engine, workdir: Path, diff: str, correction: str) -> tuple[Rule | None, str]:
    """One model call. The rule, or None and why there is none; a rule comes back only if it hits `diff`."""
    try:
        lane, model = _lane(engine)
        out = engine.execute_once(lane, _ASK.format(correction=correction, diff=diff[:FIX_DIFF_CAP]), workdir,
                                  use_worktree=False, mode="plan", model=model)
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


def _row(rule: Rule) -> str:
    return f"{C_TEXT}{rule.message}{RESET}  {C_MUTED}{rule.kind} {rule.match} in {rule.files}{RESET}"


def _show_hits(title: str, hits: list[str]) -> None:
    print(f"  {C_ACCENT}{title}: {len(hits)}{RESET}")
    for hit in hits[:_SHOWN]:
        print(f"    {C_MUTED}{hit}{RESET}")


def _remove(rules: list[Rule], number: str, cwd: Path) -> None:
    if not number.isdigit() or not 1 <= int(number) <= len(rules):
        print(f"{C_WARN}  " + (f"give a number from 1 to {len(rules)}" if rules else "no rules to remove") + RESET)
        return
    gone = rules.pop(int(number) - 1)
    save_rules(cwd, rules)
    print(f"{C_OK}  removed:{RESET} {_row(gone)}")


@command("/correct", args=("/correct",))
def _cmd_correct(line: str, ctx: CommandContext) -> CommandResult | None:
    text = line[len("/correct"):].strip()
    if not text:
        print(f"{C_WARN}  usage: /correct <what was wrong> · list · rm N{RESET}")
        return CommandResult()
    try:
        rules = load_rules(ctx.cwd)
    except RulesError as exc:
        print(f"{C_WARN}  {exc}{RESET}")
        return CommandResult()
    words = text.split()
    if words == ["list"]:
        for n, rule in enumerate(rules, 1):
            print(f"  {n}  {_row(rule)}")
        if not rules:
            print(f"{C_MUTED}  no rules yet · /correct <what was wrong> makes one{RESET}")
        return CommandResult()
    if words[0] == "rm" and len(words) == 2:
        _remove(rules, words[1], ctx.cwd)
        return CommandResult()
    diff = next((t.change for t in reversed(ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id)) if t.change.strip()), "")
    if not diff:
        print(f"{C_WARN}  no turn in this chat changed files, so there is nothing to correct{RESET}")
        return CommandResult()
    print(f"{C_MUTED}  one short call to write the rule…{RESET}")
    rule, why = propose_rule(ctx.engine, ctx.cwd, diff, text)
    if rule is None:
        print(f"{C_WARN}  {why}{RESET}")
        return CommandResult()
    print(f"  {_row(rule)}")
    _show_hits("in the last change", hits_in_diff([rule], diff, project_prefix(ctx.cwd)))
    _show_hits("in the project now", hits_in_project(rule, ctx.cwd))
    if input("  Keep this rule? [y/N] ").strip().lower() != "y":
        print(f"{C_MUTED}  not kept{RESET}")
        return CommandResult()
    save_rules(ctx.cwd, [*rules, rule])
    print(f"{C_OK}  kept{RESET} {C_MUTED}in .rat/rules.json · checked on every later turn{RESET}")
    return CommandResult()
