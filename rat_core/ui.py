"""Single-owner prompt_toolkit UI, append-only Rich scrollback, and event view."""
from __future__ import annotations

import asyncio
import io
import os
import re
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Literal

from rich.console import Console
from rich.markdown import Markdown
from rich.theme import Theme

from rat_core.engine import TurnOutcome, WakeupEngine, diff_stats
from rat_core.runtime import (
    ExecutionManager,
    ParagraphEvent,
    StepRecord,
    ToolEvent,
    TurnFinishedEvent,
    TurnStartedEvent,
    format_step_phrase,
)
from rat_core.session import SessionConfig, SessionManager, session_key

SPINNER_FRAMES = ("⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏")
CYCLE_AGENTS: list[str | None] = [None, "agy-cheap", "agy-claude", "agy-gemini", "claude", "codex", "ollama"]
EFFORT_LEVELS: tuple[str, ...] = ("low", "medium", "high", "xhigh", "max")
MODE_ORDER: tuple[str, ...] = ("build", "plan", "architect", "ask")
AGENT_MODES: tuple[tuple[str, str], ...] = (
    ("build", "read/write & shell execution (default)"),
    ("plan", "read-only analysis & step-by-step plan (enforced)"),
    ("architect", "read-only system design & trade-offs (enforced)"),
    ("ask", "read-only Q&A, no file edits (enforced)"),
)
C_BRIGHT = "\033[97m"
C_TEXT = "\033[38;5;252m"
C_MUTED = "\033[38;5;245m"
C_RULE = "\033[38;5;239m"
C_ACCENT = "\033[38;5;81m"
C_OK = "\033[38;5;114m"
C_WARN = "\033[38;5;221m"
C_DANGER = "\033[1;38;5;203m"
C_ARCH = "\033[38;5;183m"
C_ASK = "\033[38;5;117m"

MODE_COLORS: dict[str, str] = {
    "build": "38;5;114",
    "plan": "38;5;221",
    "architect": "38;5;183",
    "ask": "38;5;117",
}
RUNTIME_MODELS: dict[str, list[str]] = {
    "agy-claude": ["default", "claude-sonnet-5-5-medium", "claude-sonnet-5-5-low"],
    "agy-gemini": ["default", "gemini-4-carbon-medium", "gemini-4-hydrogen-low"],
    "agy-cheap": ["default", "gemini-4-hydrogen-low", "claude-sonnet-5-5-low"],
    "claude": ["default", "sonnet", "opus", "haiku"],
    "codex": ["default"],
    "ollama": ["default", "qwen3:4b-instruct", "gemma4:e4b", "qwen3:4b", "qwen2.5:1.5b"],
}

_FILE_LINK_RE = re.compile(r"\[([^\]]+)\]\(file://[^)]+\)")
_ANSI_VIS_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_INTERNAL_TAG_LINE_RE = re.compile(r"^\s*\[/?SESSION STATE LEDGER[^\]]*\]\s*$", re.MULTILINE)
_INLINE_LEDGER_TAG_RE = re.compile(r"\s*\[/?SESSION STATE LEDGER[^\]]*\]\s*")
_MD_THEME = Theme({
    "markdown.h1": "bold #87d7ff",
    "markdown.h2": "bold #87d7ff",
    "markdown.h3": "bold #ffd75f",
    "markdown.code": "#a5d6ff",
    "markdown.item.bullet": "bold #5fd7ff",
    "markdown.block_quote": "italic #9ca3af",
    "markdown.hr": "#4e4e4e",
})
_TOOLBAR_TTL_SECONDS = 2.0
_QUOTA_TTL_SECONDS = 30.0
_TOOLBAR_CACHE: dict[str, object] = {"key": None, "ts": 0.0, "base": None, "score": 100, "quota_key": None, "quota_ts": 0.0, "quota_row": ""}
_STEPS_EXPANDED: bool = True
_LAST_TERM_TITLE: str = ""


def _vis_len(s: str) -> int:
    return len(_ANSI_VIS_RE.sub("", s))


