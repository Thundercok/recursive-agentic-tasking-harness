"""Drains runtime events into append-only scrollback for the active chat."""
from __future__ import annotations

import re
import shutil
from pathlib import Path
from typing import Callable

from rat.pastes import collapse
from rat.route_control import format_switch_line
from rat.engine import WakeupEngine, _plain_stdout_fallback

from rat.runtime import (
    ExecutionManager,
    ParagraphEvent,
    StepRecord,
    SwitchEvent,
    ToolEvent,
    TurnFinishedEvent,
    TurnStartedEvent,
)
from rat.ask import Ask, format_ask_box, hide_ask, parse_ask
from rat.model_ladder import LadderOffer
from rat.session import SessionManager, session_key
from rat.ui.blocks import format_header, format_turn_marker, format_live_tool_line, format_turn_footer
from rat.ui.blocks import _fit_plain
from rat.ui.dock import _invalidate_toolbar_cache, live_steps_enabled
from rat.ui.text import _diff_changed_files, _is_narration, render_markdown_ansi, render_reply_ansi, strip_internal_tags, diff_stats
from rat.ui.theme import C_FAINT, C_MUTED, C_OK, C_RULE, C_TEXT, C_WARN, _format_duration
from rat.style import C_ERROR, RESET

class ShellEventView:
    """Drains RuntimeEvents on the main thread into append-only scrollback."""

    live_steps: bool | None = None  # None: follow WAKEUP_LIVE_STEPS

    def __init__(self, engine: WakeupEngine, sessions: SessionManager, runtime: ExecutionManager) -> None:
        self.engine = engine
        self.sessions = sessions
        self.runtime = runtime
        self.in_flight_rendered: dict[str, list[str]] = {}
        self.unread_finished: dict[str, TurnFinishedEvent] = {}
        self.pending_allow: set[str] = set()  # sessions whose last turn was blocked; the shell asks before the next prompt
        self.pending_ladder: dict[str, LadderOffer] = {}  # model ladder: climb or continue? asked before the next prompt
        self.pending_steps: dict[str, list[StepRecord]] = {}
        self.last_steps: dict[str, tuple[float, list[StepRecord]]] = {}
        # Short paragraph held back until we know if tools follow it (narration) or not (answer).
        self.held_para: dict[str, str] = {}
        # Narration folded into the next "Ran N steps" line instead of printed as its own block.
        self.step_caption: dict[str, str] = {}
        # Sessions whose scrollback currently ends in a run of live tool lines (no blank line between them).
        self.live_run_open: set[str] = set()
        # The question the last finished turn put to the user (digit keys answer it), per session.
        self.pending_ask: dict[str, Ask] = {}
        # Sessions whose streamed reply is inside an <ask> block right now (hidden until the box).
        self.in_ask: dict[str, bool] = {}

    def _live(self) -> bool:
        return live_steps_enabled() if self.live_steps is None else self.live_steps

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
                self.__dict__.setdefault("session_cwd", {})[ev.session_key] = ev.project_dir
                self.pending_ask.pop(ev.session_key, None)
                self.in_ask.pop(ev.session_key, None)
                msg = "\n" + format_turn_marker(ev.prompt, queued=ev.from_queue)
                self._record(ev.session_key, msg)
                if is_active:
                    write_fn(msg)

            elif isinstance(ev, ToolEvent):
                held = self.held_para.pop(ev.session_key, None)
                if self._live():
                    self._emit_live_tool(ev, held, is_active, write_fn)
                elif held:
                    prev_cap = self.step_caption.get(ev.session_key, "")
                    self.step_caption[ev.session_key] = f"{prev_cap} {held}".strip() if prev_cap else held
                self.pending_steps.setdefault(ev.session_key, []).append(
                    StepRecord(ev.step, ev.verb, ev.detail, ev.detail, "done", ev.elapsed)
                )

            elif isinstance(ev, SwitchEvent):
                self._flush_held(ev.session_key, is_active, write_fn)
                line = "\n" + format_switch_line(ev.old, ev.new, ev.model, ev.reason)
                self._record(ev.session_key, line)
                if is_active:
                    write_fn(line)

            elif isinstance(ev, ParagraphEvent):
                shown, self.in_ask[ev.session_key] = hide_ask(ev.markdown_text, self.in_ask.get(ev.session_key, False))
                if not shown:
                    continue
                self._flush_held(ev.session_key, is_active, write_fn)
                self._emit_steps_summary(ev.session_key, is_active, write_fn)
                if _is_narration(shown):
                    self.held_para[ev.session_key] = shown
                else:
                    self._emit_block(ev.session_key, shown, is_active, write_fn)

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
                        if is_active and not self._live():
                            write_fn(f"\n  {C_MUTED}▸ Ran {len(p_steps)} step(s) · {_format_duration(el_tot)}  (/steps to expand){RESET}")
                self.in_flight_rendered.pop(ev.session_key, None)
                self.live_run_open.discard(ev.session_key)
                self.in_ask.pop(ev.session_key, None)
                self._set_pending_ask(ev)
                offer = ev.outcome.ladder_offer if ev.outcome is not None and not ev.cancelled and not ev.error else None
                if offer is not None:
                    self.pending_ladder[ev.session_key] = offer
                else:
                    self.pending_ladder.pop(ev.session_key, None)
                _invalidate_toolbar_cache()

                if is_active:
                    self._emit_finished(ev, write_fn)
                    if _was_blocked(ev):
                        self.pending_allow.add(ev.session_key)
                else:
                    if not ev.cancelled:
                        self.sessions.mark_unread(ev.project_dir, ev.chat_id, True)
                        self.unread_finished[ev.session_key] = ev
                        tag = "failed" if ev.error else "ready"
                        write_fn(
                            f"\n  {C_MUTED}· [{ev.project_dir.name}/{ev.title[:28]}] {tag} · ^O to switch{RESET}"
                        )
        return had_any

    def _set_pending_ask(self, ev: TurnFinishedEvent) -> None:
        ask = None
        if ev.outcome is not None and not ev.cancelled and not ev.error:
            ask = parse_ask(ev.outcome.response_text or "")[1]
        if ask is None:
            self.pending_ask.pop(ev.session_key, None)
        else:
            self.pending_ask[ev.session_key] = ask

    def _emit_live_tool(
        self, ev: ToolEvent, narration: str | None, is_active: bool, write_fn: Callable[[str], None]
    ) -> None:
        """Tool call as one dim line; narration that led into it becomes a caption line just above."""
        skey = ev.session_key
        cols = shutil.get_terminal_size((100, 24)).columns
        lines: list[str] = []
        if narration:
            cap = " ".join(re.sub(r"[`*_]", "", narration).split())
            room = max(20, cols - 8)
            cap = _fit_plain(cap, room)
            lines.append(f"  {C_RULE}│{RESET} {C_FAINT}⋯ {cap}{RESET}")
        lines.append(format_live_tool_line(ev, cols))
        text = "\n".join(lines)
        if skey not in self.live_run_open:
            text = "\n" + text
            self.live_run_open.add(skey)
        self._record(skey, text)
        if is_active:
            write_fn(text)

    def _emit_block(self, skey: str, markdown_text: str, is_active: bool, write_fn: Callable[[str], None]) -> None:
        was_live = skey in self.live_run_open
        self.live_run_open.discard(skey)
        rendered = render_markdown_ansi(markdown_text, cwd=self.__dict__.get("session_cwd", {}).get(skey))
        if rendered:
            prefix = f"  {C_RULE}╰─{RESET}\n" if was_live else ""
            block = f"{prefix}\n{rendered}"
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
        if self._live():
            return  # every step is already on screen; /steps still has them
        head = f"▸ Ran {len(p_steps)} step(s) · {_format_duration(el_tot)}"
        if not caption:
            return  # a bare "Ran N steps" line says little; /steps still has them
        if caption:
            cols = shutil.get_terminal_size((100, 24)).columns
            room = max(20, cols - len(head) - 8)
            cap = " ".join(re.sub(r"[`*_]", "", caption).split())
            cap = _fit_plain(cap, room)
            line = f"\n  {C_MUTED}{head} — {cap}{RESET}"
        else:
            line = f"\n  {C_MUTED}{head}  (/steps to expand){RESET}"
        self._record(skey, line)
        if is_active:
            write_fn(line)

    def _emit_finished(self, ev: TurnFinishedEvent, write_fn: Callable[[str], None]) -> None:
        if ev.cancelled:
            write_fn(f"\n{C_WARN}  ✕ stopped agent process{RESET}")
            if ev.outcome is not None and ev.outcome.result.diff.strip():
                c_files = _diff_changed_files(ev.outcome.result.diff)
                nf, ins, dels = diff_stats(ev.outcome.result.diff)
                f_str = ", ".join(c_files[:4]) + (f" +{len(c_files) - 4} more" if len(c_files) > 4 else "")
                write_fn(
                    f"  {C_WARN}! {nf} file(s) modified before stop:{RESET} {f_str} "
                    f"{C_OK}+{ins}{RESET} {C_ERROR}-{dels}{RESET}  {C_MUTED}(/undo to revert · /diff to inspect){RESET}"
                )
            qn = len(self.sessions.list_queue(ev.project_dir, ev.chat_id))
            if qn > 0:
                write_fn(f"  {C_MUTED}· {qn} message(s) still queued (/queue · /queue run · /queue clear){RESET}")
            return

        if ev.error:
            write_fn(f"\n{C_ERROR}  error: {ev.error}{RESET}")
            return

        out = ev.outcome
        if out is None:
            return
        body, ask = parse_ask(out.response_text or "")
        is_cap_stop = out.result.stopped_reason == "turn_cap"
        if not ev.had_streamed_output:
            if body:
                write_fn(f"\n{render_markdown_ansi(body, cwd=ev.project_dir)}")
            elif not ask and not is_cap_stop and out.result.stderr.strip():
                write_fn(f"{C_ERROR}{out.result.stderr.strip()}{RESET}")
        elif out.result.exit_code != 0 and not is_cap_stop and out.result.stderr.strip():
            write_fn(f"{C_ERROR}{out.result.stderr.strip()}{RESET}")

        if ask is not None:
            write_fn(f"\n{format_ask_box(ask)}")
        write_fn(f"\n{self._footer(ev.session_key, out)}")

    def _footer(self, skey: str, out) -> str:
        """The turn footer, noting a lane, model or effort change since this chat's previous turn."""
        now = (out.result.agent_name, out.model, out.effort)
        routes = self.__dict__.setdefault("last_route", {})  # tests build the view without __init__
        text = format_turn_footer(out, prev=routes.get(skey))
        routes[skey] = now
        return text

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
                    write_fn(f"\n{render_reply_ansi(fin.outcome.response_text, cwd=project_dir)}")
                write_fn(f"\n{self._footer(skey, fin.outcome)}")
            else:
                turns = self.engine.store.load_turns(project_dir, chat_id=chat_id, limit=1)
                if turns:
                    clean_resp = _plain_stdout_fallback(turns[-1].response)
                    if clean_resp:
                        write_fn(f"\n{render_reply_ansi(clean_resp, cwd=project_dir)}")
                    v = turns[-1].verdict  # a failed turn was shown with a green tick too
                    icon = f"{C_OK}✓" if v == "verified" else (f"{C_WARN}◐" if v == "low" else f"{C_ERROR}✕")
                    write_fn(f"\n  {icon}{RESET} {C_TEXT}{turns[-1].agent}{RESET}  {C_MUTED}{v}{RESET}")
        elif show_recap:
            last_turns = self.engine.store.load_turns(project_dir, chat_id=chat_id, limit=1)
            if last_turns and last_turns[-1].response.strip():
                cols = shutil.get_terminal_size((100, 24)).columns
                max_c = min(86, max(40, cols - 32))
                body_r, ask_r = parse_ask(last_turns[-1].response)
                raw_r = strip_internal_tags(body_r) or (ask_r.question if ask_r else "")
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
                    write_fn(f"  {C_MUTED}↳ last ({last_turns[-1].agent}):{RESET} {C_TEXT}{recap}{RESET}  {C_MUTED}(/log history){RESET}")

        if not self.runtime.is_running(skey):
            qn = len(self.sessions.list_queue(project_dir, chat_id))
            if qn > 0:
                write_fn(f"  {C_WARN}· {qn} queued message(s) waiting{RESET} {C_MUTED}(/queue · /queue run · /queue clear){RESET}")


def _was_blocked(ev: TurnFinishedEvent) -> bool:
    """True when the agent was denied a tool in this turn, so we can offer to allow it right away."""
    from rat.permissions import parse_denials

    res = getattr(getattr(ev, "outcome", None), "result", None)
    return bool(res is not None and not ev.cancelled and parse_denials(getattr(res, "stdout", "") or ""))
