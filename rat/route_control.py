"""/route: read and set the lane, model and effort in one line."""
from __future__ import annotations

from dataclasses import dataclass

from rat.lanes import lane_name
from rat.style import BOLD, C_ACCENT, C_MUTED, C_TEXT, RESET

USAGE = "/route [auto | <lane> [model|default] [effort] | <effort> | history [N]]"


@dataclass(frozen=True)
class RouteChange:
    set_lane: bool = False
    lane: str | None = None
    set_model: bool = False
    model: str | None = None
    effort: str | None = None


def parse_route_args(args: list[str], efforts: tuple[str, ...]) -> RouteChange | str:
    """The change `/route <args>` asks for, or an error message."""
    args = [a.strip() for a in args if a.strip()]
    if not args:
        return "usage: " + USAGE
    low = [a.lower() for a in args]
    if low[0] == "history":
        return "history"
    if low == ["auto"]:
        return RouteChange(set_lane=True, lane=None, set_model=True, model=None)
    if len(args) == 1 and low[0] in efforts:
        return RouteChange(effort=low[0])
    if len(args) > 3:
        return "too many words. usage: " + USAGE
    change = RouteChange(set_lane=True, lane=low[0])
    rest = args[1:]
    if len(rest) == 2:
        if low[2] not in efforts:
            return f"unknown effort `{rest[1]}` (choose: {', '.join(efforts)})"
        return RouteChange(True, low[0], True, None if low[1] in ("default", "auto", "none") else rest[0], low[2])
    if len(rest) == 1:
        if low[1] in efforts:
            return RouteChange(True, low[0], effort=low[1])
        return RouteChange(True, low[0], True, None if low[1] in ("default", "auto", "none") else rest[0])
    return change


def format_route_status(lane: str | None, model: str | None, mode: str, effort: str, ladder: str) -> str:
    """What the next turn will use, and what is fixed by you versus left to the router."""
    who = f"{BOLD}{C_ACCENT}{lane}{RESET} {C_MUTED}(pinned){RESET}" if lane else f"{C_TEXT}auto{RESET} {C_MUTED}(router picks per turn){RESET}"
    rows = [
        f"  {C_MUTED}lane  {RESET} {who}",
        f"  {C_MUTED}model {RESET} {C_TEXT}{model}{RESET} {C_MUTED}(pinned){RESET}" if model
        else f"  {C_MUTED}model {RESET} {C_TEXT}lane default{RESET}",
        f"  {C_MUTED}effort{RESET} {C_TEXT}{effort}{RESET}   {C_MUTED}mode{RESET} {C_TEXT}{mode}{RESET}",
        f"  {C_MUTED}ladder{RESET} {C_TEXT}{ladder}{RESET}",
        f"  {C_MUTED}{USAGE}{RESET}",
    ]
    return "\n".join(rows)


def parse_history_count(args: list[str], default: int = 10) -> int:
    """N from `/route history [N]`, clamped to 1..100."""
    if len(args) > 1 and args[1].isdigit():
        return max(1, min(100, int(args[1])))
    return default


def format_switch_line(old: str, new: str, model: str | None = None, reason: str = "") -> str:
    """One dim line printed live when a turn moves to another lane."""
    old, new = lane_name(old), lane_name(new)
    target = f"{new} · {model}" if model else new
    why = f" {C_MUTED}({reason}){RESET}" if reason else ""
    return f"  {C_MUTED}⇄ switching {old} →{RESET} {BOLD}{C_ACCENT}{target}{RESET}{why}"


def format_route_history(rows, n: int) -> str:
    """The last `n` model calls: when, lane, model, role and the reason the lane was picked (oldest first)."""
    rows = list(rows)[-n:]
    if not rows:
        return f"  {C_MUTED}no turns logged yet{RESET}"
    out = []
    for r in rows:
        when = (r.timestamp or "")[5:16].replace("T", " ")
        role = "" if r.role == "primary" else f" {C_ACCENT}[{r.role}]{RESET}"
        why = f" {C_MUTED}{r.route_reason}{RESET}" if r.route_reason else ""
        out.append(f"  {C_MUTED}{when}{RESET} {C_TEXT}{lane_name(r.agent) or '':<12}{RESET} {r.model or 'lane default'}{role}{why}")
    return "\n".join(out)