def _read_git_branch(cwd: Path) -> str:
    try:
        p = cwd.resolve()
        home = Path.home().resolve()
        while True:
            dot_git = p / ".git"
            if dot_git.exists():
                git_dir = dot_git
                if dot_git.is_file():
                    raw = dot_git.read_text(encoding="utf-8", errors="ignore").strip()
                    if raw.startswith("gitdir:"):
                        gd = Path(raw[7:].strip())
                        git_dir = gd if gd.is_absolute() else (p / gd).resolve()
                head_f = git_dir / "HEAD"
                if head_f.is_file():
                    head = head_f.read_text(encoding="utf-8", errors="ignore").strip()
                    if head.startswith("ref: refs/heads/"):
                        return head[len("ref: refs/heads/") :][:22]
                    if head:
                        return head[:7]
                return ""
            if p == p.parent or p == home:
                break
            p = p.parent
    except Exception:
        pass
    return ""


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


def strip_internal_tags(text: str) -> str:
    cleaned = _INTERNAL_TAG_LINE_RE.sub("", text)
    cleaned = _INLINE_LEDGER_TAG_RE.sub(" ", cleaned)
    return re.sub(r"\n{3,}", "\n\n", cleaned).strip()


def _format_duration(secs: float) -> str:
    s = max(0, int(secs))
    if s >= 60:
        return f"{s // 60}m {s % 60}s"
    return f"{secs:.1f}s"


def _invalidate_toolbar_cache() -> None:
    _TOOLBAR_CACHE["key"] = None
    _TOOLBAR_CACHE["ts"] = 0.0
    _TOOLBAR_CACHE["base"] = None
    _TOOLBAR_CACHE["score"] = 100
    _TOOLBAR_CACHE["quota_key"] = None
    _TOOLBAR_CACHE["quota_ts"] = 0.0
    _TOOLBAR_CACHE["quota_row"] = ""


def _clean_markdown(text: str) -> str:
    return _FILE_LINK_RE.sub(r"`\1`", strip_internal_tags(text))


def _short_model_name(model: str | None) -> str:
    if not model or model == "default":
        return ""
    m = model.strip()
    if m == "gemini-pro-orchestrator":
        return "orch-carbon"
    if m.startswith("gemini-pro-orchestrator-"):
        return "orch-" + m[len("gemini-pro-orchestrator-") :]
    for pfx in ("claude-",):
        if m.startswith(pfx):
            m = m[len(pfx) :]
    for sfx in ("-xhigh", "-medium", "-low", "-high", "-max"):
        if m.endswith(sfx):
            m = m[: -len(sfx)]
    return m.replace("-5-5", "-5.5")


def _mode_badge(mode: str | None, show_build: bool = False) -> str:
    m = (mode or "build").strip().lower()
    if m == "build" and not show_build:
        return ""
    col = MODE_COLORS.get(m, "36")
    return f"\033[{col}m[{m}]\033[0m"


def _cycle_mode(cur_mode: str | None) -> str:
    cur = (cur_mode or "build").strip().lower()
    if cur not in MODE_ORDER:
        return "build"
    return MODE_ORDER[(MODE_ORDER.index(cur) + 1) % len(MODE_ORDER)]


def _diff_changed_files(diff_text: str) -> list[str]:
    files: list[str] = []
    seen: set[str] = set()
    for ln in diff_text.splitlines():
        if ln.startswith("diff --git "):
            parts = ln.split()
            if len(parts) >= 4:
                b_path = parts[3][2:] if parts[3].startswith("b/") else parts[3]
                if b_path and b_path != "/dev/null" and b_path not in seen:
                    seen.add(b_path)
                    files.append(b_path)
    return files


def _is_inside_project(cur: Path, saved: list[Path]) -> bool:
    resolved = cur.resolve()
    home = Path.home().resolve()
    if resolved == home:
        return False
    if resolved in saved:
        return True
    p = resolved
    while p != p.parent and p != home:
        if (p / ".git").exists():
            return True
        p = p.parent
    return False


def _print_color_diff(diff_text: str) -> None:
    for ln in diff_text.splitlines():
        if ln.startswith("diff --git "):
            print(f"\033[1m{ln}\033[0m")
        elif ln.startswith("@@"):
            print(f"\033[36m{ln}\033[0m")
        elif ln.startswith("+") and not ln.startswith("+++"):
            print(f"\033[32m{ln}\033[0m")
        elif ln.startswith("-") and not ln.startswith("---"):
            print(f"\033[31m{ln}\033[0m")
        else:
            print(f"\033[2m{ln}\033[0m")


