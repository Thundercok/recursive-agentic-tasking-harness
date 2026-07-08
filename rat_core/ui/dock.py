"""The live dock under the prompt: run progress, repo, context, quota, sessions."""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

from rat_core.engine import WakeupEngine
from rat_core.lanes import quota_pool
from rat_core.runtime import ActiveRunSnapshot, ExecutionManager, format_step_phrase
from rat_core.session import SessionManager, session_key
from rat_core.ui.text import _read_git_branch, short_paths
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
    _vis_len,
)
from rat_core.style import BOLD, RESET

_TOOLBAR_TTL_SECONDS = 2.0
_QUOTA_TTL_SECONDS = 30.0
_TOOLBAR_CACHE: dict[str, object] = {"key": None, "ts": 0.0, "base": None, "score": 100, "quota_key": None, "quota_ts": 0.0, "quota_row": ""}
_STEPS_EXPANDED: bool = True


def live_steps_enabled() -> bool:
    """Print each tool call in the scrollback as it happens (default). WAKEUP_LIVE_STEPS=0 folds them into one
    summary line, and the dock shows them as a tree (^E) instead."""
    return os.environ.get("WAKEUP_LIVE_STEPS", "1") != "0"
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
        repo_row, ctx_row = _TOOLBAR_CACHE["base"]  # type: ignore[misc]
        health_score = int(_TOOLBAR_CACHE.get("score") or 100)  # type: ignore[arg-type]
    else:
        turns = engine.store.load_turns(cwd, chat_id=chat_id)
        health = engine.assess_chat_health(turns, lane=pinned_agent)
        health_score = health.score
        repo_row = _dock_repo_row(cwd)
        ctx_row = _dock_context_row(health)
        _TOOLBAR_CACHE["key"] = cache_key
        _TOOLBAR_CACHE["ts"] = now
        _TOOLBAR_CACHE["base"] = (repo_row, ctx_row)
        _TOOLBAR_CACHE["score"] = health_score

    skey = session_key(cwd, chat_id)
    wc = runtime.working_count() if runtime is not None else 0
    uc = sessions.unread_count() if sessions is not None else 0
    qc = len(sessions.list_queue(cwd, chat_id)) if sessions is not None else 0
    if wc > 0:
        set_terminal_title(f"rat · {cwd.name} · ● {wc} working")
    elif uc > 0:
        set_terminal_title(f"rat · {cwd.name} · ◆ {uc} unread")
    else:
        set_terminal_title(f"rat · {cwd.name} · ♥ {health_score}%")

    eff_agent = pinned_agent
    if not eff_agent:
        try:
            eff_agent = engine.choose_agent(allow_local_triage=False).agent
        except Exception:
            eff_agent = None
    active_pool = quota_pool(eff_agent, model)
    is_local = eff_agent == "ollama"
    quota_key = (id(engine), active_pool, is_local)
    if (
        _TOOLBAR_CACHE.get("quota_key") == quota_key
        and (now - float(_TOOLBAR_CACHE.get("quota_ts") or 0.0)) < _QUOTA_TTL_SECONDS
        and _TOOLBAR_CACHE.get("quota_row") is not None
    ):
        quota_row = str(_TOOLBAR_CACHE["quota_row"])
    else:
        quota_row = _dock_quota_row(engine, active=active_pool, is_local=is_local)
        _TOOLBAR_CACHE["quota_key"] = quota_key
        _TOOLBAR_CACHE["quota_ts"] = now
        _TOOLBAR_CACHE["quota_row"] = quota_row

    sep = f"  {C_RULE}│{RESET}  "
    sess_row = _dock_sessions_row(wc, uc, qc)
    one = sep.join(r.strip() for r in (repo_row, ctx_row, quota_row, sess_row) if r)
    if _vis_len(one) < cols - 1:  # wide screen: one line
        rows = [" " + one]
    else:  # at most two: who's working + where, then quota + context (its long "why" tail is cut first)
        pairs = ((sess_row, repo_row), (quota_row, ctx_row))
        rows = [_fit(" " + sep.join(r.strip() for r in pair if r), cols - 1) for pair in pairs if any(pair)]

    top_rule = f"{C_RULE}{'─' * max(40, cols - 1)}{RESET}"
    if runtime is not None and not live_steps_enabled():
        tree_lines = _running_tree(runtime, skey, now, cols)
        if tree_lines:
            return top_rule + "\n" + "\n".join(tree_lines + rows)
    return top_rule + "\n" + "\n".join(rows)


