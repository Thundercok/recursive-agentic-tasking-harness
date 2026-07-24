"""Slash commands: diffs, edits, verification, retries and races."""
from __future__ import annotations

import re
import shutil
import subprocess
import time
from pathlib import Path

from rich.markdown import Markdown

from rat.commands.types import CommandContext, CommandResult
from rat.lanes import lane_name
from rat.ui.text import diff_stats
from rat.runtime import format_step_phrase
from rat.session import session_key
from rat.ui import _print_color_diff, render_markdown_ansi
from rat.ui.blocks import _fit_plain
from rat.worktree import git_toplevel, snapshot_tree, undo_patch
from rat.commands.registry import command
from rat.style import BOLD, C_ACCENT, C_ERROR, C_MUTED, C_OK, C_WARN, RESET


def clip_diff(diff: str, limit: int) -> str:
    """The first `limit` chars of a diff. When that cuts it, say so and name the files left out, so the model
    does not review or describe half a change as if it were all of it."""
    if len(diff) <= limit:
        return diff
    from rat.ui.text import _diff_changed_files

    shown = set(_diff_changed_files(diff[:limit]))
    left_out = [f for f in _diff_changed_files(diff) if f not in shown]
    note = f"\n[diff cut at {limit} of {len(diff)} chars"
    if left_out:
        more = f" and {len(left_out) - 20} more" if len(left_out) > 20 else ""
        note += "; files not shown: " + ", ".join(left_out[:20]) + more
    return diff[:limit] + note + "]"


@command("/verify", args=("/verify",))
def _cmd_verify(line: str, ctx: CommandContext) -> CommandResult | None:
    q = line[8:].strip()
    if not q:
        print(f"{C_WARN}  usage: /verify <question>{RESET}")
        return CommandResult()
    try:
        print(f"{C_MUTED}  · asking Ollama 3 times…{RESET}")
        best, ep_lbl, ep_note, _ = ctx.engine.execute_slsc_verify(q, ctx.cwd, k=3)
        if ep_lbl == "verified":
            print(f"  {C_OK}✓ answers agree{RESET} {C_MUTED}({ep_note} · no quota){RESET}")
        else:
            print(f"  {C_WARN}! answers disagree{RESET} {C_MUTED}({ep_note} · ask a cloud agent){RESET}")
        ctx.console.print(Markdown(best))
    except Exception as exc:
        print(f"{C_ERROR}  verify failed: {exc}{RESET}")
    return CommandResult()