def render_markdown_ansi(text: str, width: int | None = None) -> str:
    """Render Markdown to ANSI string once for append-only scrollback."""
    cols = width or shutil.get_terminal_size((100, 24)).columns
    buf = io.StringIO()
    c = Console(file=buf, force_terminal=True, color_system="truecolor", width=max(40, cols - 2), theme=_MD_THEME)
    c.print(Markdown(_clean_markdown(text), code_theme="monokai"))
    return buf.getvalue().rstrip()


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


def _short_unverified(u: str, max_len: int = 60) -> str:
    """'reason(arg): long claim' -> 'reason(arg) — "preview…"' for the compact footer."""
    reason, sep, claim = u.partition(": ")
    if not sep:
        reason, claim = "", u
    claim = " ".join(claim.replace("**", "").replace("`", "").split())
    if len(claim) > max_len:
        claim = claim[: max_len - 1].rstrip() + "…"
    return f'{reason} — "{claim}"' if reason else f'"{claim}"'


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


def _keycap(k: str, lbl: str) -> str:
    return f"{C_TEXT}{k}\033[0m {C_MUTED}{lbl}\033[0m"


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

    top_rule = f"{C_RULE}{'─' * max(40, cols - 1)}\033[0m"
    if runtime is not None:
        snap = runtime.get_snapshot(skey)
        if snap is not None:
            spin = SPINNER_FRAMES[int(now * 10) % len(SPINNER_FRAMES)]
            el = now - snap.started_at
            el_fmt = _format_duration(el)
            arrow = "▾" if _STEPS_EXPANDED else "▸"
            if snap.focus:
                headline = f"Running {snap.focus}…"
            elif snap.steps:
                last_st = snap.steps[-1]
                headline = format_step_phrase(last_st.verb, last_st.summary, last_st.status == "running") + "…"
            else:
                headline = f"Thinking [{snap.agent}]…"

            tree_lines: list[str] = [
                f"  {C_ACCENT}{spin}\033[0m {C_BRIGHT}\033[1m{headline}\033[0m  {C_MUTED}{el_fmt} {arrow}  (^E steps · ^C stop)\033[0m"
            ]
            if _STEPS_EXPANDED and snap.steps:
                vis_steps = snap.steps[-4:]
                has_preview = bool(snap.preview and snap.preview != "thinking…")
                for idx_s, st in enumerate(vis_steps):
                    phrase = format_step_phrase(st.verb, st.summary, st.status == "running")
                    col = C_TEXT if st.status == "running" else C_MUTED
                    conn = "└─" if (idx_s == len(vis_steps) - 1 and not has_preview) else "├─"
                    tree_lines.append(f"  {C_RULE}{conn}\033[0m {col}{phrase} ›\033[0m")
            if snap.preview and snap.preview != "thinking…":
                tree_lines.append(f"  {C_RULE}└─\033[0m {C_ACCENT}▸\033[0m {C_TEXT}{snap.preview}\033[0m")
            tree_lines = [_fit(t, cols - 1) for t in tree_lines]
            return top_rule + "\n" + "\n".join(tree_lines + rows)
    return top_rule + "\n" + "\n".join(rows)


def _fit(line: str, width: int) -> str:
    """Never let a dock row reach the window edge: a wrapped row breaks prompt_toolkit's redraw."""
    if _vis_len(line) <= width:
        return line
    plain = re.sub(r"\033\[[0-9;]*m", "", line)
    return plain[: max(1, width - 1)] + "…"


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
    loc = f" {C_BRIGHT}\033[1m{cwd.name}\033[0m"
    if not branch:
        return loc
    row = f"{loc} {C_MUTED}⎇ {branch}\033[0m"
    ch = _git_changes(cwd)
    if ch is None:
        return row
    files, ins, dels = ch
    if files == 0:
        return f"{row}  {C_MUTED}· clean\033[0m"
    return f"{row}  {C_MUTED}·\033[0m {C_TEXT}{files} changed\033[0m {C_OK}+{ins}\033[0m {C_DANGER}−{dels}\033[0m  {C_MUTED}(/diff)\033[0m"