def _headline(snap: ActiveRunSnapshot, now: float, keys: str) -> str:
    spin = SPINNER_FRAMES[int(now * 10) % len(SPINNER_FRAMES)]
    if snap.focus:
        headline = f"Running {snap.focus}…"
    elif snap.steps:
        last_st = snap.steps[-1]
        headline = format_step_phrase(last_st.verb, last_st.summary, last_st.status == "running") + "…"
    else:
        headline = f"Thinking [{snap.agent}]…"
    return (f"  {C_ACCENT}{spin}{RESET} {C_BRIGHT}{BOLD}{short_paths(headline, Path.cwd())}{RESET}  "
            f"{C_MUTED}{_run_meter(snap, now)} {keys}{RESET}")


def running_line(runtime, skey: str, cols: int) -> str:
    """With steps printed inline: the spinner line, drawn just above the prompt so it reads as the
    next line of the scrollback. Empty when nothing runs."""
    snap = runtime.get_snapshot(skey) if runtime is not None else None
    if snap is None:
        return ""
    return _fit(_headline(snap, time.monotonic(), "(^C stop)"), cols - 1)


def _running_tree(runtime, skey: str, now: float, cols: int) -> list[str]:
    """With steps folded (WAKEUP_LIVE_STEPS=0): the spinner line and, on ^E, the last steps as a tree."""
    snap = runtime.get_snapshot(skey)
    if snap is None:
        return []
    lines = [_headline(snap, now, f"{'▾' if _STEPS_EXPANDED else '▸'}  (^E steps · ^C stop)")]
    has_preview = bool(snap.preview and snap.preview != "thinking…")
    if _STEPS_EXPANDED and snap.steps:
        vis_steps = snap.steps[-4:]
        for idx_s, st in enumerate(vis_steps):
            phrase = format_step_phrase(st.verb, st.summary, st.status == "running")
            col = C_TEXT if st.status == "running" else C_MUTED
            conn = "└─" if (idx_s == len(vis_steps) - 1 and not has_preview) else "├─"
            lines.append(f"  {C_RULE}{conn}{RESET} {col}{phrase} ›{RESET}")
    if has_preview:
        lines.append(f"  {C_RULE}└─{RESET} {C_ACCENT}▸{RESET} {C_TEXT}{snap.preview}{RESET}")
    return [_fit(t, cols - 1) for t in lines]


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


# What the bottom bar says about a chat's health, in plain words.
_HEALTH_WORDS = {
    "drifting": "getting long", "rot": "too long", "bloat": "too much context", "sludge": "old tool output",
    "thrashing": "edits going in circles", "spinning": "repeating itself", "topic_shift": "topic changed",
}


def _dock_context_row(health) -> str:
    cap_k = f"{health.token_cap // 1000}k"
    if health.turns == 0:
        return f" {C_MUTED}context{RESET} {C_OK}fresh chat{RESET} {C_MUTED}· {cap_k} cap{RESET}"
    tilde = "" if health.tokens_exact else "~"
    filled = max(0, min(10, round((health.last_tokens / max(1, health.token_cap)) * 10)))
    col = C_DANGER if health.level == "rot" else (C_WARN if health.level == "drifting" else C_OK)
    bar = f"{col}{'━' * filled}{C_RULE}{'─' * (10 - filled)}{RESET}"
    used = f"{tilde}{health.last_tokens // 1000}k/{cap_k}"
    state_lbl = _HEALTH_WORDS.get(health.syndrome if health.syndrome != "healthy" else health.level, health.level)
    state = f"{col}♥ {health.score}%{RESET}" + (f" {col}{state_lbl}{RESET}" if health.level != "ok" else "")
    tail = ""
    if health.level != "ok":
        cmd = health.recommended_cmd or ("/handoff" if health.level == "rot" else "")
        if cmd:
            tail = f"  {C_WARN}→ {cmd}{RESET}"
    elif health.est_turns_left is not None:
        tail = f"  {C_MUTED}~{health.est_turns_left} turns left{RESET}"
    why = _dock_why_row(health)
    return f" {C_MUTED}context{RESET} {bar} {C_TEXT}{used}{RESET}  {state}{tail}" + (f"  {C_MUTED}·{RESET} {why}" if why else "")


def _pool_quota(engine: WakeupEngine, pool: str) -> tuple[float | None, float | None, bool]:
    """(7d left %, 5h left %, exact) for one quota pool; exact means synced in the last 10 minutes
    with nothing estimated on top."""
    store = engine.store
    if pool == "claude":
        try:
            h5, d7 = store.read_claude_limits()
        except Exception:
            h5, d7 = None, None
        age = store.claude_limits_age()
        return d7, h5, age is not None and age < 600
    try:
        d7, h5 = store.effective_agy_quota(pool)
    except Exception:
        d7, h5 = None, None
    raw = store.read_agy_limits()
    entry = raw.get(pool) if isinstance(raw.get(pool), dict) else {}
    exact = (
        int(entry.get("spent_tokens") or 0) == 0
        and isinstance(entry.get("updated_at"), (int, float))
        and (time.time() - float(entry["updated_at"])) < 600
    )
    return d7, h5, exact


