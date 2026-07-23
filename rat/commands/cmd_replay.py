"""Slash commands: `/replay` turn-by-turn timeline & `/bench` multi-agent eval harness."""
from __future__ import annotations

import json
from pathlib import Path

from rat.bench import default_bench_agents, format_bench_report, run_bench
from rat.commands.registry import command
from rat.commands.types import CommandContext, CommandResult
from rat.lanes import lane_name
from rat.pastes import collapse
from rat.style import BOLD, C_ACCENT, C_ERROR, C_MUTED, C_OK, C_WARN, RESET
from rat.ui import _print_color_diff
from rat.ui.text import diff_stats


def _extract_tool_trace(stdout: str, limit: int = 30) -> list[str]:
    """Pull chronological tool actions out of raw stdout JSONL logs."""
    trace: list[str] = []
    for ln in stdout.splitlines():
        s = ln.strip()
        if not s.startswith("{"):
            continue
        try:
            ev = json.loads(s)
        except json.JSONDecodeError:
            continue
        if not isinstance(ev, dict):
            continue
        # Claude assistant tool_use
        if ev.get("type") == "assistant":
            msg = ev.get("message") or {}
            content = msg.get("content") if isinstance(msg, dict) else None
            if isinstance(content, list):
                for blk in content:
                    if isinstance(blk, dict) and blk.get("type") == "tool_use":
                        name = str(blk.get("name") or "tool")
                        inp = blk.get("input") or {}
                        det = ""
                        if isinstance(inp, dict):
                            det = (str(
                                inp.get("file_path")
                                or inp.get("path")
                                or inp.get("command")
                                or inp.get("pattern")
                                or ""
                            ).strip().splitlines() or [""])[0][:60]
                        trace.append(f"{name}: {det}" if det else name)
        # AGY step_update
        su = ev.get("step_update")
        if isinstance(su, dict) and su.get("step_type") not in (None, "agent_response", "thought"):
            st = str(su.get("step_type") or "")
            ti = su.get("tool_info")
            det = ""
            if isinstance(ti, dict):
                det = str(ti.get("toolSummary") or ti.get("command") or ti.get("path") or "").strip()[:60]
            trace.append(f"{st}: {det}" if det else st)
        if len(trace) >= limit:
            break
    return trace


def _split_prompt_sections(injected_prompt: str) -> list[tuple[str, str]]:
    """Break a raw injected prompt into logical Zone A / Ledger / Request slices."""
    sections: list[tuple[str, str]] = []
    text = injected_prompt
    for open_tag, close_tag, title in (
        ("[REPLY STYLE:", "]", "Reply Style"),
        ("[PROJECT INSTRUCTIONS", "[/PROJECT INSTRUCTIONS]", "Zone A · Project Instructions"),
        ("[SESSION STATE LEDGER", "[/SESSION STATE LEDGER]", "Session Ledger"),
        ("[MODE:", "]", "Execution Mode"),
        ("[REPO RADAR", "[/REPO RADAR]", "Repo Radar"),
    ):
        s_idx = text.find(open_tag)
        if s_idx < 0:
            continue
        e_idx = text.find(close_tag, s_idx + len(open_tag))
        if e_idx >= 0:
            sections.append((title, text[s_idx : e_idx + len(close_tag)].strip()))
    req_idx = text.rfind("Current user request:")
    if req_idx >= 0:
        sections.append(("User Request", text[req_idx:].strip()))
    elif not sections:
        sections.append(("Prompt", text.strip()))
    return sections