def _dock_context_row(health) -> str:
    cap_k = f"{health.token_cap // 1000}k"
    if health.turns == 0:
        return f" {C_MUTED}context\033[0m {C_OK}fresh chat\033[0m {C_MUTED}· {cap_k} cap\033[0m"
    tilde = "" if health.tokens_exact else "~"
    filled = max(0, min(10, round((health.last_tokens / max(1, health.token_cap)) * 10)))
    col = C_DANGER if health.level == "rot" else (C_WARN if health.level == "drifting" else C_OK)
    bar = f"{col}{'━' * filled}{C_RULE}{'─' * (10 - filled)}\033[0m"
    used = f"{tilde}{health.last_tokens // 1000}k/{cap_k}"
    state_lbl = health.syndrome if health.syndrome != "healthy" else health.level
    state = f"{col}♥ {health.score}%\033[0m" + (f" {col}{state_lbl}\033[0m" if health.level != "ok" else "")
    tail = ""
    if health.level != "ok":
        cmd = health.recommended_cmd or ("/handoff" if health.level == "rot" else "")
        if cmd:
            tail = f"  {C_WARN}→ {cmd}\033[0m"
    elif health.est_turns_left is not None:
        tail = f"  {C_MUTED}~{health.est_turns_left} turns left\033[0m"
    return f" {C_MUTED}context\033[0m {bar} {C_TEXT}{used}\033[0m  {state}{tail}"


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
        return f"{C_TEXT}{name}\033[0m {col}{d7_s}/{h5_s}\033[0m"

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
    c_item = _fmt("claude", d7_c, h5_c)
    if c_item:
        parts.append(c_item)

    if not parts:
        return f" {C_MUTED}quota   not synced yet  (/quota sync)\033[0m"
    return f" {C_MUTED}quota\033[0m   {C_MUTED}7d/5h\033[0m  " + f" {C_MUTED}·\033[0m ".join(parts) + f"  {C_MUTED}(/quota sync)\033[0m"


def _dock_why_row(health) -> str:
    """Why the chat is unhealthy, in health.py's own words; hidden while the chat is fine."""
    if health.level == "ok" or not health.reason:
        return ""
    reasons = [r.strip() for r in health.reason.split(";") if r.strip()]
    col = C_DANGER if health.level == "rot" else C_WARN
    return f" {C_MUTED}why\033[0m     {col}" + f"\033[0m {C_MUTED}·\033[0m {col}".join(reasons) + "\033[0m"


def _dock_sessions_row(working: int, unread: int, queued: int) -> str:
    parts = []
    if working:
        parts.append(f"{C_ACCENT}● {working} working\033[0m")
    if unread:
        parts.append(f"{C_OK}◆ {unread} unread\033[0m  {C_MUTED}(^O)\033[0m")
    if queued:
        parts.append(f"{C_WARN}{queued} queued\033[0m  {C_MUTED}(/queue)\033[0m")
    return (" " + f"  {C_MUTED}·\033[0m  ".join(parts)) if parts else ""


def _is_narration(markdown_text: str) -> bool:
    """A one-line, short, plain sentence: the kind agents emit between tool calls ("I'll quote them")."""
    t = markdown_text.strip()
    if not t or "\n" in t or len(t) > 180:
        return False
    return not t.startswith(("#", "-", "*", "|", "```", ">", "1.", "!"))