@command("/diff", "/d")
def _cmd_diff(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
    diff_txt = turns[-1].change if (turns and turns[-1].change.strip()) else ""
    root = git_toplevel(ctx.cwd) if not diff_txt else None
    if root is not None:
        # Staged changes and new files too: plain `git diff` said "no diff" for a tree with only those
        diff_txt = review_diff(root)
    if diff_txt:
        _print_color_diff(diff_txt)
    else:
        print(f"{C_MUTED}  no diff in last turn or working tree{RESET}")
    return CommandResult()


@command("/open", "/o", args=("/open", "/o"))
def _cmd_open(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    from rat.commands.open_file import run_open

    last = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
    from rat.commands.helpers import typed_path

    target_arg = typed_path(line.partition(" ")[2])
    run_open(target_arg, last[-1].change if last else "", ctx.cwd)
    return CommandResult()


_WHY_REASONS = {
    "test_claim_contradicted": ("The agent said tests passed, but the test output shows failures.", "/check last runs the project check again."),
    "test_claim_no_evidence": ("The agent mentioned tests, but no test output was in the run.", "ask it to run them, or /check last."),
    "file_not_in_diff": ("The agent named a file it did not change in this turn's diff.", "/diff shows what really changed."),
    "number_not_in_raw_log": ("A number in the answer appears nowhere in the tool output.", "/replay shows the raw run."),
    "git_action_no_evidence": ("The agent claimed a git action with no matching git output.", "check git status / git log yourself."),
    "ci_claim_no_evidence": ("The agent claimed CI passed with no matching workflow output.", "check gh run list or your CI page."),
    "deploy_claim_no_evidence": ("The agent claimed a deploy or release with no matching output.", "verify the target environment before acting."),
}


@command("/skills", args=("/skills",))
def _cmd_skills(line: str, ctx: CommandContext) -> CommandResult:
    from rat.skills import clear_skills, delete_skill, load_skills, skills_path_for

    path = skills_path_for(ctx.cwd)
    _, _, rest = line.partition(" ")
    parts = rest.strip().split()
    sub = parts[0].lower() if parts else "list"
    arg = parts[1] if len(parts) > 1 else ""

    if sub == "clear":
        removed = clear_skills(path)
        print(f"{C_MUTED}  cleared {removed} learned skill(s){RESET}")
        return CommandResult()

    if sub in ("rm", "del", "delete"):
        if not arg:
            print(f"{C_WARN}  usage: /skills rm <N|id>{RESET}")
            return CommandResult()
        removed_skill = delete_skill(path, arg)
        if removed_skill is None:
            print(f"{C_WARN}  skill not found (or ambiguous id): {arg}{RESET}")
            return CommandResult()
        print(f"{C_MUTED}  deleted skill {removed_skill.skill_id}: {removed_skill.title}{RESET}")
        return CommandResult()

    skills = load_skills(path)
    if sub == "show":
        if not arg:
            print(f"{C_WARN}  usage: /skills show <N|id>{RESET}")
            return CommandResult()
        target = None
        if arg.isdigit():
            idx = int(arg) - 1
            if 0 <= idx < len(skills):
                target = skills[idx]
        else:
            exact = [s for s in skills if s.skill_id == arg]
            matches = exact or [s for s in skills if s.skill_id.startswith(arg)]
            if len(matches) == 1:
                target = matches[0]
        if target is None:
            print(f"{C_WARN}  skill not found (or ambiguous id): {arg}{RESET}")
            return CommandResult()
        print(f"\n  {C_WARN}{target.title}{RESET} {C_MUTED}({target.skill_id}, x{target.verified_count}){RESET}")
        if target.source_agent:
            print(f"{C_MUTED}  source: {target.source_agent} · updated: {target.updated_at}{RESET}")
        if target.keywords:
            print(f"{C_MUTED}  keywords: {', '.join(target.keywords[:12])}{RESET}")
        for i, st in enumerate(target.steps, start=1):
            print(f"    {i}. {st.tool} {st.args_hint}")
        print()
        return CommandResult()

    if sub != "list":
        print(f"{C_WARN}  usage: /skills [list · show N · rm N · clear]{RESET}")
        return CommandResult()

    if not skills:
        print(f"{C_MUTED}  no verified skills learned for this project yet{RESET}")
        return CommandResult()
    print(f"{C_MUTED}  {len(skills)} verified skill(s):{RESET}")
    for i, s in enumerate(skills, start=1):
        steps = " -> ".join(
            f"{st.tool}({st.args_hint.get('path') or st.args_hint.get('cmd') or st.args_hint.get('pattern')})"
            if (st.args_hint.get("path") or st.args_hint.get("cmd") or st.args_hint.get("pattern"))
            else st.tool
            for st in s.steps[:4]
        )
        print(f"  {i}. [{s.skill_id[:8]}] x{s.verified_count} {s.title}  {C_MUTED}{steps}{RESET}")
    print(f"{C_MUTED}  /skills show N · /skills rm N · /skills clear{RESET}")
    return CommandResult()


def _raw_output_tail(path, n: int = 8) -> list[str]:
    """The agent's last `n` lines of output from a raw log: stderr, else stdout (a raw log is a JSON record)."""
    import json

    try:
        text = path.read_text(errors="replace")
    except OSError:
        return []
    try:
        rec = json.loads(text)
    except ValueError:
        rec = None
    if isinstance(rec, dict):
        text = str(rec.get("stderr") or "").strip() or str(rec.get("stdout") or "")
    return [ln for ln in text.splitlines() if ln.strip()][-n:]


def _run_row(turn, ctx: CommandContext):
    """The run log row of this turn, or None."""
    from rat.runlog import read_entries

    if not turn.raw_path or not ctx.engine.cfg.runlog_file.exists():
        return None
    return next((e for e in reversed(read_entries(ctx.engine.cfg.runlog_file)) if turn.raw_path in e.raw_log_paths), None)


def _why_without_claims(turn, ctx: CommandContext) -> None:
    """One screen for a turn with no listed claim: the reason, the evidence, one fix."""

    verdict = turn.verdict if turn else ""
    if "rejected" in verdict:
        row = _run_row(turn, ctx)
        reason = (row.reject_reason if row else "") or ""
        cap = float((row.budget or {}).get("max_seconds") or 0) if row else 0.0
        fix = "/replay"
        if "SIGKILL" in reason and cap and row.seconds >= cap:
            what, fix = f"stopped at the time cap ({cap:g} s)", "/retry"
        elif "SIGKILL" in reason:
            what = f"killed (SIGKILL) after {row.seconds:g} s"
        elif "exited with code" in reason:
            what = "exit code " + reason.rsplit(" ", 1)[-1]
        elif turn.check_passed is False:
            what, fix = "check failed", "/check last"
        elif reason:
            what = reason
        else:
            what = "no run log row for this turn"
        print(f"{C_WARN}  rejected: {what[:60]}{RESET}")
        if "exited with code" in reason and turn.raw_path:
            for ln in _raw_output_tail(Path(turn.raw_path)):
                print(f"{C_MUTED}  | {ln[:74]}{RESET}")
        print(f"{C_MUTED}  → {fix}{RESET}")
    elif verdict == "verified":
        if turn.check_passed:
            evidence = "project check passed"
        elif turn.diff:
            evidence = f"no unsupported claims · {turn.diff.count('diff --git ')} file(s) changed"
        else:
            evidence = "no unsupported claims"
        print(f"{C_OK}  verified: {evidence}{RESET}")
    elif turn and verdict not in ("", "cancelled"):
        print(f"{C_MUTED}  verdict is '{verdict}' with no listed claim; /replay shows the run{RESET}")
    else:
        print(f"{C_MUTED}  no unverified claims in the last turn{RESET}")


def _why_details(turn, ctx: CommandContext) -> None:
    """What the turn's footer leaves out: tokens, cache, the routing reason and every blocked action."""
    if turn is None:
        return
    row = _run_row(turn, ctx)
    if turn.check_passed is False:
        print(f"{C_WARN}  project check failed{RESET} {C_MUTED}→ /check last{RESET}")
    for d in turn.denied:
        target = " ".join(str(d.get("target") or f"{d.get('action', 'tool')} (target not reported)").split())
        print(f"{C_ERROR}  × blocked: {target}{RESET} {C_MUTED}→ /allow{RESET}")
    ran = " · ".join(x for x in (lane_name(turn.agent), turn.model, f"{row.seconds:.0f}s" if row else "") if x)
    print(f"{C_MUTED}  ran on   {ran}{RESET}")
    if turn.tokens:
        cached = f" · {min(100, 100 * (turn.cache_read_tokens or 0) // turn.tokens)}% cached" if turn.cache_read_tokens else ""
        used = f"{turn.tokens / 1000:.1f}k" if turn.tokens < 10_000 else f"{turn.tokens // 1000}k"
        print(f"{C_MUTED}  tokens   {used}{cached}{RESET}")
    if row and row.route_reason:
        print(f"{C_MUTED}  routed   {row.route_reason}{RESET}")
    if row and row.context_action:
        print(f"{C_MUTED}  context  {row.context_action}{RESET}")


@command("/why")
def _cmd_why(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    from rat import subchat

    # Subchat result cards, /trim and handoff turns are bookkeeping; /why is about the last turn an agent answered.
    skip = {subchat.SUBCHAT_AGENT, "trim", "handoff"}
    last = [t for t in store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=8) if t.agent not in skip][-1:]
    claims = last[-1].unsupported_claims if last else []
    if not claims:
        _why_without_claims(last[-1] if last else None, ctx)
        _why_details(last[-1] if last else None, ctx)
        return CommandResult()
    for n, u in enumerate(claims, start=1):
        reason, sep, claim = u.partition(": ")
        if not sep:
            reason, claim = "unverified", u
        key, _, arg = reason.partition("(")
        meaning, fix = _WHY_REASONS.get(key, ("RAT found no evidence for this claim.", "/replay shows the run."))
        shown = f"{reason}" if not arg else f"{key} · {arg.rstrip(')')}"
        print(f"\n  {C_WARN}{n}. {shown}{RESET}")
        print(f"  {C_MUTED}{meaning}{RESET}")
        print(render_markdown_ansi(claim.strip()))
        print(f"  {C_MUTED}→ {fix}{RESET}")
    print()
    _why_details(last[-1], ctx)
    return CommandResult()


@command("/allow", "/allow all")
def _cmd_allow(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    from rat.permissions import add_allow_rules, rule_state, settings_for_rule, settings_path, would_grant

    from rat.commands.types import TURBO_MAX_STEPS

    turbo = ctx.sessions.state.turbo and ctx.turbo_streak < TURBO_MAX_STEPS
    allow_all = line == "/allow all" or turbo
    last = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
    denied = last[-1].denied if last else []
    if not denied:
        print(f"{C_MUTED}  nothing was blocked in the last turn{RESET}")
        return CommandResult()
    granted: list[str] = []
    seen: set[tuple[str, str, tuple[str, ...]]] = set()
    for d in denied:
        key = (str(d.get("action") or ""), str(d.get("target") or ""), tuple(d.get("rules") or []))
        if key in seen:
            continue
        seen.add(key)
        print(f"\n  {C_ERROR}× {d.get('target') or d.get('action', 'tool') + ' (target not reported)'}{RESET}")
        rules = d.get("rules") or []
        if not rules:
            reason = (
                "no safe rule could be built for this target"
                if d.get("target")
                else "the agent didn't report the target (e.g. chained command or redirect)"
            )
            print(f"{C_MUTED}  {reason}; nothing for /allow to add — add a rule by hand in {settings_path()} (agy) or .claude/settings.local.json (Claude Code){RESET}")
            continue
        for rule in rules:
            dest = settings_for_rule(rule, ctx.cwd)
            state = rule_state(rule, dest)
            if state == "deny":
                print(f"{C_MUTED}  {rule} is in your deny list; edit {dest} to change that{RESET}")
            elif state == "allow":
                print(f"{C_MUTED}  {rule} is already allowed{RESET}")
            elif not would_grant(rule, dest):
                print(f"{C_WARN}  {rule} would allow far more than this command or file; not granted{RESET}")
            elif allow_all:
                granted += add_allow_rules([rule], dest)
            else:
                ans = input(f"  Always allow {rule}? [y/a(ll)/N] ").strip().lower()
                if ans in ("a", "all"):
                    allow_all = True
                    granted += add_allow_rules([rule], dest)
                elif ans == "y":
                    granted += add_allow_rules([rule], dest)
    if granted:
        print(f"{C_OK}  ✓ allowed: {', '.join(granted)}{RESET}")
        if last and last[-1].prompt.strip():
            if turbo:
                ctx.turbo_streak += 1
                print(f"{C_MUTED}  ⚡ turbo: retrying ({ctx.turbo_streak}/{TURBO_MAX_STEPS}){RESET}")
                return CommandResult(handled=True, inline_prompt=last[-1].prompt)
            if input("  Retry last turn now? [Y/n] ").strip().lower() in ("", "y", "yes"):
                return CommandResult(handled=True, inline_prompt=last[-1].prompt)
    return CommandResult()


@command("/review")
def _cmd_review(line: str, ctx: CommandContext) -> CommandResult | None:
    root = git_toplevel(ctx.cwd)  # rat may run in a subfolder of the repo
    if root is None:
        print(f"{C_WARN}  /review requires a git repository{RESET}")
        return CommandResult()
    diff_txt = review_diff(root)
    if not diff_txt:
        print(f"{C_MUTED}  no changes to review{RESET}")
        return CommandResult()
    review_prompt = (
        "Review this git diff concisely for bugs, edge cases, and regressions. "
        "Bullet points only, max 150 words.\n\n```diff\n"
        + clip_diff(diff_txt, 12000)
        + "\n```"
    )
    return CommandResult(handled=True, inline_prompt=review_prompt)


def _git_out(cwd, *args: str) -> subprocess.CompletedProcess[str]:
    # errors="replace": a Latin-1 file in the diff made /diff, /review and /commit fail with UnicodeDecodeError
    if args and args[0] == "diff":
        args = (
            "-c", "core.quotePath=false", "diff",
            "--no-ext-diff", "--no-textconv", "--no-color", "--no-relative",
            "--src-prefix=a/", "--dst-prefix=b/",
            *args[1:],
        )
    return subprocess.run(["git", *args], cwd=str(cwd), capture_output=True, text=True, encoding="utf-8",
                          errors="replace", check=False, stdin=subprocess.DEVNULL, timeout=60)


def review_diff(cwd, max_new_files: int = 20) -> str:
    """Everything /review should see: changes against HEAD (or, before the first commit, staged and unstaged
    changes), plus new files git does not track yet. `git diff HEAD` alone showed nothing in a fresh repo and
    never showed new files."""
    has_head = _git_out(cwd, "rev-parse", "--verify", "-q", "HEAD").returncode == 0
    parts = [_git_out(cwd, "diff", "HEAD").stdout] if has_head else [
        _git_out(cwd, "diff", "--cached").stdout, _git_out(cwd, "diff").stdout]
    untracked = [f for f in _git_out(cwd, "ls-files", "--others", "--exclude-standard", "-z").stdout.split("\0") if f]
    for f in untracked[:max_new_files]:
        # --no-index exits 1 when the files differ, which is always the case here
        parts.append(_git_out(cwd, "diff", "--no-index", "--", "/dev/null", f).stdout)
    if len(untracked) > max_new_files:
        parts.append(f"[{len(untracked) - max_new_files} more new files not shown]\n")
    return "".join(p if p.endswith("\n") or not p else p + "\n" for p in parts).strip()


def default_base(cwd) -> str:
    """The branch a PR would go to: origin's default branch, else main, else master."""
    head = _git_out(cwd, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD").stdout.strip()
    if head:
        return head
    for name in ("main", "master"):
        if _git_out(cwd, "rev-parse", "--verify", "--quiet", f"{name}^{{commit}}").returncode == 0:
            return name
    return "main"


@command("/prdraft", args=("/prdraft",))
def _cmd_prdraft(line: str, ctx: CommandContext) -> CommandResult | None:
    """Draft a PR title and body from the branch's commits vs the base branch, with local Ollama (0 cloud tokens).
    Prints the draft only; nothing is pushed or opened."""
    root = git_toplevel(ctx.cwd)  # rat may run in a subfolder of the repo
    if root is None:
        print(f"{C_WARN}  /prdraft requires a git repository{RESET}")
        return CommandResult()
    base = line[len("/prdraft"):].strip() or default_base(ctx.cwd)
    proc = _git_out(ctx.cwd, "diff", f"{base}...HEAD", "--stat", "--patch")
    diff = proc.stdout.strip()
    if proc.returncode != 0:
        print(f"{C_WARN}  can't diff against {base}: {(proc.stderr.strip().splitlines() or ['git failed'])[0]}{RESET}")
        return CommandResult()
    if not diff:
        print(f"{C_MUTED}  no changes against {base}{RESET}")
        return CommandResult()
    if not shutil.which("ollama"):
        print(f"{C_WARN}  ollama not found on PATH{RESET}")
        return CommandResult()
    prompt = (
        "Draft a pull request for this diff. First line: a title under 70 chars, no quotes. "
        "Then a blank line, then a body with a 2-4 bullet summary of what changed and why. No preamble.\n\n"
        + clip_diff(diff, 12000)
    )
    try:
        print(f"{C_MUTED}  · drafting PR [ollama]...{RESET}")
        out = subprocess.run(
            ["ollama", "run", ctx.engine.cfg.local_model, prompt],
            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60.0, check=False,
        )
    except (OSError, subprocess.SubprocessError) as e:
        print(f"{C_ERROR}  PR draft failed: {e}{RESET}")
        return CommandResult()
    text = out.stdout.strip()
    if not text:
        print(f"{C_WARN}  could not draft a PR{RESET}")
        return CommandResult()
    print(text)
    print(f"{C_MUTED}  draft only · nothing pushed or opened{RESET}")
    return CommandResult()


@command("/commit")
def _cmd_commit(line: str, ctx: CommandContext) -> CommandResult | None:
    root = git_toplevel(ctx.cwd)  # rat may run in a subfolder of the repo
    if root is None:
        print(f"{C_WARN}  /commit requires a git repository{RESET}")
        return CommandResult()
    proc = _git_out(ctx.cwd, "diff", "--staged")
    staged = proc.stdout.strip()
    if not staged:
        print(f"{C_MUTED}  nothing staged (use `!git add ...` first){RESET}")
        return CommandResult()
    if not shutil.which("ollama"):
        print(f"{C_WARN}  ollama not found on PATH{RESET}")
        return CommandResult()
    msg_prompt = (
        "Write a single-line conventional git commit message (max 72 chars, no quotes, no preamble) "
        "for this staged diff:\n\n" + clip_diff(staged, 8000)
    )
    try:
        print(f"{C_MUTED}  · drafting commit [ollama]...{RESET}")
        draft = subprocess.run(
            ["ollama", "run", ctx.engine.cfg.local_model, msg_prompt],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=30.0,
            check=False,
        )
        commit_msg = (draft.stdout.strip().splitlines()[0] if draft.stdout.strip() else "").strip("`\"' ")
        if not commit_msg:
            print(f"{C_WARN}  could not draft commit message{RESET}")
            return CommandResult()
        print(f"  {C_ACCENT}commit:{RESET} {commit_msg}")
        if input("  Commit with this message? [y/N] ").strip().lower() == "y":
            res = subprocess.run(["git", "commit", "-m", commit_msg], cwd=str(ctx.cwd), capture_output=True, text=True, check=False)
            print(f"{C_OK}  ✓ committed{RESET}" if res.returncode == 0 else f"{C_ERROR}  commit failed: {res.stderr.strip()}{RESET}")
        else:
            print(f"{C_MUTED}  commit cancelled{RESET}")
    except KeyboardInterrupt:
        print(f"\n{C_WARN}  ✕ cancelled commit{RESET}")
    except Exception as exc:
        print(f"{C_ERROR}  commit failed: {exc}{RESET}")
    return CommandResult()


@command("/undo", "/u")
def _cmd_undo(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    root = git_toplevel(ctx.cwd)  # rat may run in a subfolder of the repo
    if root is None:
        print(f"{C_WARN}  /undo requires a git repository{RESET}")
        return CommandResult()
    turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
    diff_txt = turns[-1].change if (turns and turns[-1].change.strip()) else ""
    ok, msg = undo_patch(root, diff_txt)
    if not ok:
        print(f"{C_WARN}  cannot undo: {msg}{RESET}")
        return CommandResult()
    _print_color_diff(diff_txt)
    if input("  Revert exactly these changes? [y/N] ").strip().lower() != "y":
        print(f"{C_MUTED}  undo cancelled{RESET}")
        return CommandResult()
    ok, msg = undo_patch(root, diff_txt, apply=True)
    print(f"{C_WARN}  ↺ reverted last turn{RESET}" if ok else f"{C_ERROR}  undo failed: {msg}{RESET}")
    return CommandResult()


@command("/bg", args=("/bg",))
def _cmd_bg(line: str, ctx: CommandContext) -> CommandResult | None:
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    bg_prompt = line[3:].strip()
    if not bg_prompt:
        statuses = ctx.runtime.active_statuses()
        if not statuses:
            print(f"{C_MUTED}  no active background runs (/bg <prompt> to start one){RESET}")
        else:
            for skey, (st, det) in statuses.items():
                print(f"  {C_ACCENT}●{RESET} {skey} [{st}] {det}")
        return CommandResult()
    status, _, _ = ctx.runtime.submit(ctx.cwd, ctx.chat_id, bg_prompt, config=cfg, use_worktree=True)
    if status == "queued":
        print(f"{C_ACCENT}  ▸ queued behind the running turn; it will run in a background worktree{RESET}")
    else:
        print(f"{C_ACCENT}  ▸ started in background worktree{RESET}")
    return CommandResult()


@command("/retry", "/r")
def _cmd_retry(line: str, ctx: CommandContext) -> CommandResult | None:
    store = ctx.engine.store
    turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
    if not turns:
        print(f"{C_MUTED}  nothing to retry yet{RESET}")
        return CommandResult()
    return CommandResult(handled=True, inline_prompt=turns[-1].prompt)


@command("/race", args=("/race",))
def _cmd_race(line: str, ctx: CommandContext) -> CommandResult | None:
    parts = line.split(maxsplit=2)
    if len(parts) < 3:
        print(f"{C_WARN}  usage: /race <agent1,agent2> <prompt>{RESET}")
        return CommandResult()
    agents = [a.strip() for a in parts[1].split(",") if a.strip()]
    race_prompt = parts[2].strip()
    if len(agents) < 2 or not race_prompt:
        print(f"{C_WARN}  /race requires at least 2 agents, e.g. /race agy-claude,agy-orch <prompt>{RESET}")
        return CommandResult()
    if unknown_agents_note(agents):
        return CommandResult()
    if not ctx.runtime.submit_race(ctx.cwd, ctx.chat_id, agents, race_prompt):
        print(f"{C_WARN}  a turn is still running in this chat · wait for it or /cancel, then /race{RESET}")
        return CommandResult()
    where = "isolated worktrees" if git_toplevel(ctx.cwd) else "this folder itself (not a git repo, no worktrees)"
    print(f"{C_MUTED}  · racing {', '.join(agents)} on {where}...{RESET}")
    return CommandResult()


def unknown_agents_note(agents: list[str]) -> bool:
    """Say which names are no agent rat knows; True when there were any. A typo was dropped or failed in the
    background after the race had started."""
    from rat.lanes import LANES, canonical

    known = [ln.name for ln in LANES]
    bad = [a for a in agents if canonical(a) not in known]
    if bad:
        print(f"{C_WARN}  unknown agent {', '.join(bad)} (known: {', '.join(known)}) · nothing was started{RESET}")
    return bool(bad)


SPLIT_LANES = ("claude", "agy-cheap")


@command("/split", args=("/split",))
def _cmd_split(line: str, ctx: CommandContext) -> CommandResult | None:
    task = line.partition(" ")[2].strip()
    if not task:
        print(f"{C_WARN}  usage: /split <task>   ({SPLIT_LANES[0]} plans, {SPLIT_LANES[1]} edits){RESET}")
        return CommandResult()
    if ctx.runtime.is_running(session_key(ctx.cwd, ctx.chat_id)):
        print(f"{C_WARN}  a turn is running · /split again when it ends{RESET}")
        return CommandResult()
    print(f"{C_MUTED}  · {SPLIT_LANES[0]} plans, then {SPLIT_LANES[1]} carries it out{RESET}")
    ctx.runtime.submit(ctx.cwd, ctx.chat_id, task, split=SPLIT_LANES)
    return CommandResult()


@command("/steps")
def _cmd_steps(line: str, ctx: CommandContext) -> CommandResult | None:
    from rat.ui import dock

    skey = session_key(ctx.cwd, ctx.chat_id)
    if ctx.runtime.is_running(skey) and not dock.live_steps_enabled():
        dock._STEPS_EXPANDED = not dock._STEPS_EXPANDED  # mid-turn with folded steps: show or hide the dock tree
        print(f"{C_MUTED}  steps {'shown' if dock._STEPS_EXPANDED else 'hidden'} in the dock{RESET}")
        return CommandResult()
    entry = ctx.view.last_steps.get(skey)
    if not entry:
        print(f"{C_MUTED}  no recorded steps for this session yet{RESET}")
        return CommandResult()
    el_tot, steps = entry
    print(f"\n  {BOLD}▾ Worked for {el_tot:.1f}s · {len(steps)} step(s){RESET}")
    for st in steps:
        phrase = format_step_phrase(st.verb, st.summary, False)
        print(f"    {C_ACCENT}{phrase}{RESET}  {C_MUTED}({st.elapsed:.1f}s){RESET}")
        if st.raw_detail and st.raw_detail != st.summary:
            print(f"      {C_MUTED}{st.raw_detail}{RESET}")
    return CommandResult()


@command("/branch", "/br", args=("/branch",))
def _cmd_branch(line: str, ctx: CommandContext) -> CommandResult | None:
    parts = line.split(None, 1)
    target = parts[1].strip() if len(parts) > 1 else ""
    root = git_toplevel(ctx.cwd)
    if root is None:
        print(f"{C_MUTED}  not a git repository{RESET}")
        return CommandResult()
    if target:
        if target.startswith("-"):
            print(f"{C_ERROR}  /branch takes a branch name, not an option: {target}{RESET}")
            return CommandResult()
        # `git switch`, not `git checkout`: checkout of a path such as `.` restores files and drops uncommitted edits.
        proc = subprocess.run(
            ["git", "switch", target],
            cwd=str(root),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            err = (proc.stderr.strip().splitlines() or [f"exit {proc.returncode}"])[-1]
            print(f"{C_ERROR}  checkout failed: {err}{RESET}")
            return CommandResult()
        print(f"{C_OK}  ✓ switched to branch {BOLD}{target}{RESET}")
        return CommandResult()
    cur_p = subprocess.run(
        ["git", "rev-parse", "--abbrev-ref", "HEAD"],
        cwd=str(root),
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        check=False,
    )
    cur = cur_p.stdout.strip() if cur_p.returncode == 0 else "unknown"
    color = C_OK if cur in ("main", "master") else C_WARN
    note = "" if cur in ("main", "master") else f"  {C_WARN}(not on main){RESET}"
    print(f"  {C_MUTED}branch:{RESET} {color}{BOLD}{cur}{RESET}{note}")
    br_p = subprocess.run(
        ["git", "branch", "--format=%(refname:short)"],
        cwd=str(root),
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        check=False,
    )
    if br_p.returncode == 0:
        for b in (ln.strip() for ln in br_p.stdout.splitlines() if ln.strip()):
            mark = f"{color}*{RESET}" if b == cur else " "
            print(f"  {mark} {b}")
    return CommandResult()


@command("/apply", "/ap")
def _cmd_apply(line: str, ctx: CommandContext) -> CommandResult | None:
    wt_info = ctx.sessions.get_last_worktree(ctx.cwd, ctx.chat_id)
    if wt_info is None:
        print(f"{C_MUTED}  no pending worktree diff to apply for this session{RESET}")
        return CommandResult()
    wt_path, wt_branch, wt_diff = wt_info
    nf, ins, dels = diff_stats(wt_diff)
    wt_label = wt_branch or "detached"
    print(f"  {C_ACCENT}worktree {wt_label}:{RESET} {nf} file(s) {C_OK}+{ins}{RESET} {C_ERROR}-{dels}{RESET}")
    _print_color_diff(clip_diff(wt_diff, 4000))  # a bare [:4000] cut it with no word before "Apply?"
    if input("  Apply this patch to working tree? [y/N] ").strip().lower() == "y":
        from rat.hooks import run_hooks
        from rat.patch import apply_patch_subset

        # The project's before_apply hooks first (they were skipped), then git apply at the repo's top: run from a
        # subfolder, git apply skipped every file outside it and still reported success.
        for h in run_hooks("before_apply", ctx.cwd, changed=True, mode="build", stop_on_fail=True):
            if not h.passed:
                print(f"{C_ERROR}  not applied: before_apply hook `{h.name}` failed (exit {h.exit_code}){RESET}"
                      f" {C_MUTED}{h.last_line}{RESET}")
                return CommandResult()
        ok, err, _ = apply_patch_subset(git_toplevel(ctx.cwd) or ctx.cwd, wt_diff, run_before_hooks=False)
        if ok:
            ctx.sessions.clear_last_worktree(ctx.cwd, ctx.chat_id)
            print(f"{C_OK}  ✓ applied worktree changes{RESET}")
        else:
            print(f"{C_ERROR}  apply failed: {err}{RESET}")
    else:
        print(f"{C_MUTED}  apply cancelled{RESET}")
    return CommandResult()


_ACTIVE_DAYS = 30
_NAME_COLS = 26


def _active_projects(ctx: CommandContext) -> list[Path]:
    """The projects with a turn in the last 30 days and the one the shell is in, by name, so a row keeps its number."""
    from rat.commands.cmd_projects import known_projects

    since = time.time() - _ACTIVE_DAYS * 86400
    here = ctx.cwd.resolve()
    roots = [root for _, root in known_projects(ctx) if root == here or ctx.engine.store.last_used(root) >= since]
    return sorted(roots, key=lambda root: (root.name.lower(), str(root)))


def _check_all(ctx: CommandContext) -> None:
    """One row per active project: the check it has, or the one found in its files. Runs nothing."""
    from rat.check_finder import find_check

    store = ctx.engine.store
    room = shutil.get_terminal_size((80, 24)).columns - 1
    first = 0  # the first project that still needs an answer
    for n, root in enumerate(_active_projects(ctx), start=1):
        cmd = store.get_check_cmd(root)
        if cmd:
            col, state = C_OK, "set"
        elif store.check_is_off(root):
            col, state = C_MUTED, "off"
        elif cmd := find_check(root):
            col, state, first = C_WARN, "found", first or n
        else:
            col, state = C_MUTED, "none"
        head = f"{n:>3} {_fit_plain(root.name, _NAME_COLS):<{_NAME_COLS}} "
        print(f"{head}{col}{state:<5}{RESET} {_fit_plain(cmd or '', room - len(head) - 6)}".rstrip())
    if first:
        print(f"{C_MUTED}  /check yes {first} uses the one found · /check off {first} stops asking{RESET}")


def _answer_check(answer: str, number: int, ctx: CommandContext) -> None:
    """`/check yes 3` and `/check off 3`: the same answers, for a row of `/check all`."""
    from rat.check_finder import find_check

    roots = _active_projects(ctx)
    if not 1 <= number <= len(roots):
        print(f"{C_WARN}  no project {number} · /check all lists them{RESET}")
        return
    root = roots[number - 1]
    if answer == "off":
        ctx.engine.store.set_check_off(root)
        print(f"{C_MUTED}  {root.name}: project check off{RESET}")
    elif found := find_check(root):
        ctx.engine.store.set_check_cmd(root, found)
        print(f"  {C_OK}✓ {root.name}:{RESET} {found}")
    else:
        print(f"{C_WARN}  {root.name}: found no check · /check <cmd> in that project sets one{RESET}")


@command("/check", args=("/check",))
def _cmd_check(line: str, ctx: CommandContext) -> CommandResult | None:
    from rat.check_finder import find_check
    from rat.verifier import run_check

    store = ctx.engine.store
    arg = line[len("/check"):].strip()
    cur = store.get_check_cmd(ctx.cwd)
    if not arg:
        if cur:
            print(f"  {C_ACCENT}check:{RESET} {cur}  {C_MUTED}(runs after build turns that change files){RESET}")
        else:
            found = find_check(ctx.cwd)
            hint = f"found: {RESET}{found}{C_MUTED} · /check yes uses it" if found else "/check <cmd>, e.g. /check uv run pytest -q"
            print(f"{C_MUTED}  no project check set · {hint}{RESET}")
        return CommandResult()
    if arg == "all":
        _check_all(ctx)
        return CommandResult()
    if numbered := re.fullmatch(r"(yes|off)\s+(\d+)", arg):
        _answer_check(numbered[1], int(numbered[2]), ctx)
        return CommandResult()
    if arg == "off":
        store.set_check_off(ctx.cwd)
        print(f"{C_MUTED}  project check off{RESET}")
        return CommandResult()
    if arg == "yes":
        arg = find_check(ctx.cwd) or ""
        if not arg:
            print(f"{C_WARN}  found no check in this project · /check <cmd> sets one{RESET}")
            return CommandResult()
    if arg == "last":
        d = store.load_last_check(ctx.cwd)
        if not d:
            print(f"{C_MUTED}  no check has run in this project yet{RESET}")
            return CommandResult()
        ok = d.get("exit_code") == 0 and not d.get("timed_out")
        mark = f"{C_OK}✓ passed{RESET}" if ok else f"{C_ERROR}✕ failed{RESET}"
        print(f"  {mark} {C_MUTED}{d.get('cmd')} · {d.get('seconds')}s{RESET}")
        print(d.get("tail") or "")
        return CommandResult()
    if arg == "run":
        if not cur:
            print(f"{C_WARN}  no project check set · /check <cmd>{RESET}")
            return CommandResult()
        print(f"{C_MUTED}  · running {cur}{RESET}")
        res = run_check(cur, ctx.cwd, timeout=float(ctx.engine.cfg.default_timeout))
        store.save_last_check(ctx.cwd, res, snapshot_tree(ctx.cwd) or "")
        mark = f"{C_OK}✓ passed{RESET}" if res.passed else f"{C_ERROR}✕ failed{RESET}"
        print(f"  {mark} {C_MUTED}{res.seconds:.1f}s{RESET}")
        if not res.passed:
            print(res.tail)
        return CommandResult()
    store.set_check_cmd(ctx.cwd, arg)
    print(f"  {C_OK}✓ check set:{RESET} {arg}  {C_MUTED}(runs after build turns that change files · /check run to try it){RESET}")
    return CommandResult()


@command("/graph", args=("/graph",))
def _cmd_graph(line: str, ctx: CommandContext) -> CommandResult | None:
    from rat.flow import draw_map, reason_for

    if line[len("/graph"):].strip() == "map":
        print("\n".join(f"  {row}" for row in draw_map()))
        return CommandResult()
    row = ctx.engine.store.last_flow(ctx.cwd, ctx.chat_id)
    if not row:
        print(f"{C_MUTED}  no turn in this chat has gone through the graph yet · /graph map shows it{RESET}")
        return CommandResult()
    for step in row.get("path") or []:
        ok = step.get("ok")
        mark = f"{C_OK}✓{RESET}" if ok else f"{C_ERROR}✗{RESET}"
        note = " · ".join(x for x in (reason_for(step.get("node", ""), step.get("fact", "")), step.get("note")) if x)
        print(f"  {step.get('node')} {mark}  {C_MUTED}{note}{RESET}")
    print(f"  {C_ACCENT}{row.get('end')}{RESET}  {C_MUTED}{row.get('reason')}{RESET}")
    return CommandResult()