def _pct_col(v: float) -> str:
    return C_DANGER if v < 15 else (C_WARN if v < 40 else C_OK)


def _pct_pair(d7: float | None, h5: float | None, exact: bool) -> tuple[str, str]:
    """('20%/90%', color of the lower one); '~' marks estimates."""
    tilde = "" if exact else "~"
    vals = [v for v in (d7, h5) if v is not None]
    d7_s = f"{tilde}{d7:.0f}%" if d7 is not None else "—"
    h5_s = f"{tilde}{h5:.0f}%" if h5 is not None else "—"
    return f"{d7_s}/{h5_s}", _pct_col(min(vals)) if vals else C_MUTED


def _dock_quota_row(engine: WakeupEngine, active: str | None = None, *, is_local: bool = False) -> str:
    """Compact live 7d/5h remaining quota row for the selected or currently routed pool."""
    if is_local:
        return f" {C_MUTED}quota   local · no quota{RESET}"
    if not active:
        return ""
    d7, h5, exact = _pool_quota(engine, active)
    if d7 is None and h5 is None:
        return f" {C_MUTED}quota{RESET}   {C_TEXT}{active}{RESET} {C_WARN}not synced{RESET}  {C_MUTED}(/quota sync){RESET}"
    pair, col = _pct_pair(d7, h5, exact)
    sync_hint = "" if exact else f" {C_MUTED}· /quota sync{RESET}"
    return (f" {C_MUTED}quota{RESET}   {C_TEXT}{active}{RESET} {BOLD}{col}{pair}{RESET} {C_MUTED}· 7d/5h{RESET}"
            f"{_eta_text(engine, active, d7, h5)}{sync_hint}")


def _eta_text(engine: WakeupEngine, pool: str, d7: float | None, h5: float | None) -> str:
    """' · out in ~40m' when the recent pace empties the pool within 5 hours; also records this reading."""
    store = engine.store
    try:
        store.record_quota_sample(pool, h5, d7)
        eta = store.quota_eta(pool)
    except Exception:
        return ""
    if eta is None or eta >= 5 * 3600:
        return ""
    m = max(1, round(eta / 60))
    txt = f"~{m}m" if m < 60 else f"~{m // 60}h{m % 60:02d}m".replace("h00m", "h")
    return f" {C_MUTED}·{RESET} {C_DANGER if eta < 1800 else C_WARN}out in {txt}{RESET}"


def selected_quota_line(engine: WakeupEngine, agent: str | None, model: str | None) -> str:
    """One line for the agent picker: which quota the entry under the cursor uses and how much is left."""
    if not agent:
        return ""
    pool = quota_pool(agent, model)
    if pool is None:
        return f"{C_MUTED}local · no quota{RESET}" if agent == "ollama" else ""
    d7, h5, exact = _pool_quota(engine, pool)
    if d7 is None and h5 is None:
        return f"{C_MUTED}uses{RESET} {BOLD}{C_BRIGHT}{pool}{RESET} {C_MUTED}quota · not synced (/quota sync){RESET}"
    pair, col = _pct_pair(d7, h5, exact)
    return f"{C_MUTED}uses{RESET} {BOLD}{C_BRIGHT}{pool}{RESET} {C_MUTED}quota ·{RESET} {BOLD}{col}{pair}{RESET} {C_MUTED}left (7d/5h){RESET}"


def _dock_why_row(health) -> str:
    """Why the chat is unhealthy, in health.py's own words; hidden while the chat is fine."""
    if health.level == "ok" or not health.reason:
        return ""
    reasons = [r.strip() for r in health.reason.split(";") if r.strip()]
    col = C_DANGER if health.level == "rot" else C_WARN
    return f"{col}" + f"{RESET} {C_MUTED}·{RESET} {col}".join(reasons) + f"{RESET}"


def _dock_sessions_row(working: int, unread: int, queued: int) -> str:
    parts = []
    if working:
        parts.append(f"{C_ACCENT}● {working} working{RESET}")
    if unread:
        parts.append(f"{C_OK}◆ {unread} unread{RESET}  {C_MUTED}(^O){RESET}")
    if queued:
        parts.append(f"{C_WARN}{queued} queued{RESET}  {C_MUTED}(/queue){RESET}")
    return (" " + f"  {C_MUTED}·{RESET}  ".join(parts)) if parts else ""