class ShellEventView:
    """Drains RuntimeEvents on the main thread into append-only scrollback."""

    def __init__(self, engine: WakeupEngine, sessions: SessionManager, runtime: ExecutionManager) -> None:
        self.engine = engine
        self.sessions = sessions
        self.runtime = runtime
        self.in_flight_rendered: dict[str, list[str]] = {}
        self.unread_finished: dict[str, TurnFinishedEvent] = {}
        self.pending_steps: dict[str, list[StepRecord]] = {}
        self.last_steps: dict[str, tuple[float, list[StepRecord]]] = {}
        # Short paragraph held back until we know if tools follow it (narration) or not (answer).
        self.held_para: dict[str, str] = {}
        # Narration folded into the next "Ran N steps" line instead of printed as its own block.
        self.step_caption: dict[str, str] = {}

    def _record(self, skey: str, text: str) -> None:
        buf = self.in_flight_rendered.setdefault(skey, [])
        buf.append(text)

    def drain_events(self, active_skey: str, write_fn: Callable[[str], None]) -> bool:
        had_any = False
        while True:
            try:
                ev = self.runtime.event_queue.get_nowait()
            except Exception:
                break
            had_any = True
            is_active = ev.session_key == active_skey

            if isinstance(ev, TurnStartedEvent):
                if ev.from_queue:
                    prev = ev.prompt.strip().splitlines()[0][:60]
                    msg = f"\n\033[2m▸ running queued:\033[0m {prev}"
                    self._record(ev.session_key, msg)
                    if is_active:
                        write_fn(msg)

            elif isinstance(ev, ToolEvent):
                held = self.held_para.pop(ev.session_key, None)
                if held:
                    prev_cap = self.step_caption.get(ev.session_key, "")
                    self.step_caption[ev.session_key] = f"{prev_cap} {held}".strip() if prev_cap else held
                self.pending_steps.setdefault(ev.session_key, []).append(
                    StepRecord(ev.step, ev.verb, ev.detail, ev.detail, "done", ev.elapsed)
                )

            elif isinstance(ev, ParagraphEvent):
                self._flush_held(ev.session_key, is_active, write_fn)
                self._emit_steps_summary(ev.session_key, is_active, write_fn)
                if _is_narration(ev.markdown_text):
                    self.held_para[ev.session_key] = ev.markdown_text.strip()
                else:
                    self._emit_block(ev.session_key, ev.markdown_text, is_active, write_fn)

            elif isinstance(ev, TurnFinishedEvent):
                if ev.had_streamed_output:
                    self._emit_steps_summary(ev.session_key, is_active, write_fn)
                    self._flush_held(ev.session_key, is_active, write_fn)
                else:
                    self.held_para.pop(ev.session_key, None)
                    p_steps = self.pending_steps.pop(ev.session_key, None)
                    self.step_caption.pop(ev.session_key, None)
                    if p_steps:
                        el_tot = p_steps[-1].elapsed
                        self.last_steps[ev.session_key] = (el_tot, p_steps)
                        if is_active:
                            write_fn(f"\n  \033[2m▸ Ran {len(p_steps)} step(s) · {_format_duration(el_tot)}  (/steps to expand)\033[0m")
                self.in_flight_rendered.pop(ev.session_key, None)
                _invalidate_toolbar_cache()

                if is_active:
                    self._emit_finished(ev, write_fn)
                else:
                    if not ev.cancelled:
                        self.sessions.mark_unread(ev.project_dir, ev.chat_id, True)
                        self.unread_finished[ev.session_key] = ev
                        tag = "failed" if ev.error else "ready"
                        write_fn(
                            f"\n  \033[2m· [{ev.project_dir.name}/{ev.title[:28]}] {tag} · ^O to switch\033[0m"
                        )
        return had_any

    def _emit_block(self, skey: str, markdown_text: str, is_active: bool, write_fn: Callable[[str], None]) -> None:
        rendered = render_markdown_ansi(markdown_text)
        if rendered:
            block = f"\n{rendered}"
            self._record(skey, block)
            if is_active:
                write_fn(block)

    def _flush_held(self, skey: str, is_active: bool, write_fn: Callable[[str], None]) -> None:
        """A held short paragraph not followed by tools is part of the answer: print it as-is."""
        held = self.held_para.pop(skey, None)
        if held:
            self._emit_block(skey, held, is_active, write_fn)

    def _emit_steps_summary(self, skey: str, is_active: bool, write_fn: Callable[[str], None]) -> None:
        p_steps = self.pending_steps.pop(skey, None)
        caption = self.step_caption.pop(skey, "")
        if not p_steps:
            return
        el_tot = p_steps[-1].elapsed
        self.last_steps[skey] = (el_tot, p_steps)
        head = f"▸ Ran {len(p_steps)} step(s) · {_format_duration(el_tot)}"
        if caption:
            cols = shutil.get_terminal_size((100, 24)).columns
            room = max(20, cols - len(head) - 8)
            cap = " ".join(re.sub(r"[`*_]", "", caption).split())
            cap = cap if len(cap) <= room else cap[: room - 1] + "…"
            line = f"\n  \033[2m{head} — {cap}\033[0m"
        else:
            line = f"\n  \033[2m{head}  (/steps to expand)\033[0m"
        self._record(skey, line)
        if is_active:
            write_fn(line)

    def _emit_finished(self, ev: TurnFinishedEvent, write_fn: Callable[[str], None]) -> None:
        if ev.cancelled:
            write_fn("\n\033[33m  ✕ stopped agent process\033[0m")
            if ev.outcome is not None and ev.outcome.result.diff.strip():
                c_files = _diff_changed_files(ev.outcome.result.diff)
                nf, ins, dels = diff_stats(ev.outcome.result.diff)
                f_str = ", ".join(c_files[:4]) + (f" +{len(c_files) - 4} more" if len(c_files) > 4 else "")
                write_fn(
                    f"  \033[33m! {nf} file(s) modified before stop:\033[0m {f_str} "
                    f"\033[32m+{ins}\033[0m \033[31m-{dels}\033[0m  \033[2m(/undo to revert · /diff to inspect)\033[0m"
                )
            qn = len(self.sessions.list_queue(ev.project_dir, ev.chat_id))
            if qn > 0:
                write_fn(f"  \033[2m· {qn} message(s) still queued (/queue · /queue run · /queue clear)\033[0m")
            return

        if ev.error:
            write_fn(f"\n\033[31m  error: {ev.error}\033[0m")
            return

        out = ev.outcome
        if out is None:
            return
        if not ev.had_streamed_output:
            if out.response_text:
                write_fn(f"\n{render_markdown_ansi(out.response_text)}")
            elif out.result.stderr.strip():
                write_fn(f"\033[31m{out.result.stderr.strip()}\033[0m")
        elif out.result.exit_code != 0 and out.result.stderr.strip():
            write_fn(f"\033[31m{out.result.stderr.strip()}\033[0m")

        write_fn(f"\n{format_turn_footer(out)}")

    def enter_session(
        self,
        project_dir: Path,
        chat_id: str,
        write_fn: Callable[[str], None],
        *,
        show_recap: bool = True,
    ) -> None:
        skey = session_key(project_dir, chat_id)
        cfg = self.sessions.get_config(project_dir, chat_id)
        write_fn(format_header(self.engine, project_dir, chat_id, cfg))

        if self.runtime.is_running(skey):
            for block in self.in_flight_rendered.get(skey, []):
                write_fn(block)
        elif self.sessions.is_unread(project_dir, chat_id):
            self.sessions.mark_unread(project_dir, chat_id, False)
            fin = self.unread_finished.pop(skey, None)
            if fin is not None and fin.outcome is not None:
                if fin.outcome.response_text:
                    write_fn(f"\n{render_markdown_ansi(fin.outcome.response_text)}")
                write_fn(f"\n{format_turn_footer(fin.outcome)}")
            else:
                turns = self.engine.store.load_turns(project_dir, chat_id=chat_id, limit=1)
                if turns and turns[-1].response.strip():
                    write_fn(f"\n{render_markdown_ansi(turns[-1].response)}")
                    write_fn(f"\n  {C_OK}✓\033[0m {C_TEXT}{turns[-1].agent}\033[0m")
        elif show_recap:
            last_turns = self.engine.store.load_turns(project_dir, chat_id=chat_id, limit=1)
            if last_turns and last_turns[-1].response.strip():
                cols = shutil.get_terminal_size((100, 24)).columns
                max_c = min(86, max(40, cols - 32))
                raw_r = strip_internal_tags(last_turns[-1].response)
                first_ln = next(
                    (
                        ln.strip().lstrip("#*-•> ").strip()
                        for ln in raw_r.splitlines()
                        if ln.strip()
                        and ln.strip().rstrip(":") not in ("Decisions", "Constraints", "Open Tasks", "Confirmed Facts", "Files Touched")
                    ),
                    "",
                )
                if first_ln:
                    recap = (first_ln[: max_c - 1] + "…") if len(first_ln) > max_c else first_ln
                    write_fn(f"  {C_MUTED}↳ last ({last_turns[-1].agent}):\033[0m {C_TEXT}{recap}\033[0m  {C_MUTED}(/log history)\033[0m")

        if not self.runtime.is_running(skey):
            qn = len(self.sessions.list_queue(project_dir, chat_id))
            if qn > 0:
                write_fn(f"  {C_WARN}· {qn} queued message(s) waiting\033[0m {C_MUTED}(/queue · /queue run · /queue clear)\033[0m")


