"""The single prompt_toolkit prompt: key bindings, placeholder, dock, event polling."""
from __future__ import annotations

import asyncio
import shutil
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from rat.ask import Ask, answer_hint
from rat.next_action import PUSH_LINE, NextAction, Watch, read_next
from rat.order import offers_order, order_line
from rat import images
from rat.pastes import PasteBox
from rat.engine import WakeupEngine
from rat.jobs import describe_running as _job_line
from rat.runtime import ExecutionManager
from rat.session import SessionConfig, SessionManager, session_key
from rat.ui import dock
from rat.ui.dock import _format_toolbar, _invalidate_toolbar_cache
from rat.ui.events import ShellEventView
from rat.ui.text import _cycle_mode
from rat.ui.blocks import _fit_plain
from rat.ui.theme import C_ACCENT, C_MUTED, C_OK, MODE_STYLES, _vis_len, chat_colour
from rat.style import BOLD, C_FAINT, RESET

PROMPT_NAME_COLS = 28  # the chat title; the typed line keeps the rest
_DEFAULT = SessionConfig()


def prompt_label(title: str, mode: str, effort: str | None, *, key: str) -> str:
    """'login fix ❯ ': the chat you are typing into, in the chat's own colour. The project is first on the dock line.
    Mode and effort come first only when they are not the defaults ('plan · …', 'auto·high · …')."""
    title = _fit_plain(" ".join(title.split()) or "new chat", PROMPT_NAME_COLS)
    head = ""
    if effort and effort not in ("auto", _DEFAULT.effort):
        head = f"{MODE_STYLES.get(mode, C_OK)}{mode}·{effort}{RESET}{C_MUTED} · {RESET}"
    elif mode != _DEFAULT.mode:
        head = f"{MODE_STYLES.get(mode, C_OK)}{mode}{RESET}{C_MUTED} · {RESET}"
    col = chat_colour(key)
    return f"{head}{col}{title}{RESET} {col}{BOLD}❯{RESET} "


def ask_placeholder(ask: Ask) -> str:
    return answer_hint(ask, offers_order(ask))


def fit_placeholder(text: str, label: str, cols: int) -> str:
    """The grey hint after the prompt, cut to the room the prompt leaves, so it never wraps to a second line."""
    return _fit_plain(text, max(1, cols - 1 - _vis_len(label)))


def hug_input(session) -> None:
    """Keep the dock right under the input line. prompt_toolkit lets the input window grow to the bottom of the
    screen and reserves 8 rows for the menu whenever completion is on, so a fresh shell drew the prompt at the top,
    a dozen blank rows, then the dock at the bottom. Now the input takes only its own lines, plus room for the menu
    while a menu is open. The last draw, after Enter, gives that room back: it stays in the scrollback, and left 8
    blank rows above the output of a command picked from the menu."""
    from prompt_toolkit.filters import to_filter
    from prompt_toolkit.layout.controls import BufferControl
    from prompt_toolkit.layout.dimension import Dimension

    buf = session.default_buffer
    for win in session.layout.find_all_windows():
        if isinstance(win.content, BufferControl) and win.content.buffer is buf:
            win.dont_extend_height = to_filter(True)
            win.height = lambda: (Dimension(min=session.reserve_space_for_menu)
                                  if buf.complete_state and not session.app.is_done else Dimension())


def _safe_history(path: str):
    """A FileHistory that never keeps a line holding an API key or token (see secret_guard)."""
    from prompt_toolkit.history import FileHistory

    from rat.secret_guard import find_secrets

    class _SafeFileHistory(FileHistory):
        def append_string(self, string: str) -> None:
            if not find_secrets(string):
                super().append_string(string)

    return _SafeFileHistory(path)


