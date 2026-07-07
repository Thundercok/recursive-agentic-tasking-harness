"""Blocks printed once into scrollback: chat header, tool line, turn footer."""
from __future__ import annotations

import shutil
from pathlib import Path

from rat_core.engine import TurnOutcome, WakeupEngine, diff_stats
from rat_core.runtime import ToolEvent
from rat_core.session import SessionConfig
from rat_core.ui.text import _diff_changed_files, _mode_badge, _read_git_branch, _short_model_name, _short_unverified
from rat_core.ui.theme import (
    C_ACCENT,
    C_BRIGHT,
    C_DANGER,
    C_MUTED,
    C_OK,
    C_RULE,
    C_TEXT,
    C_WARN,
    _vis_len,
)
from rat_core.style import BOLD, RESET

def format_header(engine: WakeupEngine, project_dir: Path, chat_id: str, cfg: SessionConfig) -> str:
    cwd = project_dir.resolve()
    cols = shutil.get_terminal_size((100, 24)).columns
    target_w = max(52, cols - 2)
    turns = engine.store.load_turns(cwd, chat_id=chat_id)
    ctitle_raw = " ".join((engine.store.get_chat_title(cwd, chat_id, turns=turns) or chat_id[:8]).split())
    max_t = max(20, min(44, target_w - 46))
    ctitle = (ctitle_raw[: max_t - 1] + "…") if len(ctitle_raw) > max_t else ctitle_raw
    branch = _read_git_branch(cwd)

    route_lbl = cfg.agent or "auto"
    cur_model = _short_model_name(cfg.model)
    if cur_model:
        route_lbl = f"{route_lbl} · {cur_model}"
    m_badge = _mode_badge(cfg.mode, show_build=True)
    eff_part = f" {C_MUTED}({cfg.effort}){RESET}" if cfg.effort and cfg.effort != "medium" else ""
    turns_part = f" {C_MUTED}· {len(turns)}t{RESET}" if turns else ""

    branch_s = f" {C_MUTED}⎇ {branch}{RESET}" if branch else ""
    left = f"{C_BRIGHT}{BOLD}{cwd.name}{RESET}{branch_s} {C_MUTED}/{C_TEXT} {ctitle}{RESET}"
    right = f"{C_ACCENT}▸ {route_lbl}{RESET} {m_badge}{eff_part}{turns_part}"
    gap = max(2, target_w - _vis_len(left) - _vis_len(right))
    top = f"\n{left}{' ' * gap}{right}"
    rule = f"{C_RULE}{'─' * target_w}{RESET}"
    return f"{top}\n{rule}"


def _tool_head(verb: str, detail: str) -> tuple[str, str]:
    """Icon + verb and detail, colored by how much the step can change: edits > runs > reads."""
    if verb in ("edit", "write"):
        return f"{C_WARN}✎ {verb}{RESET}", (f" {C_TEXT}{detail}{RESET}" if detail else "")
    if verb == "run":
        return f"{C_ACCENT}$ run{RESET}", (f" {C_TEXT}{detail}{RESET}" if detail else "")
    if verb == "search":
        return f"{C_MUTED}⌕ search{RESET}", (f" {C_MUTED}{detail}{RESET}" if detail else "")
    return f"{C_MUTED}· {verb}{RESET}", (f" {C_MUTED}{detail}{RESET}" if detail else "")


def format_tool_line(ev: ToolEvent) -> str:
    pfx = "" if ev.exact else "~"
    k_s = f"{pfx}{ev.tokens / 1000:.0f}k" if ev.tokens >= 1000 else f"{pfx}{ev.tokens}"
    head, det = _tool_head(ev.verb, ev.detail)
    warn = f"  {C_WARN}(^C to stop){RESET}" if ev.tokens >= 100_000 else ""
    return f"  {head}{det}  {C_MUTED}{k_s} · {ev.elapsed:.1f}s{RESET}{warn}"