@dataclass
class PromptAction:
    kind: Literal["submit", "switch", "project", "agent", "pin", "new", "archive", "clear", "eof"]
    text: str = ""


class TerminalPrompter:
    """Single-owner prompt_toolkit async prompter with live event draining."""

    def __init__(
        self,
        engine: WakeupEngine,
        sessions: SessionManager,
        runtime: ExecutionManager,
        view: ShellEventView,
        completer,
    ) -> None:
        from prompt_toolkit import PromptSession
        from prompt_toolkit.history import FileHistory
        from prompt_toolkit.key_binding import KeyBindings
        from prompt_toolkit.styles import Style

        self.engine = engine
        self.sessions = sessions
        self.runtime = runtime
        self.view = view
        self._active_project = Path.cwd().resolve()
        self._active_chat_id = "default"

        def _save_draft_and_exit(ev, kind: Literal["switch", "project", "agent", "new", "archive", "clear"]) -> None:
            self.sessions.set_draft(self._active_project, self._active_chat_id, ev.current_buffer.text)
            ev.app.exit(result=PromptAction(kind=kind))

        def _toggle_mode_key(ev) -> None:
            cur_cfg = self.sessions.get_config(self._active_project, self._active_chat_id)
            nxt_mode = _cycle_mode(cur_cfg.mode)
            self.sessions.set_config(
                self._active_project,
                self._active_chat_id,
                SessionConfig(cur_cfg.agent, cur_cfg.model, nxt_mode, cur_cfg.effort),
            )
            _invalidate_toolbar_cache()
            ev.app.invalidate()

        def _handle_ctrl_c(ev) -> None:
            if ev.current_buffer.text:
                ev.current_buffer.reset()
                self.sessions.set_draft(self._active_project, self._active_chat_id, "")
                return
            skey = session_key(self._active_project, self._active_chat_id)
            if self.runtime.is_running(skey):
                self.runtime.cancel_session(skey, join_timeout=0.05)
                ev.app.invalidate()
            else:
                ev.current_buffer.reset()

        def _toggle_steps_key(ev) -> None:
            global _STEPS_EXPANDED
            _STEPS_EXPANDED = not _STEPS_EXPANDED
            ev.app.invalidate()

        def _pin_draft_and_exit(ev) -> None:
            txt = ev.current_buffer.text
            self.sessions.set_draft(self._active_project, self._active_chat_id, txt)
            ev.app.exit(result=PromptAction(kind="pin", text=txt))

        kb = KeyBindings()
        kb.add("c-c")(_handle_ctrl_c)
        kb.add("c-e")(_toggle_steps_key)
        kb.add("s-tab")(_toggle_mode_key)
        kb.add("c-t")(_toggle_mode_key)
        kb.add("c-o")(lambda ev: _save_draft_and_exit(ev, "switch"))
        kb.add("c-p")(lambda ev: _save_draft_and_exit(ev, "project"))
        kb.add("c-a")(lambda ev: _save_draft_and_exit(ev, "agent"))
        kb.add("c-g")(_pin_draft_and_exit)
        kb.add("c-n")(lambda ev: _save_draft_and_exit(ev, "new"))
        kb.add("c-x")(lambda ev: _save_draft_and_exit(ev, "archive"))
        kb.add("c-l")(lambda ev: _save_draft_and_exit(ev, "clear"))
        kb.add("escape", "enter")(lambda ev: ev.current_buffer.insert_text("\n"))
        kb.add("c-j")(lambda ev: ev.current_buffer.insert_text("\n"))

        engine.cfg.state_dir.mkdir(parents=True, exist_ok=True)
        self.session = PromptSession(
            history=FileHistory(str(engine.cfg.state_dir / "wakeup_input_history")),
            completer=completer,
            complete_while_typing=True,
            key_bindings=kb,
            # Off: Ctrl+Z froze the shell into a background job and left the user stuck at zsh.
            enable_suspend=False,
            style=Style.from_dict({
                "": "#f0f4f8",
                "placeholder": "#6e7681 italic",
                "bottom-toolbar": "bg:default #d0d7de noreverse",
                "completion-menu": "bg:#1c2128 #e6edf3",
                "completion-menu.completion": "bg:#1c2128 #e6edf3",
                "completion-menu.completion.current": "bg:#2d333b #5fd7ff bold",
                "completion-menu.meta.completion": "bg:#1c2128 #8b949e",
                "completion-menu.meta.completion.current": "bg:#2d333b #d0d7de",
            }),
        )
        self._install_shrink_redraw()

    def _install_shrink_redraw(self) -> None:
        """Stop ghost prompts when the window is narrowed.

        prompt_toolkit's resize handler erases by moving the cursor up the number of rows it
        drew. When the terminal narrows, it re-wraps those rows into more rows, so the erase
        falls short and leaves a stale copy of the prompt/toolbar above the new one. On a
        width decrease, clear the visible screen (scrollback is untouched) and reset the
        renderer so the redraw starts clean. Widening doesn't re-wrap, so it keeps the default.
        """
        app = self.session.app
        orig_on_resize = app._on_resize
        last_cols = [shutil.get_terminal_size((100, 24)).columns]

        def _on_resize() -> None:
            cols = shutil.get_terminal_size((100, 24)).columns
            if cols < last_cols[0]:
                # Use ED 0 (\033[H\033[J), not ED 2 (\033[2J): macOS Terminal pushes the old
                # screen into scrollback on \033[2J, stacking ghost docks on every drag tick.
                app.output.write_raw("\033[H\033[J")
                app.output.flush()
                app.renderer.reset(leave_alternate_screen=False)
            last_cols[0] = cols
            orig_on_resize()

        app._on_resize = _on_resize  # type: ignore[method-assign]

    async def prompt_once(self, project_dir: Path, chat_id: str) -> PromptAction:
        from prompt_toolkit.formatted_text import ANSI
        from prompt_toolkit.patch_stdout import patch_stdout

        self._active_project = project_dir.resolve()
        self._active_chat_id = chat_id
        skey = session_key(self._active_project, chat_id)
        draft = self.sessions.get_draft(self._active_project, chat_id)

        from rat_core.agy_usage import maybe_sync_async

        loop = asyncio.get_running_loop()

        def _on_quota_synced() -> None:
            _invalidate_toolbar_cache()
            try:
                if self.session.app and self.session.app.is_running:
                    loop.call_soon_threadsafe(self.session.app.invalidate)
            except Exception:
                pass

        maybe_sync_async(self.engine.store, on_done=_on_quota_synced)

        def _prompt_ansi() -> ANSI:
            cfg = self.sessions.get_config(self._active_project, chat_id)
            p_col = MODE_COLORS.get(cfg.mode, "38;5;114")
            who = _short_model_name(cfg.model) or cfg.agent or "auto"
            eff = f"·{cfg.effort}" if cfg.effort and cfg.effort != "medium" else ""
            return ANSI(f"\n\033[{p_col}m{cfg.mode}{eff}\033[0m {C_MUTED}· {who}\033[0m {C_ACCENT}\033[1m❯\033[0m ")

        def _placeholder_ansi() -> ANSI:
            if self.runtime.is_running(skey):
                return ANSI("\033[38;5;242mQueue a follow-up while agent works… (^C stop · ^E toggle steps)\033[0m")
            if self.sessions.get_last_worktree(self._active_project, chat_id) is not None:
                return ANSI("\033[38;5;242mBackground worktree diff ready — /apply to merge, or ask anything…\033[0m")
            return ANSI("\033[38;5;242mAsk anything · ⇧Tab mode · ^A agent · ^O chats · ^G pin · /? help\033[0m")

        def _toolbar_ansi() -> ANSI:
            cfg = self.sessions.get_config(self._active_project, chat_id)
            return ANSI(
                _format_toolbar(
                    self.engine,
                    cfg.agent,
                    chat_id,
                    mode=cfg.mode,
                    model=cfg.model,
                    effort=cfg.effort,
                    project_dir=self._active_project,
                    runtime=self.runtime,
                    sessions=self.sessions,
                )
            )

        def _write(txt: str) -> None:
            sys.stdout.write(txt + "\n")
            sys.stdout.flush()

        stop_poll = False

        async def _poll_events() -> None:
            while not stop_poll:
                if self.view.drain_events(skey, _write):
                    try:
                        if self.session.app and self.session.app.is_running:
                            self.session.app.invalidate()
                    except Exception:
                        pass
                await asyncio.sleep(0.06)

        with patch_stdout(raw=True):
            poll_task = asyncio.create_task(_poll_events())
            try:
                res = await self.session.prompt_async(
                    _prompt_ansi,
                    default=draft,
                    placeholder=_placeholder_ansi,
                    bottom_toolbar=_toolbar_ansi,
                )
            except EOFError:
                return PromptAction(kind="eof")
            finally:
                stop_poll = True
                poll_task.cancel()
                try:
                    await poll_task
                except asyncio.CancelledError:
                    pass

        if isinstance(res, PromptAction):
            return res
        self.sessions.set_draft(self._active_project, chat_id, "")
        return PromptAction(kind="submit", text=str(res))