@dataclass
class PromptAction:
    kind: Literal["submit", "switch", "last", "clear", "eof", "next"]
    text: str = ""
    next: NextAction | None = None  # what the grey line offered, for "next"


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
        from prompt_toolkit.application.current import get_app
        from prompt_toolkit.filters import Condition
        from prompt_toolkit.key_binding import KeyBindings
        from prompt_toolkit.keys import Keys
        from prompt_toolkit.styles import Style

        self.engine = engine
        self.sessions = sessions
        self.runtime = runtime
        self.view = view
        self.pastes = PasteBox()
        images_dir = engine.cfg.state_dir / "images"
        self._active_project = Path.cwd().resolve()
        self._active_chat_id = "default"
        self._watch: Watch | None = None

        def _save_draft_and_exit(
            ev, kind: Literal["switch", "last", "clear"]
        ) -> None:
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

        def _pending_ask():
            return self.view.pending_ask.get(session_key(self._active_project, self._active_chat_id))

        def _bind_ask_key(n: int) -> None:
            # Empty prompt + a pending "you decide" box: the digit sends option n as the reply.
            def _can() -> bool:
                ask = _pending_ask()
                return ask is not None and len(ask.options) >= n and not get_app().current_buffer.text

            @kb.add(str(n), filter=Condition(_can))
            def _answer(ev) -> None:
                ev.current_buffer.text = _pending_ask().options[n - 1]
                ev.current_buffer.validate_and_handle()

        def _write_order(ev) -> None:
            # Not sent: the user sees the limits, can change them, and Enter sends it.
            ev.current_buffer.text = order_line()
            ev.current_buffer.cursor_position = len(ev.current_buffer.text)

        def _can_do_next() -> bool:
            buf = self.session.default_buffer
            return (get_app().current_buffer is buf and not buf.text and not buf.complete_state
                    and self._watch is not None and self._watch.settled() and self._hint()[1] is not None)

        def _do_next(ev) -> None:
            action = self._hint()[1]
            if action is None:
                return
            if action.kind == "push":  # it leaves this machine: the user sees the command, and Enter runs it
                ev.current_buffer.text = PUSH_LINE
                ev.current_buffer.cursor_position = len(PUSH_LINE)
            else:
                ev.app.exit(result=PromptAction(kind="next", next=action))

        def _paste(ev) -> None:
            _insert_pasted(ev, ev.data)

        def _insert_pasted(ev, data: str) -> None:
            text = data.replace("\r\n", "\n").replace("\r", "\n")
            ev.current_buffer.insert_text(self.pastes.fold(text, images_dir))

        def _paste_clipboard(ev) -> None:
            """^V: the picture on the clipboard. ⌘V in a terminal pastes only text, so a copied screenshot did nothing."""
            picture = images.from_clipboard(images_dir)
            if picture is None:
                _insert_pasted(ev, images.clipboard_text())
            else:
                ev.current_buffer.insert_text(self.pastes.add_image(picture) + " ")

        kb = KeyBindings()
        kb.add(Keys.BracketedPaste)(_paste)
        kb.add("c-v")(_paste_clipboard)
        for _n in range(1, 10):
            _bind_ask_key(_n)
        kb.add("0", filter=Condition(lambda: offers_order(_pending_ask()) and not get_app().current_buffer.text))(_write_order)
        kb.add("enter", filter=Condition(_can_do_next))(_do_next)
        kb.add("c-c")(_handle_ctrl_c)
        kb.add("s-tab")(_toggle_mode_key)
        kb.add("c-o")(lambda ev: _save_draft_and_exit(ev, "switch"))
        kb.add("c-^")(lambda ev: _save_draft_and_exit(ev, "last"))  # vim's alternate-file key (Ctrl-6)
        kb.add("c-l")(lambda ev: _save_draft_and_exit(ev, "clear"))
        kb.add("escape", "enter")(lambda ev: ev.current_buffer.insert_text("\n"))
        kb.add("c-j")(lambda ev: ev.current_buffer.insert_text("\n"))
        # ^A ^E ^P ^N ^F ^G ^X keep their readline meaning. ^X^E opens the prompt in $VISUAL/$EDITOR and puts the
        # edited text back without sending it, so a prompt that starts an agent turn is always read once more.
        kb.add("c-x", "c-e")(lambda ev: ev.current_buffer.open_in_editor())

        engine.cfg.state_dir.mkdir(parents=True, exist_ok=True)
        self.session = PromptSession(
            history=_safe_history(str(engine.cfg.state_dir / "wakeup_input_history")),
            completer=completer,
            complete_while_typing=True,
            key_bindings=kb,
            # Off: Ctrl+Z froze the shell into a background job and left the user stuck at zsh.
            enable_suspend=False,
            style=Style.from_dict({
                "": "#f0f4f8",
                "placeholder": "#949494 italic",  # 246, as C_FAINT
                "bottom-toolbar": "bg:default #d0d7de noreverse",
                "completion-menu": "bg:#1c2128 #e6edf3",
                "completion-menu.completion": "bg:#1c2128 #e6edf3",
                "completion-menu.completion.current": "bg:#2d333b #5fd7ff bold",
                "completion-menu.meta.completion": "bg:#1c2128 #8b949e",
                "completion-menu.meta.completion.current": "bg:#2d333b #d0d7de",
            }),
        )
        self._install_shrink_redraw()
        hug_input(self.session)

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

    def _hint(self) -> tuple[str, NextAction | None]:
        """The grey text of an empty prompt, and what Enter does there (None: nothing)."""
        skey = session_key(self._active_project, self._active_chat_id)
        if self.runtime.is_running(skey):
            verb = "Enter steers live/queues" if self.runtime.has_live_steer(skey) else "Enter queues"
            steps = "" if dock.live_steps_enabled() else " · /steps shows steps"
            return f"Working… {verb} · ^C stops{steps}", None
        ask = self.view.pending_ask.get(skey)
        if ask is not None and ask.options:
            return ask_placeholder(ask), None
        if self.sessions.get_last_worktree(self._active_project, self._active_chat_id) is not None:
            return "A background diff is ready: /apply merges it", None
        action = self._watch.action if self._watch is not None else None
        return (action.text, action) if action else ("Ask anything · / commands · @ file · ⇧Tab mode", None)

    async def prompt_once(self, project_dir: Path, chat_id: str) -> PromptAction:
        from prompt_toolkit.formatted_text import ANSI
        from prompt_toolkit.patch_stdout import patch_stdout

        self._active_project = project_dir.resolve()
        self._active_chat_id = chat_id
        skey = session_key(self._active_project, chat_id)
        draft = self.sessions.get_draft(self._active_project, chat_id)

        from rat.agy_usage import maybe_sync_async

        loop = asyncio.get_running_loop()

        def _on_quota_synced() -> None:
            _invalidate_toolbar_cache()
            try:
                if self.session.app and self.session.app.is_running:
                    loop.call_soon_threadsafe(self.session.app.invalidate)
            except Exception as exc:
                from rat.log import warn
                warn("rat.ui.prompter: %s", exc, once="rat.ui.prompter:250")
                pass

        maybe_sync_async(self.engine.store, on_done=_on_quota_synced)
        chat_title = dock._short_chat_title(self.engine, self._active_project, chat_id, max_len=60)

        def _label() -> str:
            cfg = self.sessions.get_config(self._active_project, chat_id)
            return prompt_label(chat_title, cfg.mode, cfg.effort, key=skey)

        def _prompt_ansi() -> ANSI:
            run = dock.running_line(self.runtime, skey, shutil.get_terminal_size((100, 24)).columns) \
                if dock.live_steps_enabled() else ""
            jl = "".join(f"{C_MUTED}  {_job_line(r)}{RESET}\n" for r in self.runtime.running_jobs(self._active_project, chat_id))
            return ANSI(f"\n{jl}{run + chr(10) if run else ''}{_label()}")

        def _placeholder_ansi() -> ANSI:
            cols = shutil.get_terminal_size((100, 24)).columns
            return ANSI(f"{C_FAINT}{fit_placeholder(self._hint()[0], _label(), cols)}{RESET}")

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
                    task_activity=getattr(self.view, "task_activity", {}).get(skey),
                )
            )

        def _write(txt: str) -> None:
            sys.stdout.write(txt + "\n")
            sys.stdout.flush()

        stop_poll = False
        project = self._active_project
        # new for each prompt: what the last line offered may just have been done
        watch = self._watch = Watch(lambda: read_next(self.engine.store, self.sessions, project, chat_id, self.runtime.is_running))

        async def _poll_events() -> None:
            while not stop_poll:
                drained = self.view.drain_events(skey, _write)
                new_action = False
                if self.runtime.is_running(skey):
                    watch.forget()
                else:  # reads again when a turn here ended or the unread chats changed
                    new_action = watch.tick(tuple(self.sessions.state.unread_sessions or ()))
                if drained or new_action:
                    try:
                        app = self.session.app
                        if app and app.is_running:
                            app.invalidate()
                    except Exception as exc:
                        from rat.log import warn
                        warn("rat.ui.prompter: %s", exc, once="rat.ui.prompter:312")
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
        if not str(res).lstrip().startswith(("/", "!")):  # /diff or !cmd keeps the question open
            self.view.pending_ask.pop(skey, None)
        return PromptAction(kind="submit", text=self.pastes.expand(str(res)))
