"""Drains runtime events into append-only scrollback for the active chat."""
from __future__ import annotations

import json
import os
import re
import shutil
import sys
import threading
import time
from dataclasses import asdict
from pathlib import Path
from typing import Callable

from rat import notify
from rat.lanes import lane_name
from rat.route_control import format_switch_line
from rat.engine import WakeupEngine, _plain_stdout_fallback

from rat.runtime import (
    AutoContinueEvent,
    ExecutionManager,
    ChatNote,
    JobEvent,
    ParagraphEvent,
    RouteEvent,
    StepRecord,
    SwitchEvent,
    TaskEvent,
    ToolEvent,
    TurnFinishedEvent,
    TurnStartedEvent,
)
from rat.children import by_agent
from rat.turn_budget import stopped_by_rat
from rat.subchat import load_links
from rat.ask import Ask, format_ask_box, hide_ask, parse_ask, reply_preview
from rat.order import offers_order
from rat.session import SessionManager, session_key
from rat.ui.blocks import chat_tag, format_header, format_turn_marker, format_live_tool_line, format_turn_footer
from rat.ui.blocks import _fit_plain, where_label
from rat.ui.dock import _invalidate_toolbar_cache, live_steps_enabled
from rat.ui.text import _diff_changed_files, _is_narration, file_link, render_markdown_ansi, render_reply_ansi, strip_internal_tags, diff_stats
from rat.ui.theme import C_FAINT, C_MUTED, C_OK, C_RULE, C_TEXT, C_WARN, _format_duration, _vis_len
from rat.style import C_ERROR, RESET

# Clear the visible screen only. \033[2J would push it into macOS Terminal's scrollback, and \033[3J would erase it.
_CLEAR_VISIBLE = "\033[H\033[J"


RECAP_MAX_LINES = 400  # coming back to a chat prints its whole last reply up to this; Terminal's scrollback holds it


def _tail_for_screen(rendered: str, max_lines: int = RECAP_MAX_LINES) -> str:
    """The last `max_lines` lines of a rendered reply, with a faint count of what was cut; styles are closed at the
    cut. It used to cut to the screen's height, so most replies needed /log to be read after a switch."""
    lines = rendered.splitlines()
    if max_lines <= 0 or len(lines) <= max_lines:
        return rendered
    cut = len(lines) - max_lines
    return f"{C_FAINT}  ⋮ {cut} earlier line(s) · /log for the whole reply{RESET}\n" + "\n".join(lines[cut:]) + RESET


