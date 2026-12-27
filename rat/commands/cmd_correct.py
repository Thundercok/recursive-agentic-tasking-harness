"""/correct: what the user corrects once becomes a rule that code checks on every later turn."""
from __future__ import annotations

from pathlib import Path

from rat.commands.registry import command
from rat.commands.types import CommandContext, CommandResult
from rat.rule_maker import propose_rule
from rat.rules import (
    Rule,
    RulesError,
    add_rule,
    hits_in_diff,
    hits_in_project,
    load_rules,
    project_prefix,
    remove_rule,
)
from rat.style import C_ACCENT, C_MUTED, C_OK, C_TEXT, C_WARN, RESET

_SHOWN = 5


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
    gone = rules[int(number) - 1]
    try:
        removed = remove_rule(cwd, gone)
    except (RulesError, OSError) as exc:
        print(f"{C_WARN}  rule not removed: {exc}{RESET}")
        return
    if not removed:
        print(f"{C_WARN}  that rule is gone already{RESET}")
        return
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
    try:
        add_rule(ctx.cwd, rule)
    except (RulesError, OSError) as exc:
        print(f"{C_WARN}  rule not saved: {exc}{RESET}")
        return CommandResult()
    print(f"{C_OK}  kept{RESET} {C_MUTED}in .rat/rules.json · checked on every later turn{RESET}")
    return CommandResult()
