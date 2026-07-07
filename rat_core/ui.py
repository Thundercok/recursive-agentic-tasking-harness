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
MODE_COLORS: dict[str, str] = {
    "build": "32",
    "plan": "33",
    "architect": "35",
    "ask": "34",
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
_TOOLBAR_TTL_SECONDS = 2.0
_TOOLBAR_CACHE: dict[str, object] = {"key": None, "ts": 0.0, "base": None}
_STEPS_EXPANDED: bool = True


def _format_duration(secs: float) -> str:
    s = max(0, int(secs))
    if s >= 60:
        return f"{s // 60}m {s % 60}s"
    return f"{secs:.1f}s"


def _invalidate_toolbar_cache() -> None:
    _TOOLBAR_CACHE["key"] = None
    _TOOLBAR_CACHE["ts"] = 0.0
    _TOOLBAR_CACHE["base"] = None


def _clean_markdown(text: str) -> str:
    return _FILE_LINK_RE.sub(r"`\1`", text)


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
    cols = width or shutil.get_terminal_size((88, 24)).columns
    buf = io.StringIO()
    c = Console(file=buf, force_terminal=True, color_system="truecolor", width=max(40, cols - 2))
    c.print(Markdown(_clean_markdown(text)))
    return buf.getvalue().rstrip()


def format_header(engine: WakeupEngine, project_dir: Path, chat_id: str, cfg: SessionConfig) -> str:
    cwd = project_dir.resolve()
    ctitle = engine.store.get_chat_title(cwd, chat_id)
    route_lbl = cfg.agent or "auto"
    cur_model = _short_model_name(cfg.model)
    if cur_model:
        route_lbl = f"{route_lbl} · {cur_model}"
    m_badge = _mode_badge(cfg.mode, show_build=True)
    eff_part = f" \033[2m({cfg.effort})\033[0m" if cfg.effort and cfg.effort != "medium" else ""
    top = f"\n\033[1;97m{cwd.name}\033[0m \033[37m/ {ctitle}\033[0m   \033[36m▸ {route_lbl}\033[0m {m_badge}{eff_part}"
    rule = "\033[90m" + ("─" * 78) + "\033[0m"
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
        "\033[32m✓\033[0m"
        if out.verdict.status == "verified"
        else ("\033[33m◐\033[0m" if out.verdict.status == "low" else "\033[31m✕\033[0m")
    )
    if out.escalated_from:
        tag = f" \033[33m(escalated: {out.escalated_from} -> {out.result.agent_name})\033[0m"
    elif out.triaged_local:
        tag = " \033[2m(local)\033[0m"
    else:
        tag = f" · {out.result.tokens // 1000}k tok" if out.result.tokens else ""
    lines.append(f"  {ic} \033[37m{out.result.agent_name} · {out.result.wall_seconds:.1f}s{tag}\033[0m")
    for u in out.verdict.unsupported_claims:
        lines.append(f"  \033[33m! unverified: {u}\033[0m")
    if out.verdict.status != "verified":
        lines.append(f"  \033[33m  check: {out.verdict.summary}\033[0m")
    if "escalation" in out.epistemic_note and not out.escalated_from:
        lines.append(f"  \033[33m! {out.epistemic_note}\033[0m")
    if out.result.diff.strip():
        changed_files = _diff_changed_files(out.result.diff)
        nf, ins, dels = diff_stats(out.result.diff)
        f_preview = ", ".join(changed_files[:4]) + (
            f" (+{len(changed_files) - 4} more)" if len(changed_files) > 4 else ""
        )
        lines.append(
            f"  \033[33m✎\033[0m \033[37m{f_preview or f'{nf} files'}\033[0m  "
            f"\033[32m+{ins}\033[0m \033[31m-{dels}\033[0m  \033[2m(/diff · /undo)\033[0m"
        )
    return "\n".join(lines)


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
    cache_key = (id(engine), str(cwd), pinned_agent, chat_id, mode, model, effort)
    if (
        _TOOLBAR_CACHE["key"] == cache_key
        and _TOOLBAR_CACHE["base"] is not None
        and (now - float(_TOOLBAR_CACHE["ts"])) < _TOOLBAR_TTL_SECONDS
    ):
        base_line = str(_TOOLBAR_CACHE["base"])
    else:
        turns = engine.store.load_turns(cwd, chat_id=chat_id)
        health = engine.assess_chat_health(turns, lane=pinned_agent)
        h_code = {"ok": "32", "drifting": "33", "rot": "31"}[health.level]
        active_lbl = pinned_agent or "auto"
        m_short = _short_model_name(model)
        if m_short:
            active_lbl = f"{active_lbl}·{m_short}"
        m_col = MODE_COLORS.get(mode, "32")
        eff_tag = f"·{effort}" if effort and effort != "medium" else ""
        mode_pill = f" \033[{m_col}m[{mode}{eff_tag}]\033[0m"
        chat_part = health.pulse_badge()
        ctitle = engine.store.get_chat_title(cwd, chat_id, turns=turns) or chat_id[:8]
        loc = f"\033[2m{cwd.name}/{ctitle[:16]}\033[0m"
        base_line = f"{loc}  \033[2m│\033[0m  \033[36m● {active_lbl}\033[0m{mode_pill}  \033[2m│\033[0m  {chat_part}"
        _TOOLBAR_CACHE["key"] = cache_key
        _TOOLBAR_CACHE["ts"] = now
        _TOOLBAR_CACHE["base"] = base_line

    dyn: list[str] = []
    skey = session_key(cwd, chat_id)
    if runtime is not None:
        wc = runtime.working_count()
        if wc > 0:
            dyn.append(f"\033[36m{wc} working\033[0m")
    if sessions is not None:
        uc = sessions.unread_count()
        if uc > 0:
            dyn.append(f"\033[32m{uc} unread\033[0m")
        qc = len(sessions.list_queue(cwd, chat_id))
        if qc > 0:
            dyn.append(f"\033[33mqueued {qc}\033[0m")

    dyn_part = ("  \033[2m·\033[0m " + " \033[2m·\033[0m ".join(dyn)) if dyn else ""
    bottom = f"{base_line}{dyn_part}  \033[2m│  ^O switch  ^A agent  ^G pin  ⇧Tab mode  /? help\033[0m"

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
                f"  \033[36m{spin}\033[0m \033[37m{headline}\033[0m  \033[2m{el_fmt} {arrow}  (^E steps · ^C stop)\033[0m"
            ]
            if _STEPS_EXPANDED and snap.steps:
                for st in snap.steps[-4:]:
                    phrase = format_step_phrase(st.verb, st.summary, st.status == "running")
                    col = "\033[37m" if st.status == "running" else "\033[2m"
                    tree_lines.append(f"    {col}{phrase} ›\033[0m")
            if snap.preview and snap.preview != "thinking…":
                tree_lines.append(f"    \033[36m▸\033[0m \033[2m{snap.preview}\033[0m")
            return "\n".join(tree_lines) + "\n" + bottom
    return bottom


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
                self.pending_steps.setdefault(ev.session_key, []).append(
                    StepRecord(ev.step, ev.verb, ev.detail, ev.detail, "done", ev.elapsed)
                )

            elif isinstance(ev, ParagraphEvent):
                p_steps = self.pending_steps.pop(ev.session_key, None)
                if p_steps:
                    el_tot = p_steps[-1].elapsed
                    summary_ln = f"\n  \033[2m▸ Ran {len(p_steps)} step(s) · {_format_duration(el_tot)}  (/steps to expand)\033[0m"
                    self._record(ev.session_key, summary_ln)
                    self.last_steps[ev.session_key] = (el_tot, p_steps)
                    if is_active:
                        write_fn(summary_ln)
                rendered = render_markdown_ansi(ev.markdown_text)
                if rendered:
                    block = f"\n{rendered}"
                    self._record(ev.session_key, block)
                    if is_active:
                        write_fn(block)

            elif isinstance(ev, TurnFinishedEvent):
                p_steps = self.pending_steps.pop(ev.session_key, None)
                if p_steps:
                    el_tot = p_steps[-1].elapsed
                    self.last_steps[ev.session_key] = (el_tot, p_steps)
                    if is_active and not ev.had_streamed_output:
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

    def enter_session(self, project_dir: Path, chat_id: str, write_fn: Callable[[str], None]) -> None:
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
                    write_fn(f"\n  \033[32m✓\033[0m \033[37m{turns[-1].agent}\033[0m")

        if not self.runtime.is_running(skey):
            qn = len(self.sessions.list_queue(project_dir, chat_id))
            if qn > 0:
                write_fn(f"  \033[33m· {qn} queued message(s) waiting\033[0m \033[2m(/queue · /queue run · /queue clear)\033[0m")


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
            enable_suspend=True,
            refresh_interval=0.12,
            style=Style.from_dict({
                "": "ansibrightcyan",
                "bottom-toolbar": "bg:default noreverse",
                "completion-menu.completion": "bg:default",
                "completion-menu.completion.current": "reverse bold",
                "completion-menu.meta.completion": "bg:default #888888",
                "completion-menu.meta.completion.current": "reverse",
            }),
        )

    async def prompt_once(self, project_dir: Path, chat_id: str) -> PromptAction:
        from prompt_toolkit.formatted_text import ANSI
        from prompt_toolkit.patch_stdout import patch_stdout

        self._active_project = project_dir.resolve()
        self._active_chat_id = chat_id
        skey = session_key(self._active_project, chat_id)
        draft = self.sessions.get_draft(self._active_project, chat_id)

        def _prompt_ansi() -> ANSI:
            cfg = self.sessions.get_config(self._active_project, chat_id)
            if cfg.mode != "build":
                p_col = MODE_COLORS.get(cfg.mode, "33")
                return ANSI(f"\n\033[{p_col}m{cfg.mode}\033[0m \033[36m▸\033[0m ")
            return ANSI("\n\033[36m▸\033[0m ")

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