class ShellEventView:
    """Drains RuntimeEvents on the main thread into append-only scrollback."""

    live_steps: bool | None = None  # None: follow RAT_LIVE_STEPS

    def __init__(self, engine: WakeupEngine, sessions: SessionManager, runtime: ExecutionManager) -> None:
        self.engine = engine
        self.sessions = sessions
        self.runtime = runtime
        self.in_flight_rendered: dict[str, list[str]] = {}
        self.unread_finished: dict[str, TurnFinishedEvent] = {}
        self.turn_started: dict[str, float] = {}  # when each chat's turn began, for the long-turn notify threshold
        self.pending_allow: set[str] = set()  # sessions whose last turn was blocked; the shell asks before the next prompt
        self.pending_rules: dict[str, dict] = {}  # a rule made from the last correction, offered before the next prompt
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
        # Active lane/model for the current turn, and the one that wrote its last block: "◆ answered by" marks a change.
        self.stream_route: dict[str, tuple[str, str]] = {}
        self.answered_by: dict[str, tuple[str, str]] = {}
        self.task_activity: dict[str, dict[str, TaskEvent]] = self._load_task_activity()
        self.task_history: dict[str, dict[str, dict]] = self._load_task_history()

    def _task_history_path(self) -> Path | None:
        cfg = getattr(self.engine, "cfg", None)
        state_dir = getattr(cfg, "state_dir", None)
        return Path(state_dir) / "task_history.json" if state_dir else None

    def _load_task_history(self) -> dict[str, dict[str, dict]]:
        path = self._task_history_path()
        if path is None or not path.exists():
            return {}
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except Exception as exc:
            from rat.log import warn
            warn("rat.ui.events: %s", exc, once="rat.ui.events:102")
            return {}
        return raw if isinstance(raw, dict) else {}

    def _save_task_history(self) -> None:
        path = self._task_history_path()
        if path is None:
            return
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
            tmp.write_text(json.dumps(self.task_history, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, path)
        except Exception as exc:
            from rat.log import warn
            warn("rat.ui.events: %s", exc, once="rat.ui.events:115")
            pass

    def _record_task_attempt(self, ev: TaskEvent) -> None:
        history = self.__dict__.setdefault("task_history", {})
        bucket = history.setdefault(ev.session_key, {})
        now = round(time.time(), 3)
        entry = bucket.get(ev.goal)
        if entry is None:
            entry = {
                "id": f"#{len(bucket) + 1:02d}",
                "goal": ev.goal,
                "depth": ev.depth,
                "status": ev.status,
                "updated_at": now,
                "attempts": [],
            }
            bucket[ev.goal] = entry
        else:
            entry["depth"] = ev.depth
            entry["status"] = ev.status
            entry["updated_at"] = now
        attempts = entry.setdefault("attempts", [])
        attempts.append({
            "attempt": len(attempts) + 1,
            "event_kind": ev.event_kind,
            "status": ev.status,
            "detail": ev.detail,
            "failure_kind": ev.failure_kind,
            "plan_kind": ev.plan_kind,
            "replaced": ev.replaced,
            "ts": now,
        })
        self._save_task_history()

    def _task_activity_path(self) -> Path | None:
        cfg = getattr(self.engine, "cfg", None)
        state_dir = getattr(cfg, "state_dir", None)
        return Path(state_dir) / "task_activity.json" if state_dir else None

    def _load_task_activity(self) -> dict[str, dict[str, TaskEvent]]:
        path = self._task_activity_path()
        if path is None or not path.exists():
            return {}
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except Exception as exc:
            from rat.log import warn
            warn("rat.ui.events: %s", exc, once="rat.ui.events:161")
            return {}
        if not isinstance(raw, dict):
            return {}
        loaded: dict[str, dict[str, TaskEvent]] = {}
        for skey, entries in raw.items():
            if not isinstance(entries, dict):
                continue
            bucket: dict[str, TaskEvent] = {}
            for goal, ev_data in entries.items():
                if not isinstance(ev_data, dict):
                    continue
                try:
                    bucket[goal] = TaskEvent(**ev_data)
                except TypeError:
                    continue
            if bucket:
                loaded[skey] = bucket
        return loaded

    def _save_task_activity(self) -> None:
        path = self._task_activity_path()
        if path is None:
            return
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            data = {
                skey: {goal: asdict(ev) for goal, ev in bucket.items()}
                for skey, bucket in self.task_activity.items()
                if bucket
            }
            tmp = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
            tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, path)
        except Exception as exc:
            from rat.log import warn
            warn("rat.ui.events: %s", exc, once="rat.ui.events:195")
            pass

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
            except Exception as exc:
                from rat.log import warn
                warn("rat.ui.events: %s", exc, once="rat.ui.events:210")
                break
            had_any = True
            is_active = ev.session_key == active_skey

            if isinstance(ev, TurnStartedEvent):
                self.turn_started[ev.session_key] = time.time()
                self.__dict__.setdefault("session_cwd", {})[ev.session_key] = ev.project_dir
                self.pending_ask.pop(ev.session_key, None)
                self.in_ask.pop(ev.session_key, None)
                self.__dict__.setdefault("stream_route", {}).pop(ev.session_key, None)
                self.__dict__.setdefault("answered_by", {}).pop(ev.session_key, None)
                msg = "\n" + format_turn_marker(ev.prompt, queued=ev.from_queue)
                self._record(ev.session_key, msg)
                if is_active:
                    write_fn(msg)

            elif isinstance(ev, JobEvent):
                cmd = ev.command if len(ev.command) <= 60 else ev.command[:59] + "…"
                if ev.state == "finished" and not is_active:
                    notify.notify_away(self.sessions.state, "job_finished", "RAT", f"Job {ev.job_id} finished · {cmd}")
                line = (f"\n  {C_MUTED}job {ev.job_id} started · {cmd} (log: {ev.detail}){RESET}" if ev.state == "started"
                        else f"\n  {C_MUTED}{ev.detail.strip('[]')}{RESET}")
                self._record(ev.session_key, line)
                if is_active:
                    write_fn(line)

            elif isinstance(ev, ChatNote):
                line = f"\n  {C_MUTED}{ev.text}{RESET}"
                self._record(ev.session_key, line)
                if is_active:
                    write_fn(line)

            elif isinstance(ev, TaskEvent):
                tasks = self.__dict__.setdefault("task_activity", {}).setdefault(ev.session_key, {})
                tasks[ev.goal] = ev
                self._save_task_activity()
                self._record_task_attempt(ev)
                if not ev.quiet and ev.event_kind in ("split", "replan", "conflict", "done"):
                    pad = "  " * ev.depth
                    mark = {"done": "✓", "failed": "✗", "skipped": "⊘"}.get(ev.status, "▸")
                    color = {"done": C_OK, "failed": C_ERROR, "skipped": C_WARN}.get(ev.status, C_MUTED)
                    suffix = f" · {ev.detail}" if ev.detail else ""
                    line = f"\n  {pad}{color}{mark} {ev.goal[:70]}{suffix}{RESET}"
                    self._record(ev.session_key, line)
                    if is_active:
                        write_fn(line)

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

            elif isinstance(ev, RouteEvent):
                routes = self.__dict__.setdefault("stream_route", {})
                new_route = (ev.agent, ev.model)
                if routes.get(ev.session_key) != new_route:
                    self._flush_held(ev.session_key, is_active, write_fn)
                    routes[ev.session_key] = new_route

            elif isinstance(ev, AutoContinueEvent):
                self._flush_held(ev.session_key, is_active, write_fn)
                self._emit_steps_summary(ev.session_key, is_active, write_fn)
                doing = "going on" if ev.why == "order" else "auto-continuing"
                line = f"\n  {C_MUTED}↻ {ev.why} · {doing} ({ev.round_num}/{ev.limit}){RESET}"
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
                self.__dict__.setdefault("stream_route", {}).pop(ev.session_key, None)
                self.__dict__.setdefault("answered_by", {}).pop(ev.session_key, None)
                self._set_pending_ask(ev)
                if ev.proposed_rule:
                    self.pending_rules[ev.session_key] = ev.proposed_rule
                started = self.turn_started.pop(ev.session_key, None)
                duration = time.time() - started if started is not None else None
                _invalidate_toolbar_cache()

                if is_active:
                    self._emit_finished(ev, write_fn)
                    if _was_blocked(ev):
                        self.pending_allow.add(ev.session_key)
                else:
                    if not ev.cancelled and not self.engine.store.is_archived(ev.project_dir, ev.chat_id):
                        label = f"{ev.project_dir.name}/{ev.title[:28]}"
                        kind = _finish_kind(ev, asks=ev.session_key in self.pending_ask)
                        if kind == "done" and by_agent(load_links(self.engine.store, ev.project_dir).get(ev.chat_id)):
                            continue  # its result goes to the chat that opened it, not to the user
                        self.sessions.mark_unread(ev.project_dir, ev.chat_id, True, label=label, kind=kind)
                        self.unread_finished[ev.session_key] = ev
                        tag = "failed" if ev.error else "ready"
                        write_fn(
                            f"\n  {C_MUTED}· [{label}] {tag} · ^O to switch{RESET}"
                        )
                        self._notify_finished(ev, label, duration, kind)
        return had_any

    def _notify_finished(self, ev: TurnFinishedEvent, label: str, duration: float | None, kind: str) -> None:
        """One banner per finished background turn, for the kind the dock shows."""
        if kind in ("done", "capped") and self._on_standby(ev.session_key):
            return  # a job is still running for it: the job_finished banner and the resumed turn come later
        notify.notify_away(self.sessions.state, _KIND_EVENT[kind], "RAT", _KIND_TEXT[kind].format(label=label), duration)

    def _on_standby(self, skey: str) -> bool:
        try:
            return skey in self.runtime.chats_with_running_jobs()
        except Exception as exc:
            from rat.log import warn
            warn("rat.ui.events: %s", exc, once="rat.ui.events:348")
            return False

    def _topic_shift_ask(self, ev: TurnFinishedEvent) -> Ask | None:
        is_dismissed = getattr(self.sessions, "is_topic_dismissed", None)
        if callable(is_dismissed):
            try:
                if is_dismissed(ev.project_dir, ev.chat_id):
                    return None
            except Exception as exc:
                from rat.log import warn
                warn("rat.ui.events: %s", exc, once="rat.ui.events:357")
                pass
        store = getattr(self.engine, "store", None)
        assess = getattr(self.engine, "assess_chat_health", None)
        if store is None or assess is None:
            return None
        try:
            turns = store.load_turns(ev.project_dir, chat_id=ev.chat_id)
            if not turns:
                return None
            health = assess(turns)
        except Exception as exc:
            from rat.log import warn
            warn("rat.ui.events: %s", exc, once="rat.ui.events:368")
            return None
        if getattr(health, "syndrome", "") != "topic_shift":
            return None
        prompted = self.__dict__.setdefault("topic_shift_prompted", {})
        last_n = prompted.get(ev.session_key)
        if last_n is not None and 0 <= len(turns) - last_n < 6:
            return None
        prompted[ev.session_key] = len(turns)
        return Ask(
            question="Topic shifted mid-chat — keep this context clean?",
            options=["/sub", "/new", "stay here"],
            recommended=0,
            tagged=True,
            from_agent=False,
        )

    def _set_pending_ask(self, ev: TurnFinishedEvent) -> None:
        ask = None
        if ev.outcome is not None and not ev.cancelled and not ev.error:
            ask = parse_ask(ev.outcome.response_text or "")[1]
            if ask is None:
                ask = self._topic_shift_ask(ev)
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
            # The footer names the model. Say it here only when another model already wrote part of this turn.
            route = self.__dict__.setdefault("stream_route", {}).get(skey)
            answered = self.__dict__.setdefault("answered_by", {})
            label = ""
            if route:
                if answered.get(skey, route) != route:
                    label = f"\n{C_MUTED}◆ answered by {' · '.join(x for x in route if x)}{RESET}"
                answered[skey] = route
            prefix = f"  {C_RULE}╰─{RESET}\n" if was_live else ""
            block = f"{prefix}{label}\n{rendered}"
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
                base = ev.outcome.worktree_path or Path(ev.project_dir)
                f_str = ", ".join(file_link(p, base / p) for p in c_files[:4]) + (f" +{len(c_files) - 4} more" if len(c_files) > 4 else "")
                write_fn(
                    f"  {C_WARN}! {nf} file(s) modified before stop:{RESET} {f_str} "
                    f"{C_OK}+{ins}{RESET} {C_ERROR}-{dels}{RESET}  {C_MUTED}(/undo to revert · /diff to inspect){RESET}"
                )
                cols = shutil.get_terminal_size((100, 24)).columns
                loc = where_label(ev.outcome.worktree_path, min(cols, 110) - 6 - 50)
                write_fn(f"  {C_MUTED}· {loc}{RESET}")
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
        is_cap_stop = stopped_by_rat(out.result.stopped_reason)  # a cap or loop-guard stop: rat's kill, no crash
        if not ev.had_streamed_output:
            if body:
                write_fn(f"\n{render_markdown_ansi(body, cwd=ev.project_dir)}")
            elif not ask and not is_cap_stop and out.result.stderr.strip():
                write_fn(f"{C_ERROR}{out.result.stderr.strip()}{RESET}")
        elif out.result.exit_code != 0 and not is_cap_stop and out.result.stderr.strip():
            write_fn(f"{C_ERROR}{out.result.stderr.strip()}{RESET}")

        if ask is None:
            ask = self.pending_ask.get(ev.session_key)
        if ask is not None:
            write_fn(f"\n{format_ask_box(ask, order=offers_order(ask))}")
        write_fn(f"\n{self._footer(ev.session_key, out)}")

    def _footer(self, skey: str, out) -> str:
        """The turn footer, noting a lane, model or effort change since this chat's previous turn."""
        now = (out.result.agent_name, out.model, out.effort)
        routes = self.__dict__.setdefault("last_route", {})  # tests build the view without __init__
        text = format_turn_footer(out, prev=routes.get(skey))
        routes[skey] = now
        return text

    def _last_lane(self, project_dir: Path, chat_id: str, turns: list | None = None) -> str:
        """The lane that answered this chat's last turn ("" for a new chat)."""
        if turns is None:
            turns = self.engine.store.load_turns(project_dir, chat_id=chat_id, limit=1)
        return lane_name(str(turns[-1].agent or "")) if turns else ""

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
        here = (project_dir.resolve(), chat_id)
        last_turns = None  # the chat's last turn, read once and shared by the recap and the lane note below
        prev = self.__dict__.get("_entered")
        cleared = False
        if prev is not None and prev != here:  # the chat we leave goes grey so the one we are in stands out
            p_dir, p_chat = prev
            p_title = " ".join((self.engine.store.get_chat_title(p_dir, p_chat) or p_chat[:8]).split())
            # the marker stays in scrollback as a divider; on a terminal the screen is then cleared for the new chat
            write_fn(f"\n{C_FAINT}  left {p_dir.name} / {_fit_plain(p_title, 40)} [{chat_tag(p_chat)}]{RESET}")
            if sys.stdout.isatty():
                write_fn(_CLEAR_VISIBLE)
                cleared = True
        self._entered = here
        write_fn(format_header(self.engine, project_dir, chat_id, cfg))

        if self.runtime.is_running(skey):
            # a reply that finished while you were elsewhere, then a new turn started: show it, and clear the
            # dock's "new reply" note, which would otherwise stay up for a chat you are looking at
            if self.sessions.is_unread(project_dir, chat_id):
                self.sessions.mark_unread(project_dir, chat_id, False)
                fin = self.unread_finished.pop(skey, None)
                if fin is not None and fin.outcome is not None and fin.outcome.response_text:
                    write_fn(f"\n{render_reply_ansi(fin.outcome.response_text, cwd=project_dir)}")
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
                last_turns = turns = self.engine.store.load_turns(project_dir, chat_id=chat_id, limit=1)
                if turns:
                    clean_resp = _plain_stdout_fallback(turns[-1].response)
                    if clean_resp:
                        write_fn(f"\n{render_reply_ansi(clean_resp, cwd=project_dir)}")
                    v = turns[-1].verdict  # a failed turn was shown with a green tick too
                    icon = f"{C_OK}✓" if v == "verified" else (f"{C_WARN}◐" if v == "low" else f"{C_ERROR}✕")
                    write_fn(f"\n  {icon}{RESET} {C_TEXT}{lane_name(turns[-1].agent)}{RESET}  {C_MUTED}{v}{RESET}")
        elif show_recap:
            last_turns = self.engine.store.load_turns(project_dir, chat_id=chat_id, limit=1)
            if cleared and last_turns and last_turns[-1].response.strip():
                # the screen was just cleared: bring back the last exchange so the chat is not an empty page
                cols = shutil.get_terminal_size((100, 24)).columns
                last = last_turns[-1]
                ask_line = " ".join(last.prompt.split())
                write_fn(f"\n{C_MUTED}  ▸ {_fit_plain(ask_line, cols - 5)}{RESET}")
                body = strip_internal_tags(parse_ask(last.response)[0]) or last.response
                write_fn(f"\n{_tail_for_screen(render_reply_ansi(body, cwd=project_dir))}")
                write_fn(f"  {C_MUTED}{lane_name(last.agent)} · {last.verdict} · (/log history){RESET}")
            elif last_turns and last_turns[-1].response.strip():
                cols = shutil.get_terminal_size((100, 24)).columns
                first_ln = reply_preview(last_turns[-1].response)[0]
                if first_ln:
                    who = lane_name(last_turns[-1].agent)
                    head, tail = f"  ↳ last ({who}): ", "  (/log history)"
                    # the reply gives way, never the hint: the line is one row at any width (it wrapped at 80)
                    recap = _fit_plain(first_ln, max(8, min(86, cols - 1 - _vis_len(head) - _vis_len(tail))))
                    write_fn(f"  {C_MUTED}↳ last ({who}):{RESET} {C_TEXT}{recap}{RESET}  {C_MUTED}(/log history){RESET}")

        last_lane = self._last_lane(project_dir, chat_id, last_turns)
        if last_lane and cfg.agent and cfg.agent != last_lane and not self.runtime.is_running(skey):
            write_fn(
                f"  {C_WARN}⇄ this chat last ran on {last_lane}, now pinned to {cfg.agent}{RESET} "
                f"{C_MUTED}(/agent {last_lane} to go back){RESET}"
            )

        if not self.runtime.is_running(skey):
            qn = len(self.sessions.list_queue(project_dir, chat_id))
            if qn > 0:
                write_fn(f"  {C_WARN}· {qn} queued message(s) waiting{RESET} {C_MUTED}(/queue · /queue run · /queue clear){RESET}")