def _load_raw_payload(raw_path_str: str) -> dict | None:
    if not raw_path_str:
        return None
    fp = Path(raw_path_str)
    if not fp.is_file():
        return None
    try:
        data = json.loads(fp.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


@command("/replay", args=("/replay",))
def _cmd_replay(line: str, ctx: CommandContext) -> CommandResult | None:
    """Deterministic turn-by-turn inspector: `/replay [N] [prompt|tools|diff]`."""
    store = ctx.engine.store
    turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=0)
    if not turns:
        print(f"{C_MUTED}  nothing to replay yet in this chat{RESET}")
        return CommandResult()

    parts = line.split()[1:]
    section = "all"
    idx = len(turns)
    for tok in parts:
        low = tok.lower()
        if low.isdigit():
            idx = int(low)
        elif low in ("prompt", "tools", "diff", "all"):
            section = low
        else:  # "/replay promt" or "/replay -1" showed the whole last turn as if the word were understood
            print(f"{C_WARN}  usage: /replay [N] [prompt · tools · diff]  (N: turn 1..{len(turns)}){RESET}")
            return CommandResult()

    if idx < 1 or idx > len(turns):
        print(f"{C_WARN}  turn {idx} out of range (1..{len(turns)}){RESET}")
        return CommandResult()

    turn = turns[idx - 1]
    raw = _load_raw_payload(turn.raw_path)
    v_col = C_OK if turn.verdict == "verified" else (C_WARN if turn.verdict == "low" else C_ERROR)
    tok_s = f"{turn.tokens:,} tok" if turn.tokens else "tokens n/a"
    print(f"\n{BOLD}Replay · Turn {idx}/{len(turns)}{RESET}  {C_ACCENT}{lane_name(turn.agent)}{RESET} · {v_col}{turn.verdict}{RESET} · {C_MUTED}{tok_s} · {turn.timestamp}{RESET}")
    print(f"{C_MUTED}" + ("─" * 78) + f"{RESET}")

    injected = str((raw or {}).get("task") or turn.prompt)
    if section in ("all", "prompt"):
        print(f"  {BOLD}Injected Context & Prompt{RESET}")
        if raw is None and not turn.raw_path:
            print(f"  {C_MUTED}(pre-replay raw log absent — showing saved prompt & token breakdown){RESET}")
        for title, body in _split_prompt_sections(injected):
            preview = body if section == "prompt" else (body[:420] + ("…" if len(body) > 420 else ""))
            print(f"  {C_ACCENT}▸ {title}{RESET}")
            for ln in preview.splitlines()[: (40 if section == "prompt" else 8)]:
                print(f"    {C_MUTED}{ln}{RESET}")
        if turn.breakdown:
            bd = " · ".join(f"{k}={v}" for k, v in turn.breakdown.items())
            print(f"  {C_MUTED}breakdown (est tok): {bd}{RESET}")

    if section in ("all", "tools"):
        trace = _extract_tool_trace(str((raw or {}).get("stdout") or ""))
        print(f"  {BOLD}Tool Stream ({len(trace)}){RESET}")
        if not trace:
            print(f"    {C_MUTED}(no recorded stream-json tool calls){RESET}")
        else:
            for step_i, item in enumerate(trace[: (40 if section == "tools" else 10)], 1):
                print(f"    {C_MUTED}{step_i:>2}.{RESET} {item}")

    if section in ("all", "diff"):
        diff_txt = turn.diff.strip() or str((raw or {}).get("diff") or "").strip()
        print(f"  {BOLD}Diff & Verification{RESET}")
        if diff_txt:
            nf, ins, dels = diff_stats(diff_txt)
            print(f"    {nf} file(s)  {C_OK}+{ins}{RESET} {C_ERROR}-{dels}{RESET}")
            _print_color_diff(diff_txt if section == "diff" else diff_txt[:1600])
        else:
            print(f"    {C_MUTED}(no file changes){RESET}")
        if turn.check_passed is not None:
            chk_s = f"{C_OK}passed{RESET}" if turn.check_passed else f"{C_ERROR}failed{RESET}"
            print(f"    project check: {chk_s}")
        if turn.unsupported_claims:
            print(f"    {C_WARN}unverified claims ({len(turn.unsupported_claims)}):{RESET} {collapse(turn.unsupported_claims[0])[:100]}")

    if section == "all":
        print(f"  {C_MUTED}inspect full slices: `/replay {idx} prompt` · `/replay {idx} tools` · `/replay {idx} diff`{RESET}")
    return CommandResult()


@command("/bench", args=("/bench",))
def _cmd_bench(line: str, ctx: CommandContext) -> CommandResult | None:
    """Race 2+ agents across isolated worktrees and print side-by-side scorecard: `/bench [a,b] <task>`."""
    rest = line[6:].strip()
    if not rest:
        print(f"{C_WARN}  usage: /bench <task>  or  /bench <agent1,agent2> <task>{RESET}")
        return CommandResult()
    parts = rest.split(maxsplit=1)
    if "," in parts[0] and len(parts) == 2:
        agents = [a.strip() for a in parts[0].split(",") if a.strip()]
        task = parts[1].strip()
    else:
        agents = default_bench_agents(ctx.engine, count=2)
        task = rest
    if len(agents) < 2:
        print(f"{C_WARN}  /bench needs at least 2 available agents (pass `/bench a,b <task>`){RESET}")
        return CommandResult()
    from rat.commands.cmd_changes import unknown_agents_note

    if unknown_agents_note(agents):
        return CommandResult()

    print(f"{C_MUTED}  · benchmarking {', '.join(agents)} in isolated worktrees…{RESET}")
    try:
        report = run_bench(ctx.engine, agents, task, ctx.cwd)
    except Exception as exc:
        print(f"{C_ERROR}  bench failed: {exc}{RESET}")
        return CommandResult()

    if report.winner_worktree_path is not None and report.winner_diff.strip():
        ctx.sessions.set_last_worktree(
            ctx.cwd,
            ctx.chat_id,
            report.winner_worktree_path,
            report.winner_worktree_branch or "",
            report.winner_diff,
        )
    print(format_bench_report(report))
    return CommandResult()
