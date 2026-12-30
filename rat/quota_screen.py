"""The quota screen: per pool, what is left, when each window reopens, and how long a blocked pool takes to recover.

Pure data in, text out. `build_quota_report` reads the caches through the store; `quota_lines` formats them.
"""
from __future__ import annotations

import json
import time
from dataclasses import dataclass
from pathlib import Path

from rat.config import WakeupConfig
from rat.lanes import LANES, quota_pool
from rat.store import WorkspaceStore
from rat.style import BOLD, C_BRIGHT, C_DANGER, C_ERROR, C_MUTED, C_OK, C_WARN, RESET

POOLS: tuple[str, ...] = ("claude", "agy-claude", "agy-gemini")
POOL_TITLES: dict[str, str] = {
    "claude": "Claude Code",
    "agy-claude": "Antigravity · Claude",
    "agy-gemini": "Antigravity · Gemini",
}
_FIVE_HOURS_S = 5 * 3600
_BAR_CELLS = 10


@dataclass(frozen=True)
class PoolQuota:
    pool: str
    d7_rem: float | None
    h5_rem: float | None
    source: str                  # "exact" (Claude CLI event) · "estimated" (Antigravity /usage + spend) · "none"
    age_s: int | None            # seconds since the reading was taken
    spent_tokens: int            # Antigravity tokens counted since the last sync; 0 for Claude
    d7_reset_in: float | None    # seconds until the weekly window reopens; None when unknown
    h5_reset_in: float | None    # seconds until the 5h window reopens
    h5_reset_exact: bool         # False when the 5h reopen time is estimated from the reading's age
    eta_s: float | None          # seconds until empty at the recent pace; None when no measurable drop
    lanes: tuple[str, ...]
    floor: int

    @property
    def status(self) -> str:
        if self.d7_rem is None and self.h5_rem is None:
            return "unsynced"
        if (self.d7_rem is not None and self.d7_rem <= 0) or (self.h5_rem is not None and self.h5_rem <= 0):
            return "blocked"
        if (self.d7_rem is not None and self.d7_rem < self.floor) or (self.h5_rem is not None and self.h5_rem < self.floor):
            return "low"
        return "ok"

    @property
    def recover_in(self) -> float | None:
        """Seconds until the window that blocks this pool reopens; None when not blocked or the time is unknown."""
        if self.status != "blocked":
            return None
        if self.d7_rem is not None and self.d7_rem <= 0:
            return self.d7_reset_in  # the week gates everything, so the 5h window cannot help
        return self.h5_reset_in