# What a finished background chat is, most urgent first in the dock's mark. "done" only when nothing is left.
_KIND_EVENT = {"failed": "failed", "asks": "needs_you", "blocked": "needs_you", "check": "check_failed",
               "capped": "done", "done": "done"}
_KIND_TEXT = {"failed": "✕ {label} failed", "asks": "{label} is asking you something",
              "blocked": "{label} is asking you something", "check": "{label}: project check still failing",
              "capped": "{label} hit its turn cap", "done": "✓ {label} finished"}


def _finish_kind(ev: TurnFinishedEvent, asks: bool) -> str:
    """The kind of a finished turn: failed, asks, blocked, check, capped, or done."""
    if ev.error:
        return "failed"
    if asks:
        return "asks"
    if _was_blocked(ev):
        return "blocked"
    check = ev.outcome.check if ev.outcome is not None else None
    if check is not None and not check.passed:
        return "check"
    if getattr(getattr(ev.outcome, "result", None), "stopped_reason", "") == "turn_cap":
        return "capped"
    return "done"


def _was_blocked(ev: TurnFinishedEvent) -> bool:
    """True when the agent was denied a tool in this turn, so we can offer to allow it right away."""
    from rat.permissions import parse_denials

    res = getattr(getattr(ev, "outcome", None), "result", None)
    return bool(res is not None and not ev.cancelled and parse_denials(getattr(res, "stdout", "") or ""))
