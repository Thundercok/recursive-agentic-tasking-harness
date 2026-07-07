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
    eff_part = f" {C_MUTED}({cfg.effort})\033[0m" if cfg.effort and cfg.effort != "medium" else ""
    turns_part = f" {C_MUTED}· {len(turns)}t\033[0m" if turns else ""

    branch_s = f" {C_MUTED}⎇ {branch}\033[0m" if branch else ""
    left = f"{C_BRIGHT}\033[1m{cwd.name}\033[0m{branch_s} {C_MUTED}/{C_TEXT} {ctitle}\033[0m"
    right = f"{C_ACCENT}▸ {route_lbl}\033[0m {m_badge}{eff_part}{turns_part}"
    gap = max(2, target_w - _vis_len(left) - _vis_len(right))
    top = f"\n{left}{' ' * gap}{right}"
    rule = f"{C_RULE}{'─' * target_w}\033[0m"
    return f"{top}\n{rule}"


def format_tool_line(ev: ToolEvent) -> str:
    pfx = "" if ev.exact else "~"
    k_s = f"{pfx}{ev.tokens / 1000:.0f}k" if ev.tokens >= 1000 else f"{pfx}{ev.tokens}"
    if ev.verb in ("edit", "write"):
        head = f"\033[33m✎ {ev.verb}\033[0m"
        det = f" \033[37m{ev.detail}\033[0m" if ev.detail else ""
    elif ev.verb == "run":
        head = "\033[36m$ run\033[0m"
        det = f" \033[37m{ev.detail}\033[0m" if ev.detail else ""
    elif ev.verb == "search":
        head = "\033[2m⌕ search\033[0m"
        det = f" \033[2m{ev.detail}\033[0m" if ev.detail else ""
    else:
        head = f"\033[2m· {ev.verb}\033[0m"
        det = f" \033[2m{ev.detail}\033[0m" if ev.detail else ""
    warn = "  \033[33m(^C to stop)\033[0m" if ev.tokens >= 100_000 else ""
    return f"  {head}{det}  \033[2m{k_s} · {ev.elapsed:.1f}s\033[0m{warn}"


def format_turn_footer(out: TurnOutcome) -> str:
    lines: list[str] = []
    ic = (
        f"{C_OK}✓\033[0m"
        if out.verdict.status == "verified"
        else (f"{C_WARN}◐\033[0m" if out.verdict.status == "low" else f"{C_DANGER}✕\033[0m")
    )
    if out.escalated_from:
        tag = f" {C_WARN}(escalated: {out.escalated_from} -> {out.result.agent_name})\033[0m"
    elif out.triaged_local:
        tag = f" {C_MUTED}(local)\033[0m"
    else:
        tag = f" · {out.result.tokens // 1000}k tok" if out.result.tokens else ""
    ca_tag = ""
    if out.result.cache_read_tokens > 0 and out.result.tokens > 0:
        ca_pct = min(100, int((out.result.cache_read_tokens / max(1, out.result.tokens)) * 100))
        if ca_pct >= 10:
            ca_tag = f" · {C_OK}⚡{ca_pct}% cached\033[0m"
    lines.append(f"  {ic} {C_TEXT}{out.result.agent_name} · {out.result.wall_seconds:.1f}s{tag}\033[0m{ca_tag}")
    for u in out.verdict.unsupported_claims:
        lines.append(f"  {C_WARN}! unverified: {_short_unverified(u)}\033[0m")
    if out.verdict.status != "verified":
        why = f"  {C_MUTED}(/why)\033[0m" if out.verdict.unsupported_claims else ""
        lines.append(f"  {C_WARN}  check: {out.verdict.summary}\033[0m{why}")
    from rat_core.permissions import parse_denials

    for d in parse_denials(out.result.stdout or ""):
        lbl = " ".join(d.label().split())
        lbl = lbl if len(lbl) <= 70 else lbl[:69] + "…"
        lines.append(f"  {C_DANGER}⛔ blocked: {lbl}\033[0m  {C_MUTED}(/allow)\033[0m")
    if "escalation" in out.epistemic_note and not out.escalated_from:
        lines.append(f"  {C_WARN}! {out.epistemic_note}\033[0m")
    if out.result.diff.strip():
        changed_files = _diff_changed_files(out.result.diff)
        nf, ins, dels = diff_stats(out.result.diff)
        f_preview = ", ".join(changed_files[:4]) + (
            f" (+{len(changed_files) - 4} more)" if len(changed_files) > 4 else ""
        )
        lines.append(
            f"  {C_WARN}✎\033[0m {C_TEXT}{f_preview or f'{nf} files'}\033[0m  "
            f"{C_OK}+{ins}\033[0m {C_DANGER}-{dels}\033[0m  {C_MUTED}(/open · /diff · /undo)\033[0m"
        )
    return "\n".join(lines)
