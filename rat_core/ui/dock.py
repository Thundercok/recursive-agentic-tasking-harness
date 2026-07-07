"""The live dock under the prompt: run progress, repo, context, quota, sessions."""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

from rat_core.engine import WakeupEngine
from rat_core.runtime import ActiveRunSnapshot, ExecutionManager, format_step_phrase
from rat_core.session import SessionManager, session_key
from rat_core.ui.text import _read_git_branch
from rat_core.ui.theme import (
    C_ACCENT,
    C_BRIGHT,
    C_DANGER,
    C_MUTED,
    C_OK,
    C_RULE,
    C_TEXT,
    C_WARN,
    SPINNER_FRAMES,
    _fit,
    _format_duration,
)
from rat_core.style import BOLD, RESET

_TOOLBAR_TTL_SECONDS = 2.0
_QUOTA_TTL_SECONDS = 30.0
_TOOLBAR_CACHE: dict[str, object] = {"key": None, "ts": 0.0, "base": None, "score": 100, "quota_key": None, "quota_ts": 0.0, "quota_row": ""}
_STEPS_EXPANDED: bool = True
_LAST_TERM_TITLE: str = ""


def set_terminal_title(title: str) -> None:
    global _LAST_TERM_TITLE
    if os.environ.get("WAKEUP_NO_TITLE") == "1":
        return
    out = getattr(sys, "__stdout__", None)
    if out is None or not out.isatty():
        return
    if title == _LAST_TERM_TITLE:
        return
    _LAST_TERM_TITLE = title
    try:
        out.write(f"\033]0;{title}\007")
        out.flush()
    except Exception:
        pass


def _invalidate_toolbar_cache() -> None:
    _TOOLBAR_CACHE["key"] = None
    _TOOLBAR_CACHE["ts"] = 0.0
    _TOOLBAR_CACHE["base"] = None
    _TOOLBAR_CACHE["score"] = 100
    _TOOLBAR_CACHE["quota_key"] = None
    _TOOLBAR_CACHE["quota_ts"] = 0.0
    _TOOLBAR_CACHE["quota_row"] = ""


def _keycap(k: str, lbl: str) -> str:
    return f"{C_TEXT}{k}{RESET} {C_MUTED}{lbl}{RESET}"


def _quiet_hint(quiet_s: float, elapsed_s: float) -> str:
    """What to say when the agent has shown no sign of life for `quiet_s` seconds.

    Return "" while the run looks alive. `elapsed_s` is the whole turn's age so far.
    The caller colors the result and places it after the step counter.
    """
    # Agents routinely think silently for 20-40s before a big edit, and longer late in a big turn,
    # so the bar rises with the turn's age: 30s early on, up to 90s once the turn is 10 min old.
    threshold = min(90.0, max(30.0, elapsed_s * 0.15))
    if quiet_s < threshold:
        return ""
    label = f"quiet {_format_duration(quiet_s).replace('.0s', 's')}"
    return f"{label} · ^C?" if quiet_s >= 180 else label


def _run_meter(snap: ActiveRunSnapshot, now: float) -> str:
    """'3m 10s · ~42k tok · step 7 · quiet 50s' for the running headline."""
    elapsed = now - snap.started_at
    parts = [_format_duration(elapsed)]
    if snap.tokens:
        tilde = "" if snap.tokens_exact else "~"
        parts.append(f"{tilde}{snap.tokens / 1000:.0f}k tok" if snap.tokens >= 1000 else f"{tilde}{snap.tokens} tok")
    if snap.step:
        parts.append(f"step {snap.step}")
    meter = " · ".join(parts)
    quiet = _quiet_hint(now - snap.last_activity_at, elapsed) if snap.last_activity_at else ""
    return f"{meter} · {C_WARN}{quiet}{C_MUTED}" if quiet else meter