def _read_json(path: Path) -> dict:
    try:
        d = json.loads(path.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except Exception as exc:
        from rat.log import warn
        warn("rat.quota_screen: %s", exc, once="rat.quota_screen:66")
        return {}


def _until(ts: object, now: float) -> float | None:
    if isinstance(ts, (int, float)):
        return max(0.0, float(ts) - now)
    return None


def build_quota_report(store: WorkspaceStore, cfg: WakeupConfig, now: float | None = None) -> list[PoolQuota]:
    """One PoolQuota per pool. Records the current reading as a pace sample, as the dock does."""
    now = time.time() if now is None else now
    claude_raw = _read_json(cfg.claude_limits_file)
    agy_raw = store.read_agy_limits()
    out: list[PoolQuota] = []
    for pool in POOLS:
        lanes = tuple(ln.name for ln in LANES if quota_pool(ln.name) == pool)
        if pool == "claude":
            h5, d7 = store.read_claude_limits()
            upd = claude_raw.get("updated_at")
            age = max(0, int(now - upd)) if isinstance(upd, (int, float)) else None
            source = "exact" if (h5 is not None or d7 is not None) else "none"
            spent = 0
            d7_reset = _until(claude_raw.get("seven_day_resets_at"), now)
            h5_reset = _until(claude_raw.get("five_hour_resets_at"), now)
            h5_exact = h5_reset is not None
        else:
            d7, h5 = store.effective_agy_quota(pool)
            entry = agy_raw.get(pool) if isinstance(agy_raw.get(pool), dict) else {}
            upd = entry.get("updated_at")
            age = max(0, int(now - upd)) if isinstance(upd, (int, float)) else None
            source = "estimated" if d7 is not None else "none"
            spent = int(entry.get("spent_tokens") or 0)
            # `agy /usage` prints when each window reopens; syncs before that change, and manual /quota writes, have none.
            d7_reset = _until(entry.get("seven_day_resets_at"), now)
            h5_reset = _until(entry.get("five_hour_resets_at"), now)
            h5_exact = h5_reset is not None
            if h5_reset is None and age is not None and h5 is not None:
                # Same rule as effective_agy_quota: without a printed time, the 5h window reopens 5h after the reading.
                h5_reset = max(0.0, _FIVE_HOURS_S - age)
        store.record_quota_sample(pool, h5, d7, now=now)
        out.append(
            PoolQuota(
                pool=pool,
                d7_rem=d7,
                h5_rem=h5,
                source=source,
                age_s=age,
                spent_tokens=spent,
                d7_reset_in=d7_reset,
                h5_reset_in=h5_reset,
                h5_reset_exact=h5_exact,
                eta_s=store.quota_eta(pool, now=now),
                lanes=lanes,
                floor=cfg.quota_floor_pct,
            )
        )
    return out


def fmt_duration(seconds: float | None) -> str:
    """'<1m', '42m', '2h10m', '3d 4h'; '?' when unknown."""
    if seconds is None:
        return "?"
    s = int(round(seconds))
    if s < 60:
        return "<1m"
    m = s // 60
    if m < 60:
        return f"{m}m"
    h, mm = divmod(m, 60)
    if h < 24:
        return f"{h}h{mm:02d}m" if mm else f"{h}h"
    d, hh = divmod(h, 24)
    return f"{d}d {hh}h" if hh else f"{d}d"


def clock_time(seconds: float) -> str:
    """The local time that many seconds from now: '04:20', or 'Sat 04:20' on another day."""
    now = time.time()
    at, today = time.localtime(round(now + seconds)), time.localtime(now)
    return time.strftime("%H:%M" if at[:3] == today[:3] else "%a %H:%M", at)


def _pct_color(v: float) -> str:
    return C_ERROR if v < 15 else (C_WARN if v < 40 else C_OK)


def _bar(v: float | None) -> str:
    if v is None:
        return C_MUTED + "░" * _BAR_CELLS + RESET
    filled = round(max(0.0, min(100.0, v)) / 100 * _BAR_CELLS)
    return _pct_color(v) + "█" * filled + C_MUTED + "░" * (_BAR_CELLS - filled) + RESET


def _window_row(label: str, rem: float | None, reset_in: float | None, approx: bool) -> str:
    if rem is None:
        return f"  {label}  {_bar(None)}  {C_MUTED}not synced{RESET}"
    pct = f"{_pct_color(rem)}{BOLD}{rem:.0f}%{RESET} left"
    if rem >= 100:
        when = f"{C_MUTED}full{RESET}"
    elif reset_in is None:
        when = f"{C_MUTED}reopens: unknown{RESET}"
    elif approx:
        when = f"{C_MUTED}reopens within {fmt_duration(reset_in)}{RESET}"
    else:
        when = f"{C_MUTED}reopens in {fmt_duration(reset_in)}{RESET}"
    return f"  {label}  {_bar(rem)}  {pct:<22} {when}"


def _age_text(age: int | None) -> str:
    return f"{fmt_duration(age)} ago" if age is not None else "never"


def used_up_note(store: WorkspaceStore, cfg: WakeupConfig, pool: str) -> str:
    """What /status says of a pool that /quota calls blocked; "" for one that is not. One rule for both screens: they
    said "burning credits" and "blocked" of the same pool at the same time."""
    q = next((p for p in build_quota_report(store, cfg) if p.pool == pool), None)
    if q is None or q.status != "blocked":
        return ""
    back = f"back in {fmt_duration(q.recover_in)}" if q.recover_in is not None else "back time unknown"
    credits = store.read_credits() if pool != "claude" else None
    return f"used up · {back}" + (f" · ~{credits:,} AI credits left" if credits else "")


def _summary(pools: list[PoolQuota]) -> str:
    blocked = [p for p in pools if p.status == "blocked"]
    low = [p for p in pools if p.status == "low"]
    unsynced = [p for p in pools if p.status == "unsynced"]
    if blocked:
        parts = []
        for p in blocked:
            back = f"back in {fmt_duration(p.recover_in)}" if p.recover_in is not None else "back time unknown"
            parts.append(f"{p.pool} {back}")
        return f"{C_DANGER}{BOLD}Blocked:{RESET} " + " · ".join(parts)
    if low:
        return f"{C_WARN}Low:{RESET} " + ", ".join(p.pool for p in low)
    if unsynced:
        return f"{C_MUTED}Not synced:{RESET} " + ", ".join(p.pool for p in unsynced) + f" {C_MUTED}(run /quota sync){RESET}"
    return f"{C_OK}All pools ok.{RESET}"


def _pool_block(p: PoolQuota) -> list[str]:
    badge = {
        "ok": f"{C_OK}● ok{RESET}",
        "low": f"{C_WARN}◐ low{RESET}",
        "blocked": f"{C_DANGER}✕ blocked{RESET}",
        "unsynced": f"{C_MUTED}○ unsynced{RESET}",
    }[p.status]
    lanes = ", ".join(p.lanes) if p.lanes else "—"
    lines = [f"{BOLD}{C_BRIGHT}{POOL_TITLES.get(p.pool, p.pool)}{RESET}  {badge}  {C_MUTED}lanes: {lanes}{RESET}"]
    lines.append(_window_row("7d", p.d7_rem, p.d7_reset_in, approx=False))
    lines.append(_window_row("5h", p.h5_rem, p.h5_reset_in, approx=not p.h5_reset_exact))
    if p.status == "blocked":
        if p.recover_in is not None:
            lines.append(f"  {C_DANGER}recovers in {fmt_duration(p.recover_in)}{RESET}")
        else:
            lines.append(f"  {C_DANGER}recovery time unknown{RESET}")
    if p.eta_s is not None and p.status != "blocked":
        lines.append(f"  {C_WARN}runs out in ~{fmt_duration(p.eta_s)} at recent pace{RESET}")
    src = {"exact": "exact", "estimated": "estimated", "none": "no reading"}[p.source]
    meta = f"source {src} · read {_age_text(p.age_s)}"
    if p.pool != "claude":
        meta += f" · {p.spent_tokens:,} tok spent since sync"
    lines.append(f"  {C_MUTED}{meta}{RESET}")
    return lines


def quota_lines(pools: list[PoolQuota], credits: int | None = None) -> tuple[str, list[str]]:
    """(summary, lines) for /quota; rat.commands.cmd_settings puts them in the shared layout."""
    lines: list[str] = []
    for p in pools:
        lines += ["", *_pool_block(p)]
    if credits is not None:
        lines += ["", f"{C_MUTED}AI credits left:{RESET} {BOLD}{credits:,}{RESET} {C_MUTED}(used once Antigravity is at 0%){RESET}"]
    return _summary(pools), [*lines, ""]


def quota_floor_reason(engine, lane: str, model: str | None = None) -> str:
    """Why `lane` should not spend now: its pool is under the quota floor or used up; "" when it may (or when the
    lane has no quota, or nothing is known)."""
    try:
        pool = quota_pool(lane, model)
        if not pool:
            return ""
        q = next((x for x in build_quota_report(engine.store, engine.cfg) if x.pool == pool), None)
        if q is None or q.status not in ("low", "blocked"):
            return ""
        left = " · ".join(f"{w} {v:.0f}% left" for w, v in (("7d", q.d7_rem), ("5h", q.h5_rem)) if v is not None)
        reopen = q.d7_reset_in if (q.d7_rem is not None and q.d7_rem < q.floor) else q.h5_reset_in
        when = f", reopens in {fmt_duration(reopen)}" if reopen is not None else ""
        return f"{pool} quota is under the {q.floor}% floor ({left}{when})"
    except Exception as exc:
        from rat.log import warn
        warn("rat.quota_screen: %s", exc, once="rat.quota_screen:241")
        return ""
