"""/route: read and set the lane, model and effort in one line."""
from __future__ import annotations

from dataclasses import dataclass

from rat.style import BOLD, C_ACCENT, C_MUTED, C_TEXT, RESET

USAGE = "/route [auto | <lane> [model|default] [effort] | <effort>]"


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