def _format_toolbar(
    engine: WakeupEngine,
    pinned_agent: str | None,
    chat_id: str,
    mode: str = "build",
    model: str | None = None,
    effort: str = "medium",
    *,
    project_dir: Path | None = None,
    runtime: ExecutionManager | None = None,
    sessions: SessionManager | None = None,
) -> str:
    cwd = (project_dir or Path.cwd()).resolve()
    now = time.monotonic()
    cols = shutil.get_terminal_size((100, 24)).columns
    cache_key = (id(engine), str(cwd), pinned_agent, chat_id, mode, model, effort)
    if (
        _TOOLBAR_CACHE["key"] == cache_key
        and _TOOLBAR_CACHE["base"] is not None
        and (now - float(_TOOLBAR_CACHE["ts"])) < _TOOLBAR_TTL_SECONDS
    ):
        repo_row, ctx_row, why_row = _TOOLBAR_CACHE["base"]  # type: ignore[misc]
        health_score = int(_TOOLBAR_CACHE.get("score") or 100)  # type: ignore[arg-type]
    else:
        turns = engine.store.load_turns(cwd, chat_id=chat_id)
        health = engine.assess_chat_health(turns, lane=pinned_agent)
        health_score = health.score
        repo_row = _dock_repo_row(cwd)
        ctx_row = _dock_context_row(health)
        why_row = _dock_why_row(health)
        _TOOLBAR_CACHE["key"] = cache_key
        _TOOLBAR_CACHE["ts"] = now
        _TOOLBAR_CACHE["base"] = (repo_row, ctx_row, why_row)
        _TOOLBAR_CACHE["score"] = health_score

    skey = session_key(cwd, chat_id)
    wc = runtime.working_count() if runtime is not None else 0
    uc = sessions.unread_count() if sessions is not None else 0
    qc = len(sessions.list_queue(cwd, chat_id)) if sessions is not None else 0
    if wc > 0:
        set_terminal_title(f"wakeup · {cwd.name} · ● {wc} working")
    elif uc > 0:
        set_terminal_title(f"wakeup · {cwd.name} · ◆ {uc} unread")
    else:
        set_terminal_title(f"wakeup · {cwd.name} · ♥ {health_score}%")

    if (
        _TOOLBAR_CACHE.get("quota_key") == id(engine)
        and (now - float(_TOOLBAR_CACHE.get("quota_ts") or 0.0)) < _QUOTA_TTL_SECONDS
        and _TOOLBAR_CACHE.get("quota_row")
    ):
        quota_row = str(_TOOLBAR_CACHE["quota_row"])
    else:
        quota_row = _dock_quota_row(engine)
        _TOOLBAR_CACHE["quota_key"] = id(engine)
        _TOOLBAR_CACHE["quota_ts"] = now
        _TOOLBAR_CACHE["quota_row"] = quota_row

    rows = [repo_row, ctx_row]
    if quota_row:
        rows.append(quota_row)
    if why_row:
        rows.append(why_row)
    sess = _dock_sessions_row(wc, uc, qc)
    if sess:
        rows.append(sess)
    rows = [_fit(r, cols - 1) for r in rows]

    top_rule = f"{C_RULE}{'─' * max(40, cols - 1)}{RESET}"
    if runtime is not None:
        snap = runtime.get_snapshot(skey)
        if snap is not None:
            spin = SPINNER_FRAMES[int(now * 10) % len(SPINNER_FRAMES)]
            arrow = "▾" if _STEPS_EXPANDED else "▸"
            if snap.focus:
                headline = f"Running {snap.focus}…"
            elif snap.steps:
                last_st = snap.steps[-1]
                headline = format_step_phrase(last_st.verb, last_st.summary, last_st.status == "running") + "…"
            else:
                headline = f"Thinking [{snap.agent}]…"

            tree_lines: list[str] = [
                f"  {C_ACCENT}{spin}{RESET} {C_BRIGHT}{BOLD}{headline}{RESET}  "
                f"{C_MUTED}{_run_meter(snap, now)} {arrow}  (^E steps · ^C stop){RESET}"
            ]
            if _STEPS_EXPANDED and snap.steps:
                vis_steps = snap.steps[-4:]
                has_preview = bool(snap.preview and snap.preview != "thinking…")
                for idx_s, st in enumerate(vis_steps):
                    phrase = format_step_phrase(st.verb, st.summary, st.status == "running")
                    col = C_TEXT if st.status == "running" else C_MUTED
                    conn = "└─" if (idx_s == len(vis_steps) - 1 and not has_preview) else "├─"
                    tree_lines.append(f"  {C_RULE}{conn}{RESET} {col}{phrase} ›{RESET}")
            if snap.preview and snap.preview != "thinking…":
                tree_lines.append(f"  {C_RULE}└─{RESET} {C_ACCENT}▸{RESET} {C_TEXT}{snap.preview}{RESET}")
            tree_lines = [_fit(t, cols - 1) for t in tree_lines]
            return top_rule + "\n" + "\n".join(tree_lines + rows)
    return top_rule + "\n" + "\n".join(rows)


def _git_changes(cwd: Path) -> tuple[int, int, int] | None:
    """(changed files incl. untracked, inserted lines, deleted lines) vs HEAD, or None outside git."""
    try:
        st = subprocess.run(["git", "status", "--porcelain"], cwd=cwd, capture_output=True, text=True, timeout=1)
        if st.returncode != 0:
            return None
        files = sum(1 for ln in st.stdout.splitlines() if ln.strip())
        ns = subprocess.run(["git", "diff", "--numstat", "HEAD"], cwd=cwd, capture_output=True, text=True, timeout=1)
        ins = dels = 0
        for ln in ns.stdout.splitlines():
            a, d, *_ = ln.split("\t") + ["", ""]
            ins += int(a) if a.isdigit() else 0
            dels += int(d) if d.isdigit() else 0
        return files, ins, dels
    except (OSError, subprocess.SubprocessError):
        return None