def format_live_tool_line(ev: ToolEvent, width: int) -> str:
    """One scrollback line per tool call as it happens; no token guesses, cut to the window width."""
    head, det = _tool_head(ev.verb, " ".join(ev.detail.split()))
    line = f"  {head}{det}"
    room = max(20, width - 1)
    if _vis_len(line) <= room:
        return line
    plain_head = 4 + len(ev.verb)  # "  " + icon + " " + verb
    keep = max(8, room - plain_head - 2)
    short = " ".join(ev.detail.split())[: keep - 1] + "…"
    head, det = _tool_head(ev.verb, short)
    return f"  {head}{det}"


def format_turn_footer(out: TurnOutcome) -> str:
    lines: list[str] = []
    ic = (
        f"{C_OK}✓{RESET}"
        if out.verdict.status == "verified"
        else (f"{C_WARN}◐{RESET}" if out.verdict.status == "low" else f"{C_DANGER}✕{RESET}")
    )
    if out.escalated_from:
        tag = f" {C_WARN}(escalated: {out.escalated_from} -> {out.result.agent_name}){RESET}"
    elif out.triaged_local:
        tag = f" {C_MUTED}(local){RESET}"
    else:
        tag = f" · {out.result.tokens // 1000}k tok" if out.result.tokens else ""
    ca_tag = ""
    if out.result.cache_read_tokens > 0 and out.result.tokens > 0:
        ca_pct = min(100, int((out.result.cache_read_tokens / max(1, out.result.tokens)) * 100))
        if ca_pct >= 10:
            ca_tag = f" · {C_OK}⚡{ca_pct}% cached{RESET}"
    lines.append(f"  {ic} {C_TEXT}{out.result.agent_name} · {out.result.wall_seconds:.1f}s{tag}{RESET}{ca_tag}")
    for u in out.verdict.unsupported_claims:
        lines.append(f"  {C_WARN}! unverified: {_short_unverified(u)}{RESET}")
    chk = out.verdict.check
    if chk is not None:
        if chk.passed:
            lines.append(f"  {C_OK}✓ check{RESET} {C_MUTED}{chk.cmd} · {chk.seconds:.1f}s{RESET}")
        else:
            how = "timed out" if chk.timed_out else f"exit {chk.exit_code}"
            tail = f" — {chk.last_line[:70]}" if chk.last_line else ""
            lines.append(f"  {C_DANGER}✕ check{RESET} {C_TEXT}{chk.cmd}{RESET} {C_MUTED}({how}){tail}  (/check last){RESET}")
    if out.verdict.status != "verified":
        why = f"  {C_MUTED}(/why){RESET}" if out.verdict.unsupported_claims else ""
        lines.append(f"  {C_WARN}  check: {out.verdict.summary}{RESET}{why}")
    from rat_core.permissions import parse_denials

    for d in parse_denials(out.result.stdout or ""):
        lbl = " ".join(d.label().split())
        lbl = lbl if len(lbl) <= 70 else lbl[:69] + "…"
        lines.append(f"  {C_DANGER}⛔ blocked: {lbl}{RESET}  {C_MUTED}(/allow){RESET}")
    if "escalation" in out.epistemic_note and not out.escalated_from:
        lines.append(f"  {C_WARN}! {out.epistemic_note}{RESET}")
    if out.result.diff.strip():
        changed_files = _diff_changed_files(out.result.diff)
        nf, ins, dels = diff_stats(out.result.diff)
        f_preview = ", ".join(changed_files[:4]) + (
            f" (+{len(changed_files) - 4} more)" if len(changed_files) > 4 else ""
        )
        lines.append(
            f"  {C_WARN}✎{RESET} {C_TEXT}{f_preview or f'{nf} files'}{RESET}  "
            f"{C_OK}+{ins}{RESET} {C_DANGER}-{dels}{RESET}  {C_MUTED}(/open · /diff · /undo){RESET}"
        )
    return "\n".join(lines)
