"""The live dock under the prompt: run progress, repo, context, quota, sessions."""
from __future__ import annotations

import shutil
import subprocess
import sys
import time
from pathlib import Path

from rat.config import env_first
from rat import notify
from rat.engine import WakeupEngine
from rat.lanes import quota_pool
from rat.runtime import ActiveRunSnapshot, ExecutionManager, format_step_phrase
from rat.session import SessionManager, session_key
from rat.ui.blocks import chat_tag
from rat.ui.text import _read_git_branch, short_paths
from rat.ui.theme import (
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
from rat.health import VERDICTS
from rat.style import BOLD, RESET

_TOOLBAR_TTL_SECONDS = 10.0  # cache hits clear on every turn/settings event, so this only bounds external writes
_QUOTA_TTL_SECONDS = 30.0
_TOOLBAR_CACHE: dict[str, object] = {"key": None, "ts": 0.0, "base": None, "score": 100, "quota_key": None, "quota_ts": 0.0, "quota_row": ""}
_STEPS_EXPANDED: bool = True


def live_steps_enabled() -> bool:
    """Steps are folded into one "Ran N steps" line per turn by default (the dock shows them as a tree, /steps
    expands them). RAT_LIVE_STEPS=1 (or the older WAKEUP_LIVE_STEPS) prints every tool call in the scrollback as it happens."""
    return env_first("RAT_LIVE_STEPS", "WAKEUP_LIVE_STEPS", default="0") == "1"


_LAST_TERM_TITLE: str = ""


def window_title(chat_title: str, project: str, *, working: int, unread: int, health: int) -> str:
    """The Terminal tab's title, chat first, since a narrow tab shows only its start."""
    state = f"● {working} working" if working else (f"◆ {unread} unread" if unread else f"♥ {health}%")
    return f"{chat_title or 'new chat'} · {project} · RAT · {state}"


from rat.ui.layout import set_terminal_title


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
    """'3m 10s · ~42k tok · step 7 · quiet 50s' for the running headline; first the graph's node, once past `do`."""
    elapsed = now - snap.started_at
    parts = [_format_duration(elapsed)]
    if snap.node not in ("", "do"):
        parts.insert(0, snap.node)
    ordered = snap.node.startswith("order")  # its node says how much of the limit is used; the rest must fit too
    if snap.tokens and not ordered:
        tilde = "" if snap.tokens_exact else "~"
        parts.append(f"{tilde}{snap.tokens / 1000:.0f}k tok" if snap.tokens >= 1000 else f"{tilde}{snap.tokens} tok")
    if snap.step and not ordered:
        parts.append(f"step {snap.step}")
    meter = " · ".join(parts)
    quiet = _quiet_hint(now - snap.last_activity_at, elapsed) if snap.last_activity_at else ""
    return f"{meter} · {C_WARN}{quiet}{C_MUTED}" if quiet else meter


_SEP = f"  {C_RULE}│{RESET}  "


def _dock_route_row(agent: str | None, model: str | None, mode: str, effort: str, reason: str, pinned: bool) -> str:
    """Which lane the next turn goes to, with its model, mode and effort; says why when routed automatically."""
    who = f"{BOLD}{C_BRIGHT}{agent}{RESET}" if agent else f"{C_MUTED}auto{RESET}"
    bits = [who]
    if model:
        bits.append(f"{C_TEXT}{model}{RESET}")
    bits.append(f"{C_ACCENT}{mode}{RESET}")
    bits.append(f"{C_TEXT}{'auto effort' if effort == 'auto' else effort}{RESET}")
    row = f" {C_MUTED}·{RESET} ".join(bits)
    if not pinned and reason:
        row += f"  {C_MUTED}({reason}){RESET}"
    return row


def _read_last_run(cfg, chat_key: str | None = None) -> dict | None:
    """The newest run-log entry, or with `chat_key` the newest of that exact chat. Reads only the file's tail.
    Runs logged without a chat_key (such as /tree or CLI `rat run`) must not bleed into a chat's dock alert."""
    import json

    try:
        with open(cfg.runlog_file, "rb") as fh:
            fh.seek(0, 2)
            size = fh.tell()
            fh.seek(max(0, size - 16384))
            lines = [ln for ln in fh.read().decode("utf-8", errors="ignore").splitlines() if ln.strip()]
    except OSError:
        return None
    for ln in reversed(lines):
        try:
            row = json.loads(ln)
        except ValueError:
            continue
        if not isinstance(row, dict):
            continue
        if chat_key is None or row.get("chat_key") == chat_key:
            return row
    return None


_UNREAD = object()


def _dock_last_run(cfg, last=_UNREAD) -> str:
    """The newest run: verdict, agent, time and tokens. Pass `last` to reuse one run-log read."""
    if last is _UNREAD:
        last = _read_last_run(cfg)
    if not last:
        return ""
    verdict = str(last.get("verdict") or "")
    icon, col = ("✓", C_OK) if verdict == "verified" else (("◐", C_WARN) if verdict == "low" else ("✕", C_DANGER))
    secs = last.get("seconds")
    tok = last.get("tokens")
    parts = [f"{col}{icon} {last.get('agent', '?')}{RESET}"]
    if isinstance(secs, (int, float)):
        parts.append(f"{secs:.0f}s")
    if isinstance(tok, int) and tok > 0:
        parts.append(f"{tok // 1000}k tok" if tok >= 1000 else f"{tok} tok")
    return f" {C_MUTED}·{RESET} ".join(parts)


def _last_run_alert(cfg, last=_UNREAD) -> str:
    """Alert only while the newest run failed; it clears when the next run is verified."""
    if last is _UNREAD:
        last = _read_last_run(cfg)
    if not last or last.get("verdict") in ("verified", "low", None, ""):
        return ""
    return f"{C_DANGER}✕ {last.get('agent', '?')} run failed{RESET} {C_MUTED}(/why){RESET}"


def _quota_alert(engine, pool: str | None) -> str:
    """Alert when the pool that the next turn uses is blocked."""
    if not pool:
        return ""
    d7, h5, _ = _pool_quota(engine, pool)
    if (d7 is not None and d7 <= 0) or (h5 is not None and h5 <= 0):
        return f"{C_DANGER}✕ {pool} blocked{RESET} {C_MUTED}·{RESET} {C_DANGER}{_recover_text(engine, pool)}{RESET}"
    return ""


def _watch_alert(engine: WakeupEngine, cwd: Path) -> str:
    """Alert when the watch sentinel failed on its latest run; the failure is kept in the chat notes (/state)."""
    from rat.watcher import load_watch_status

    st = load_watch_status(engine.store, cwd)
    if st is None or not st.enabled:
        return ""
    if st.state == "failed":
        det = f": {st.last_line[:36]}" if st.last_line else ""
        return f"{C_DANGER}✕ watch failed{det}{RESET} {C_MUTED}(/state){RESET}"
    if st.state == "running":
        return f"{C_ACCENT}◌ watch: {st.cmd[:24]}{RESET}"
    return ""


def _budget_alert(engine: WakeupEngine, cwd: Path, chat_id: str) -> str:
    """Alert at >=80% warn or >=100% exceeded of per-chat token budget.

    Summing spent tokens reloads every turn of the chat, so skip it when no cap is set; the caller
    keeps the result in the toolbar cache, which is invalidated on every turn and budget change."""
    from rat.budget_guard import evaluate_chat_budget, load_chat_budget

    cap = load_chat_budget(engine.store, cwd, chat_id).cap_tokens
    if cap is None or cap <= 0:
        return ""
    ev = evaluate_chat_budget(engine.store, cwd, chat_id)
    if ev.cap_tokens is None:
        return ""
    cap_k = _k(ev.cap_tokens)
    spent_k = _k(ev.spent_tokens)
    if ev.level == "exceeded":
        return f"{C_DANGER}✕ budget {ev.pct_used:.0f}% ({spent_k}/{cap_k}){RESET} {C_MUTED}(/budget){RESET}"
    if ev.level == "warn":
        return f"{C_WARN}⚠ budget {ev.pct_used:.0f}% ({spent_k}/{cap_k}){RESET} {C_MUTED}(/budget){RESET}"
    return ""


COMPACT_COLS = 120  # below this width the dock drops the context bar (text stays)
_SEP1 = f" {C_RULE}│{RESET} "  # between the parts of the one-line dock
_DROP_FIRST = ("route", "ctx", "project", "chats")  # when the line is too long, these go, in this order; quota and alerts stay


def dock_line(parts: list[tuple[str, str]], cols: int) -> str:
    """The whole compact dock: one line, at most `cols - 1` wide. `parts` are (kind, text) in display order; kinds
    are project, alert, branch, chats, route, ctx, quota. Too long: drop route, ctx, project, then chats; an alert is clipped so
    the quota still shows."""
    keep = [(k, v.strip()) for k, v in parts if v and v.strip()]
    width = cols - 2

    def total() -> int:
        return _vis_len(_SEP1.join(v for _, v in keep))

    for kind in _DROP_FIRST:
        if total() <= width:
            break
        keep = [(k, v) for k, v in keep if k != kind]
    if total() > width and keep and keep[0][0] == "alert":  # the project, the only part before it, is gone by now
        rest = _vis_len(_SEP1.join(v for _, v in keep[1:])) + 3 if len(keep) > 1 else 0
        keep[0] = ("alert", _fit(keep[0][1], max(16, width - rest)))
    return _fit(" " + _SEP1.join(v for _, v in keep), cols - 1)


_CHAT_WORDS = {"done": "done", "failed": "failed", "asks": "asks you", "blocked": "blocked", "check": "check failed",
               "capped": "capped", "busy": "busy", "standby": "standing by"}


def chats_segment(*, working: int = 0, unread_items: list[tuple[str, str]] | None = None, queued: int = 0,
                  jobs: int = 0, procs: int = 0, tasks: dict | None = None) -> str:
    """Other work, as counts in words: '● 1 working · ✗ 1 failed · ✓ 2 done ^O · 2 queued · 1 job'. Chats that
    need you come first; ^O opens them."""
    bits: list[str] = []
    if working:
        bits.append(f"{C_ACCENT}● {working} working{RESET}")
    if unread_items:
        counts: dict[str, int] = {}
        for _label, kind in unread_items:
            counts[kind] = counts.get(kind, 0) + 1
        marks = []
        for kind in sorted(counts, key=_unread_rank):
            glyph, colour = _UNREAD_MARKS.get(kind, _UNREAD_MARKS["done"])
            marks.append(f"{colour}{glyph} {counts[kind]} {_CHAT_WORDS.get(kind, kind)}{RESET}")
        bits.append(f" {C_MUTED}·{RESET} ".join(marks) + f" {C_MUTED}^O{RESET}")
    if tasks:
        active = sum(1 for ev in tasks.values() if ev.status == "pending")
        failed = sum(1 for ev in tasks.values() if ev.status == "failed")
        if active or failed:
            bits.append(f"{C_MUTED}steps{RESET}" + (f" {C_ACCENT}● {active} active{RESET}" if active else "")
                        + (f" {C_DANGER}✗ {failed} failed{RESET}" if failed else ""))
    if queued:
        bits.append(f"{C_WARN}{queued} queued{RESET}")
    if jobs:
        bits.append(f"{C_ACCENT}{jobs} job{'s' if jobs != 1 else ''}{RESET}")
    if procs:
        bits.append(f"{C_MUTED}{procs} proc{RESET}")
    return f" {C_MUTED}·{RESET} ".join(bits)


def route_segment(agent: str | None, model: str | None) -> str:
    """The pinned model, short ('sonnet'); "" when none is pinned, since the quota part already names the lane.
    Mode and effort are on the prompt."""
    from rat.ui.text import _short_model_name

    return f"{C_TEXT}{_short_model_name(model)}{RESET}" if _short_model_name(model) else ""


def _status_line(segments: dict[str, str], cols: int) -> str:
    """One status line: all segments with the separator, dropping the least important ones
    (route, then run) when the terminal is too narrow for everything."""
    order = ["repo", "route", "context", "quota", "run"]
    segs = {k: v.strip() for k, v in segments.items() if v and v.strip()}
    keep = [k for k in order if k in segs]
    for drop in ("route", "run", "repo"):
        if _vis_len(_SEP.join(segs[k] for k in keep)) <= cols - 2:
            break
        if drop in keep:
            keep.remove(drop)
    line = _SEP.join(segs[k] for k in keep)
    return _fit(" " + line, cols - 1)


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
    task_activity: dict | None = None,
) -> str:
    cwd = (project_dir or Path.cwd()).resolve()
    now = time.monotonic()
    cols = shutil.get_terminal_size((100, 24)).columns
    compact_dock = bool(getattr(getattr(sessions, "state", None), "compact_dock", True))
    cache_key = (id(engine), str(cwd), pinned_agent, chat_id, mode, model, effort, cols < COMPACT_COLS, compact_dock)
    if (
        _TOOLBAR_CACHE["key"] == cache_key
        and _TOOLBAR_CACHE["base"] is not None
        and (now - float(_TOOLBAR_CACHE["ts"])) < _TOOLBAR_TTL_SECONDS
    ):
        repo_row, ctx_row, last_run, health, last_alert, budget_alert = _TOOLBAR_CACHE["base"]  # type: ignore[misc]
        health_score = int(_TOOLBAR_CACHE.get("score") or 100)  # type: ignore[arg-type]
        chat_title = str(_TOOLBAR_CACHE.get("chat_title") or "")
    else:
        turns = engine.store.load_turns(cwd, chat_id=chat_id)
        health = engine.assess_chat_health(turns, lane=pinned_agent)
        health_score = health.score
        chat_title = _short_chat_title(engine, cwd, chat_id, turns=turns)
        repo_row = _dock_repo_row(cwd, compact=compact_dock, chat_id=chat_id, chat_title=chat_title)
        ctx_row = _dock_context_row(health, compact=(cols < COMPACT_COLS) or compact_dock)
        last = _read_last_run(engine.cfg, session_key(cwd, chat_id))  # one tail read: the run slot and the alert
        last_run = _dock_last_run(engine.cfg, last)
        last_alert = _last_run_alert(engine.cfg, last)
        budget_alert = _budget_alert(engine, cwd, chat_id)
        _TOOLBAR_CACHE["key"] = cache_key
        _TOOLBAR_CACHE["ts"] = now
        _TOOLBAR_CACHE["base"] = (repo_row, ctx_row, last_run, health, last_alert, budget_alert)
        _TOOLBAR_CACHE["score"] = health_score
        _TOOLBAR_CACHE["chat_title"] = chat_title

    skey = session_key(cwd, chat_id)
    wc = runtime.working_count() if runtime is not None else 0
    unread_items = sessions.unread_items(current_project=cwd, exclude_chat=skey) if sessions is not None else []  # the chat on screen is not 'new'
    uc = len(unread_items)
    qc = len(sessions.list_queue(cwd, chat_id)) if sessions is not None else 0
    set_terminal_title(window_title(chat_title, cwd.name, working=wc, unread=uc, health=health_score))

    reason = ""
    eff_agent = pinned_agent
    if not eff_agent:
        try:
            decision = engine.choose_agent(allow_local_triage=False)
            eff_agent, reason = decision.agent, decision.reason
        except Exception as exc:
            from rat.log import warn
            warn("rat.ui.dock: %s", exc, once="rat.ui.dock:363")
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
        quota_text = str(_TOOLBAR_CACHE.get("quota_text") or "")
        quota_vals = _TOOLBAR_CACHE.get("quota_vals") or (None, None)
        quota_alert = str(_TOOLBAR_CACHE.get("quota_alert") or "")
    else:
        quota_row = _dock_quota_row(engine, active=active_pool, is_local=is_local)
        quota_text = _dock_quota_row(engine, active=active_pool, is_local=is_local, bars=False)
        quota_vals = (None, None) if (is_local or not active_pool) else _pool_quota(engine, active_pool)[:2]
        quota_alert = _quota_alert(engine, active_pool) if not is_local else ""
        _TOOLBAR_CACHE["quota_key"] = quota_key
        _TOOLBAR_CACHE["quota_ts"] = now
        _TOOLBAR_CACHE["quota_row"] = quota_row
        _TOOLBAR_CACHE["quota_text"] = quota_text
        _TOOLBAR_CACHE["quota_vals"] = quota_vals
        _TOOLBAR_CACHE["quota_alert"] = quota_alert

    if sessions is not None:
        notify.quota_blocked(sessions.state, active_pool if not is_local else None, bool(quota_alert))
    jc = runtime.running_job_count() if hasattr(runtime, "running_job_count") else 0
    procs = _cached_proc_count()
    job_chats = runtime.chats_with_running_jobs() if unread_items and hasattr(runtime, "chats_with_running_jobs") else set()
    marks = _settled_items(unread_items, runtime, sessions, _chat_proc_counts(), job_chats)
    sess_row = _dock_sessions_row(jc, procs, working=wc, unread_items=marks, queued=qc)
    task_row = _dock_tasks_row(task_activity) if task_activity else ""
    route_row = _dock_route_row(eff_agent, model, mode, effort, reason, pinned=bool(pinned_agent))
    watch_alert = _watch_alert(engine, cwd)
    from rat.ui.tree_view import dock_alert

    tree_alert = dock_alert(skey)
    tree_alert = f"{C_WARN if 'needs you' in tree_alert else C_ACCENT}{tree_alert}{RESET}" if tree_alert else ""
    alerts = [a for a in (tree_alert, _dock_notices(health), watch_alert, budget_alert, quota_alert, last_alert) if a]
    rows: list[str] = []
    if sess_row:  # working / unread / queued sit at the top of the dock, above the status line
        rows.append(_fit(" " + sess_row, cols - 1))
    if task_row:  # active-first recursive task summary
        rows.append(_fit(" " + task_row, cols - 1))
    if alerts:  # attention items sit at the top too, and the line goes away once they clear
        rows.append(_fit(" " + _SEP.join(alerts), cols - 1))

    if compact_dock:  # one line, right under the input: alert, other chats, model, context, quota
        chats = chats_segment(working=wc, unread_items=marks, queued=qc, jobs=jc, procs=procs,
                              tasks=task_activity)
        alert = alerts[0] + (f" {C_MUTED}+{len(alerts) - 1}{RESET}" if len(alerts) > 1 else "") if alerts else ""
        branch = _read_git_branch(cwd)  # only off main: the shell already warns there, and it must not scroll away
        off_main = f"{C_WARN}{BOLD}⎇ {branch} !{RESET}" if branch and branch not in ("main", "master") else ""
        line = dock_line([("project", f"{C_MUTED}{_clip(cwd.name, 18)}{RESET}"), ("alert", alert), ("branch", off_main), ("chats", chats),
                          ("route", route_segment(eff_agent, model)),
                          ("ctx", ctx_row), ("quota", quota_text)], cols)
        if runtime is not None and not live_steps_enabled():
            tree_lines = _running_tree(runtime, skey, now, cols)
            if tree_lines:
                return "\n".join(tree_lines + [line])
        return line
    else:
        top_status = _fit(" " + _SEP.join([s for s in (repo_row.strip(), route_row.strip()) if s]), cols - 1)
        meters: list[tuple[float, str]] = []  # vertical bars: chat context, then 7d and 5h quota
        if health.tokens_exact and health.turns > 0:
            ctx_col = C_DANGER if health.level == "rot" else (C_WARN if health.level == "drifting" else C_OK)
            meters.append((health.last_tokens / max(1, health.token_cap), ctx_col))
        for left in quota_vals:
            if left is not None:
                meters.append((left / 100, _pct_col(left)))
        ctx_text = _dock_context_row(health, compact=True)
        bot_status = _fit(" " + _SEP.join([s for s in (ctx_text.strip(), quota_text.strip(), last_run.strip()) if s]), cols - 1)
        rows.append(top_status)
        rows.extend(_vmeter_rows(meters, cols))
        if bot_status.strip():
            rows.append(bot_status)

    top_rule = f"{C_RULE}{'─' * max(1, cols - 1)}{RESET}"  # at least 40 wide wrapped in a narrow window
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
    """With steps folded (RAT_LIVE_STEPS=0): the spinner line and the last steps as a tree (/steps folds it)."""
    snap = runtime.get_snapshot(skey)
    if snap is None:
        return []
    lines = [_headline(snap, now, f"{'▾' if _STEPS_EXPANDED else '▸'}  (/steps · ^C stop)")]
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
        st = subprocess.run(["git", "status", "--porcelain"], cwd=cwd, capture_output=True, text=True, errors="replace", timeout=1)
        if st.returncode != 0:
            return None
        files = sum(1 for ln in st.stdout.splitlines() if ln.strip())
        ns = subprocess.run(
            ["git", "-c", "core.quotePath=false", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-relative", "--numstat", "HEAD"],
            cwd=cwd, capture_output=True, text=True, errors="replace", timeout=1,
        )
        ins = dels = 0
        for ln in ns.stdout.splitlines():
            a, d, *_ = ln.split("\t") + ["", ""]
            ins += int(a) if a.isdigit() else 0
            dels += int(d) if d.isdigit() else 0
        return files, ins, dels
    except (OSError, subprocess.SubprocessError):
        return None


_GIT_TTL_SECONDS = 15.0
_GIT_CACHE: dict[str, tuple[float, tuple[int, int, int] | None]] = {}


def _cached_git_changes(cwd: Path) -> tuple[int, int, int] | None:
    """_git_changes, refreshed at most every _GIT_TTL_SECONDS: two git calls cost ~80 ms per dock refresh."""
    key = str(cwd)
    now = time.monotonic()
    hit = _GIT_CACHE.get(key)
    if hit is not None and now - hit[0] < _GIT_TTL_SECONDS:
        return hit[1]
    val = _git_changes(cwd)
    _GIT_CACHE[key] = (now, val)
    return val


def _short_chat_title(engine: WakeupEngine, cwd: Path, chat_id: str, *, turns: list | None = None, max_len: int = 24) -> str:
    """Compact single-line chat title for the dock, prompt, and terminal title."""
    getter = getattr(getattr(engine, "store", None), "get_chat_title", None)
    if not callable(getter):
        return ""
    try:
        raw = getter(cwd, chat_id, turns=turns) or ""
    except Exception as exc:
        from rat.log import warn
        warn("rat.ui.dock: %s", exc, once="rat.ui.dock:535")
        return ""
    clean = " ".join(str(raw).split())
    if not clean or clean == chat_id or clean == chat_id[:8]:
        return ""
    return clean if len(clean) <= max_len else clean[: max_len - 1].rstrip() + "…"


def _dock_repo_row(
    cwd: Path,
    *,
    compact: bool = False,
    chat_id: str = "",
    chat_title: str = "",
) -> str:
    branch = _read_git_branch(cwd)
    loc = f" {C_BRIGHT}{BOLD}{cwd.name}{RESET}"
    if chat_title and chat_id:
        loc += f" {C_MUTED}·{RESET} {C_TEXT}{chat_title}{RESET} {C_MUTED}[{chat_tag(chat_id)}]{RESET}"
    elif chat_id:
        loc += f" {C_MUTED}[{chat_tag(chat_id)}]{RESET}"
    if not branch:
        return loc
    b_col = f"{C_OK}" if branch in ("main", "master") else f"{C_WARN}{BOLD}"
    b_flag = "" if branch in ("main", "master") else " !"
    row = f"{loc} {b_col}⎇ {branch}{b_flag}{RESET}"
    ch = _cached_git_changes(cwd)
    if ch is None:
        return row
    files, ins, dels = ch
    if files == 0:
        return row if compact else f"{row}  {C_MUTED}· clean{RESET}"
    diff_hint = "" if compact else f"  {C_MUTED}(/diff){RESET}"
    return f"{row}  {C_MUTED}·{RESET} {C_TEXT}{files} changed{RESET} {C_OK}+{ins}{RESET} {C_DANGER}−{dels}{RESET}{diff_hint}"


# What the bottom bar says about a chat's health, in plain words.
_HEALTH_WORDS = {
    "drifting": "getting long", "rot": "too long", "bloat": "too much context", "sludge": "old tool output",
    "thrashing": "edits going in circles", "spinning": "repeating itself", "topic_shift": "topic changed",
}


def _k(tokens: int) -> str:
    """Tokens as k: one decimal under 10k (0.4k, 4.2k), whole k above."""
    return f"{tokens / 1000:.1f}k" if tokens < 10_000 else f"{tokens // 1000}k"


def _dock_context_row(health, compact: bool = False) -> str:
    cap_k = f"{health.token_cap // 1000}k"
    if health.turns == 0:
        return f"{C_OK}fresh chat{RESET} {C_MUTED}· {cap_k} cap{RESET}"
    col = C_DANGER if health.level == "rot" else (C_WARN if health.level == "drifting" else C_OK)
    if health.tokens_exact:
        bar = "" if compact else _bar(health.last_tokens / max(1, health.token_cap), col)
        used = (f"{C_TEXT}{_k(health.last_tokens)}{RESET} {C_MUTED}of {cap_k}{RESET}" if compact
                else f"{C_MUTED}ctx{RESET} {C_TEXT}{_k(health.last_tokens)}/{cap_k}{RESET}")
    else:  # this agent does not report its context size; a guess would mislead
        bar = ""
        used = f"{C_MUTED}ctx size not reported{RESET}"
    tail = ""
    if health.level == "ok":
        # Say something only when it helps: a runway guess means nothing while the chat is tiny.
        if health.est_turns_left is not None and health.est_turns_left <= 15 and health.last_tokens >= health.token_cap * 0.05:
            tail = f"  {C_WARN}~{health.est_turns_left} turns left{RESET}"
    elif health.level == "drifting":  # rot gets its own alert line, so it is not repeated here
        label = _HEALTH_WORDS.get(health.syndrome if health.syndrome != "healthy" else health.level, health.level)
        tail = f"  {C_MUTED}·{RESET} {col}health {health.score}% {label}{RESET}"
    cache = f"  {C_MUTED}· cache {health.cache_hit_pct}%{RESET}" if not compact and getattr(health, "cache_hit_pct", 0) >= 20 else ""
    return f"{bar + ' ' if bar else ''}{used}{tail}{cache}"


def _dock_notices(health) -> str:
    """Chat health warnings: the state, the reasons and the next command. Empty while the chat is fine."""
    parts = []
    if health.turns and health.level == "rot":  # only rot is urgent enough for the alerts line
        col = C_DANGER if health.level == "rot" else C_WARN
        cmd = health.recommended_cmd or ("/handoff" if health.level == "rot" else "")
        state = health.syndrome if health.syndrome != "healthy" else health.level
        said = VERDICTS.get(state, "Chat needs attention.").rstrip(".")
        head = f"{col}⚠ {said}{RESET}" + (f"  {C_WARN}→ {cmd}{RESET}" if cmd else "")
        parts.append(head)
        why = _dock_why_row(health)
        if why:
            parts.append(why)
    return f" {C_MUTED}·{RESET} ".join(parts)


def _pool_quota(engine: WakeupEngine, pool: str) -> tuple[float | None, float | None, bool]:
    """(7d left %, 5h left %, exact) for one quota pool; exact means synced in the last 10 minutes
    with nothing estimated on top."""
    store = engine.store
    if pool == "claude":
        try:
            h5, d7 = store.read_claude_limits()
        except Exception as exc:
            from rat.log import warn
            warn("rat.ui.dock: %s", exc, once="rat.ui.dock:630")
            h5, d7 = None, None
        age = store.claude_limits_age()
        return d7, h5, age is not None and age < 600
    try:
        d7, h5 = store.effective_agy_quota(pool)
    except Exception as exc:
        from rat.log import warn
        warn("rat.ui.dock: %s", exc, once="rat.ui.dock:636")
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


def _dock_quota_row(engine: WakeupEngine, active: str | None = None, *, is_local: bool = False, bars: bool = True) -> str:
    """Compact live 7d/5h remaining quota row for the selected or currently routed pool."""
    if is_local:
        return f"{C_MUTED}local · no quota{RESET}"
    if not active:
        return ""
    d7, h5, exact = _pool_quota(engine, active)
    if d7 is None and h5 is None:
        return f"{C_TEXT}{active}{RESET} {C_WARN}not synced{RESET}  {C_MUTED}(/quota sync){RESET}"
    tilde = "" if exact else "~"
    head = f"{C_TEXT}{active}{RESET}"
    if (d7 is not None and d7 <= 0) or (h5 is not None and h5 <= 0):
        back = _recover_text(engine, active)
        return f"{head} {C_DANGER}{BOLD}✕ blocked{RESET} {C_MUTED}·{RESET} {C_DANGER}{back}{RESET}"
    parts = []
    if d7 is not None:
        bar7 = f" {_meter(d7)}" if bars else ""
        parts.append(f"{C_MUTED}7d{RESET}{bar7} {BOLD}{_pct_col(d7)}{tilde}{d7:.0f}%{RESET}")
    if h5 is not None:
        bar5 = f" {_meter(h5)}" if bars else ""
        parts.append(f"{C_MUTED}5h{RESET}{bar5} {BOLD}{_pct_col(h5)}{tilde}{h5:.0f}%{RESET}")
    sync_hint = "" if exact else f" {C_MUTED}· /quota sync{RESET}"
    return f"{head}  " + "  ".join(parts) + _eta_text(engine, active, d7, h5) + sync_hint


_BAR_CELLS = 5


def _bar(fraction: float, col: str) -> str:
    """The dock's one bar style: filled cells in `col`, empty cells dim. `fraction` is 0..1."""
    filled = max(0, min(_BAR_CELLS, round(max(0.0, min(1.0, fraction)) * _BAR_CELLS)))
    return f"{col}{'█' * filled}{C_MUTED}{'░' * (_BAR_CELLS - filled)}{RESET}"


def _meter(v: float) -> str:
    """A remaining % as one vertical glyph (1/8 steps), in the color of its level. Compact status line."""
    level = round(max(0.0, min(100.0, v)) / 100 * 8)
    return f"{_pct_col(v)}{_VBLOCKS[level]}{RESET}" if level else f"{C_MUTED}▁{RESET}"


_VBAR_ROWS = 3  # a vertical meter is this many rows tall (3 x 8 eighth-steps)
_VBLOCKS = " ▁▂▃▄▅▆▇█"


def _vmeter_cells(fraction: float, col: str) -> list[str]:
    """One vertical meter column, filled from the bottom in 1/8 steps. Top row first."""
    levels = round(max(0.0, min(1.0, fraction)) * _VBAR_ROWS * 8)
    cells = []
    for r in range(_VBAR_ROWS):
        level = max(0, min(8, levels - (_VBAR_ROWS - 1 - r) * 8))
        cells.append(f"{col}{_VBLOCKS[level]}{RESET}" if level else f"{C_MUTED}░{RESET}")
    return cells


def _vmeter_rows(meters: list[tuple[float, str]], cols: int) -> list[str]:
    """The vertical meters as `_VBAR_ROWS` lines, one column per (fraction 0..1, color) pair; none when empty."""
    if not meters:
        return []
    grid = [_vmeter_cells(frac, col) for frac, col in meters]
    return [_fit(" " + " ".join(g[r] for g in grid), cols - 1) for r in range(_VBAR_ROWS)]


def _recover_text(engine: WakeupEngine, pool: str) -> str:
    """'recovers in 1h56m' for a blocked pool, from the quota screen's reset times."""
    from rat.quota_screen import build_quota_report, fmt_duration

    try:
        rows = build_quota_report(engine.store, engine.cfg)
    except Exception as exc:
        from rat.log import warn
        warn("rat.ui.dock: %s", exc, once="rat.ui.dock:729")
        return "recovery unknown"
    p = next((r for r in rows if r.pool == pool), None)
    if p is None or p.recover_in is None:
        return "recovery unknown"
    return f"recovers in {fmt_duration(p.recover_in)}"


def _eta_text(engine: WakeupEngine, pool: str, d7: float | None, h5: float | None) -> str:
    """' · out in ~40m' when the recent pace empties the pool within 5 hours; also records this reading."""
    store = engine.store
    try:
        store.record_quota_sample(pool, h5, d7)
        eta = store.quota_eta(pool)
    except Exception as exc:
        from rat.log import warn
        warn("rat.ui.dock: %s", exc, once="rat.ui.dock:743")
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


_PROC_TTL_SECONDS = 2.0
_PROC_CACHE: dict[str, object] = {"ts": -1e9, "n": 0, "chat": {}, "busy": False}


def _refresh_proc_count() -> None:
    from rat import lifeline
    from rat.procs import descendants, owned_counts, ps_table, quota_probe_pids

    try:
        table = ps_table()
        procs = descendants(table=table)
        _PROC_CACHE["n"] = len(procs) - len(quota_probe_pids(procs))  # RAT's own quota check is not yours
        counts, gone = owned_counts(lifeline.owners(), table)
        lifeline.forget_owners(gone)
        _PROC_CACHE["chat"] = counts
    finally:
        _PROC_CACHE["ts"] = time.monotonic()
        _PROC_CACHE["busy"] = False


def _cached_proc_count() -> int:
    """Processes below rat. `ps` takes ~25 ms, so it runs in a thread at most every couple of seconds and the
    dock shows the last count: a repaint (every keystroke, every chat switch) never waits for it."""
    if time.monotonic() - float(_PROC_CACHE["ts"]) >= _PROC_TTL_SECONDS and not _PROC_CACHE["busy"]:
        _PROC_CACHE["busy"] = True
        import threading

        threading.Thread(target=_refresh_proc_count, name="rat-ps", daemon=True).start()
    return int(_PROC_CACHE["n"])


def _chat_proc_counts() -> dict[str, int]:
    """Agent processes per chat (session key), from the same background `ps` as the count above."""
    return dict(_PROC_CACHE.get("chat") or {})  # type: ignore[arg-type]


def _settled_items(unread_items: list[tuple[str, str, str]], runtime, sessions, chat_procs: dict[str, int],
                   job_chats: set[str] | None = None) -> list[tuple[str, str]]:
    """(label, mark kind). A 'done' chat is not finished while it stands by for a job ('standby'), or still has
    a process, a turn or a queued prompt ('busy')."""
    out = []
    for label, kind, skey in unread_items:
        if kind != "done":
            out.append((label, kind))
        elif job_chats and skey in job_chats:
            out.append((label, "standby"))
        elif (chat_procs.get(skey, 0) > 0
              or (runtime is not None and runtime.is_running(skey))
              or (sessions is not None and sessions.has_queued(skey))):
            out.append((label, "busy"))
        else:
            out.append((label, kind))
    return out


def _working_subchats(engine: WakeupEngine, runtime: ExecutionManager | None, cwd: Path) -> int:
    """Working chats of this project that are a /sub or /brainstorm of another chat."""
    if runtime is None:
        return 0
    try:
        from rat.subchat import load_links

        linked = {sid for sid, link in load_links(engine.store, cwd).items() if link.get("parent")}
        if not linked:
            return 0
        prefix = session_key(cwd, "")
        return sum(1 for sn in runtime.snapshots() if sn.session_key.startswith(prefix) and sn.session_key[len(prefix):] in linked)
    except Exception as exc:
        from rat.log import warn
        warn("rat.ui.dock: %s", exc, once="rat.ui.dock:842")
        return 0


_DOCK_UNREAD_SHOWN = 3


def _clip(label: str, width: int = 24) -> str:
    return label if len(label) <= width else label[: width - 1] + "…"


_UNREAD_MARKS = {
    "done": ("✓", C_OK), "failed": ("✗", C_DANGER), "asks": ("?", C_WARN), "blocked": ("!", C_WARN),
    "check": ("◐", C_WARN), "capped": ("↻", C_MUTED), "busy": ("…", C_MUTED), "standby": ("◷", C_ACCENT),
}
_UNREAD_ATTENTION = frozenset({"failed", "asks", "blocked", "check"})


def _unread_rank(kind: str) -> int:
    """Attention first, then capped and busy, then done: the visible slots go to what needs you."""
    return 0 if kind in _UNREAD_ATTENTION else (2 if kind == "done" else 1)  # standby, busy, capped sit with each other


def _dock_sessions_row(jobs: int = 0, procs: int = 0, *, working: int = 0,
                       unread_items: list[tuple[str, str]] | None = None, queued: int = 0) -> str:
    """The top dock row: working chats, finished chats as ✓ name · ✗ name (^O), queued prompts, jobs and processes."""
    parts = []
    if working:
        parts.append(f"{C_ACCENT}● {working} working{RESET}")
    if unread_items:
        ordered = sorted(unread_items, key=lambda it: _unread_rank(it[1]))
        shown = ordered[:_DOCK_UNREAD_SHOWN]
        marks = []
        for label, kind in shown:
            glyph, colour = _UNREAD_MARKS.get(kind, _UNREAD_MARKS["done"])
            marks.append(f"{colour}{glyph} {_clip(label)}{RESET}")
        more = len(unread_items) - len(shown)
        tail = f" {C_MUTED}+{more} more{RESET}" if more > 0 else ""
        parts.append(f" {C_MUTED}·{RESET} ".join(marks) + tail + f"  {C_MUTED}(^O){RESET}")
    if queued:
        parts.append(f"{C_WARN}{queued} queued{RESET}  {C_MUTED}(/queue){RESET}")
    if jobs:
        parts.append(f"{C_ACCENT}{jobs} job{'s' if jobs != 1 else ''} running{RESET}")
    if procs:
        parts.append(f"{C_MUTED}{procs} proc  (/ps){RESET}")
    return (" " + f"  {C_MUTED}·{RESET}  ".join(parts)) if parts else ""


def _dock_tasks_row(tasks: dict) -> str:
    """Compact active-first summary of TaskEvents for one session."""
    if not tasks:
        return ""
    active = sum(1 for ev in tasks.values() if ev.status == "pending")
    done = sum(1 for ev in tasks.values() if ev.status == "done")
    failed = sum(1 for ev in tasks.values() if ev.status == "failed")
    skipped = sum(1 for ev in tasks.values() if ev.status == "skipped")
    parts: list[str] = []
    if active:
        parts.append(f"{C_ACCENT}● {active} active{RESET}")
    if done:
        parts.append(f"{C_OK}✓ {done} done{RESET}")
    if failed:
        parts.append(f"{C_DANGER}✗ {failed} failed{RESET}")
    if skipped:
        parts.append(f"{C_WARN}⊘ {skipped} skipped{RESET}")
    return (" tasks: " + f" {C_MUTED}·{RESET} ".join(parts)) if parts else ""