def _dock_repo_row(cwd: Path) -> str:
    branch = _read_git_branch(cwd)
    loc = f" {C_BRIGHT}{BOLD}{cwd.name}{RESET}"
    if not branch:
        return loc
    row = f"{loc} {C_MUTED}⎇ {branch}{RESET}"
    ch = _git_changes(cwd)
    if ch is None:
        return row
    files, ins, dels = ch
    if files == 0:
        return f"{row}  {C_MUTED}· clean{RESET}"
    return f"{row}  {C_MUTED}·{RESET} {C_TEXT}{files} changed{RESET} {C_OK}+{ins}{RESET} {C_DANGER}−{dels}{RESET}  {C_MUTED}(/diff){RESET}"


def _dock_context_row(health) -> str:
    cap_k = f"{health.token_cap // 1000}k"
    if health.turns == 0:
        return f" {C_MUTED}context{RESET} {C_OK}fresh chat{RESET} {C_MUTED}· {cap_k} cap{RESET}"
    tilde = "" if health.tokens_exact else "~"
    filled = max(0, min(10, round((health.last_tokens / max(1, health.token_cap)) * 10)))
    col = C_DANGER if health.level == "rot" else (C_WARN if health.level == "drifting" else C_OK)
    bar = f"{col}{'━' * filled}{C_RULE}{'─' * (10 - filled)}{RESET}"
    used = f"{tilde}{health.last_tokens // 1000}k/{cap_k}"
    state_lbl = health.syndrome if health.syndrome != "healthy" else health.level
    state = f"{col}♥ {health.score}%{RESET}" + (f" {col}{state_lbl}{RESET}" if health.level != "ok" else "")
    tail = ""
    if health.level != "ok":
        cmd = health.recommended_cmd or ("/handoff" if health.level == "rot" else "")
        if cmd:
            tail = f"  {C_WARN}→ {cmd}{RESET}"
    elif health.est_turns_left is not None:
        tail = f"  {C_MUTED}~{health.est_turns_left} turns left{RESET}"
    return f" {C_MUTED}context{RESET} {bar} {C_TEXT}{used}{RESET}  {state}{tail}"


def _dock_quota_row(engine: WakeupEngine) -> str:
    """Compact live 7d/5h remaining quota row for active lanes (cached 30s, refreshed on turn/sync)."""
    parts: list[str] = []

    def _pct_col(v: float) -> str:
        return C_DANGER if v < 15 else (C_WARN if v < 40 else C_OK)

    def _fmt(name: str, d7: float | None, h5: float | None, tilde: str = "") -> str | None:
        if d7 is None and h5 is None:
            return None
        vals = [v for v in (d7, h5) if v is not None]
        col = _pct_col(min(vals))
        d7_s = f"{tilde}{d7:.0f}%" if d7 is not None else "—"
        h5_s = f"{tilde}{h5:.0f}%" if h5 is not None else "—"
        return f"{C_TEXT}{name}{RESET} {col}{d7_s}/{h5_s}{RESET}"

    raw_agy = engine.store.read_agy_limits()
    now_s = time.time()
    for lane in ("agy-claude", "agy-gemini"):
        try:
            d7, h5 = engine.store.effective_agy_quota(lane)
        except Exception:
            d7, h5 = None, None
        entry = raw_agy.get(lane) if isinstance(raw_agy.get(lane), dict) else {}
        fresh_exact = (
            int(entry.get("spent_tokens") or 0) == 0
            and isinstance(entry.get("updated_at"), (int, float))
            and (now_s - float(entry["updated_at"])) < 600
        )
        item = _fmt(lane, d7, h5, "" if fresh_exact else "~")
        if item:
            parts.append(item)

    try:
        h5_c, d7_c = engine.store.read_claude_limits()
    except Exception:
        h5_c, d7_c = None, None
    c_age = engine.store.claude_limits_age()
    c_item = _fmt("claude", d7_c, h5_c, "" if (c_age is not None and c_age < 600) else "~")
    if c_item:
        parts.append(c_item)

    if not parts:
        return f" {C_MUTED}quota   not synced yet  (/quota sync){RESET}"
    return f" {C_MUTED}quota{RESET}   {C_MUTED}7d/5h{RESET}  " + f" {C_MUTED}·{RESET} ".join(parts) + f"  {C_MUTED}(/quota sync){RESET}"


def _dock_why_row(health) -> str:
    """Why the chat is unhealthy, in health.py's own words; hidden while the chat is fine."""
    if health.level == "ok" or not health.reason:
        return ""
    reasons = [r.strip() for r in health.reason.split(";") if r.strip()]
    col = C_DANGER if health.level == "rot" else C_WARN
    return f" {C_MUTED}why{RESET}     {col}" + f"{RESET} {C_MUTED}·{RESET} {col}".join(reasons) + f"{RESET}"


def _dock_sessions_row(working: int, unread: int, queued: int) -> str:
    parts = []
    if working:
        parts.append(f"{C_ACCENT}● {working} working{RESET}")
    if unread:
        parts.append(f"{C_OK}◆ {unread} unread{RESET}  {C_MUTED}(^O){RESET}")
    if queued:
        parts.append(f"{C_WARN}{queued} queued{RESET}  {C_MUTED}(/queue){RESET}")
    return (" " + f"  {C_MUTED}·{RESET}  ".join(parts)) if parts else ""
