"""Clean 1-pane native-transparent TUI over `WakeupEngine` (no permanent sidebar clutter)."""
from __future__ import annotations

import os
import time
from pathlib import Path

from rich.markdown import Markdown
from rich.text import Text
from textual import on, work
from textual.app import App, ComposeResult
from textual.binding import Binding
from textual.containers import Vertical
from textual.screen import ModalScreen
from textual.widgets import Input, OptionList, RichLog, Static
from textual.widgets.option_list import Option

from rat_core.engine import HandoffOutcome, TurnOutcome, WakeupEngine, diff_stats, smooth_bar
from rat_core.runlog import read_entries

SPINNER_FRAMES = ("⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏")
CYCLE_AGENTS: list[str | None] = [None, "agy-claude", "agy-gemini", "claude", "ollama"]


class FastLog(RichLog):
    """Snappy non-animated scrolling for terminal trackpad/wheel."""

    def scroll_up(self, *, animate: bool = False, **kwargs) -> None:
        super().scroll_up(animate=False, **kwargs)

    def scroll_down(self, *, animate: bool = False, **kwargs) -> None:
        super().scroll_down(animate=False, **kwargs)

    def _on_mouse_scroll_up(self, event) -> None:
        event.stop()
        self.scroll_relative(y=-6, animate=False)

    def _on_mouse_scroll_down(self, event) -> None:
        event.stop()
        self.scroll_relative(y=6, animate=False)


class PromptInput(Input):
    """Borderless 1-line input forwarding app-level hotkeys and PageUp/PageDown."""

    async def _on_key(self, event) -> None:
        key = event.key
        if key == "pageup":
            event.prevent_default()
            event.stop()
            self.app.query_one("#log", RichLog).scroll_page_up(animate=False)
            return
        if key == "pagedown":
            event.prevent_default()
            event.stop()
            self.app.query_one("#log", RichLog).scroll_page_down(animate=False)
            return
        actions = {
            "ctrl+a": "action_cycle_agent",
            "ctrl+p": "action_pick_project",
            "ctrl+o": "action_pick_chat",
            "ctrl+n": "action_new_chat",
            "ctrl+l": "action_clear_log",
        }
        if key in actions:
            event.prevent_default()
            event.stop()
            getattr(self.app, actions[key])()
            return
        await super()._on_key(event)


class FuzzyPickerModal(ModalScreen[str | None]):
    """Featherweight on-demand fuzzy picker (disappears immediately on Enter/Esc)."""

    BINDINGS = [Binding("escape", "cancel", "Cancel")]

    CSS = """
    FuzzyPickerModal { align: center middle; background: transparent; }
    #picker-box {
        width: 62; max-height: 18;
        background: $surface; border: round ansi_bright_black; padding: 0 1;
    }
    #picker-title { height: 1; color: ansi_bright_black; }
    #picker-filter {
        height: 1; background: transparent; border: none; color: ansi_default; padding: 0;
    }
    #picker-list {
        height: 12; background: transparent; border: none;
        scrollbar-size: 1 1; scrollbar-background: transparent;
    }
    """

    def __init__(self, title: str, items: list[tuple[str, str]]) -> None:
        super().__init__()
        self._title = title
        self._items = items  # list of (id, label)
        self._filtered = list(items)

    def compose(self) -> ComposeResult:
        with Vertical(id="picker-box"):
            yield Static(f"{self._title}  ·  ↑/↓ Enter  ·  Esc", id="picker-title")
            yield Input(placeholder="type to filter...", id="picker-filter")
            yield OptionList(id="picker-list")

    def on_mount(self) -> None:
        self._refresh("")
        self.query_one("#picker-filter", Input).focus()

    def _refresh(self, query: str) -> None:
        q = query.strip().lower()
        self._filtered = [(k, lbl) for k, lbl in self._items if q in lbl.lower()] if q else list(self._items)
        ol = self.query_one("#picker-list", OptionList)
        ol.clear_options()
        for k, lbl in self._filtered:
            ol.add_option(Option(lbl, id=k))
        if self._filtered:
            ol.highlighted = 0

    @on(Input.Changed, "#picker-filter")
    def _on_changed(self, event: Input.Changed) -> None:
        self._refresh(event.value)

    @on(Input.Submitted, "#picker-filter")
    def _on_submitted(self) -> None:
        ol = self.query_one("#picker-list", OptionList)
        if self._filtered:
            idx = max(0, min(ol.highlighted or 0, len(self._filtered) - 1))
            self.dismiss(self._filtered[idx][0])
        else:
            self.dismiss(None)

    def on_key(self, event) -> None:
        if event.key in ("down", "up") and self._filtered:
            ol = self.query_one("#picker-list", OptionList)
            ol.action_cursor_down() if event.key == "down" else ol.action_cursor_up()
            event.prevent_default()

    @on(OptionList.OptionSelected, "#picker-list")
    def _on_selected(self, event: OptionList.OptionSelected) -> None:
        self.dismiss(event.option_id)

    def action_cancel(self) -> None:
        self.dismiss(None)


class WakeupTUI(App[None]):
    """Minimal full-width 1-pane native-transparent terminal workspace."""

    ENABLE_COMMAND_PALETTE = False
    ansi_color = True

    CSS = """
    Screen { background: transparent; color: ansi_default; }
    #top-bar { height: 1; background: transparent; color: ansi_default; padding: 0 2; }
    #divider-top, #divider-bottom {
        height: 1; background: transparent; color: ansi_bright_black; padding: 0 2;
    }
    #log {
        height: 1fr; background: transparent; padding: 1 2;
        scrollbar-size: 1 1; scrollbar-background: transparent;
        scrollbar-color: ansi_bright_black; scrollbar-color-hover: ansi_default;
    }
    #prompt-input {
        height: 1; background: transparent; border: none; color: ansi_default; padding: 0 2;
    }
    #prompt-input:focus { border: none; }
    #status-bar { height: 1; background: transparent; color: ansi_default; padding: 0 2; }
    """

    BINDINGS = [
        Binding("ctrl+p", "pick_project", "Projects", show=False, priority=True),
        Binding("ctrl+o", "pick_chat", "Chats", show=False, priority=True),
        Binding("ctrl+n", "new_chat", "New Chat", show=False, priority=True),
        Binding("ctrl+a", "cycle_agent", "Agent", show=False, priority=True),
        Binding("ctrl+l", "clear_log", "Clear", show=False, priority=True),
        Binding("ctrl+q", "quit", "Quit", show=False, priority=True),
    ]

    def __init__(self, engine: WakeupEngine | None = None, initial_project: Path | None = None) -> None:
        super().__init__()
        self.engine = engine or WakeupEngine()
        self.store = self.engine.store
        self._state = self.store.load_state()
        self._busy = False
        self._run_started = 0.0
        self._run_label = ""
        self._spin_idx = 0

        if initial_project is not None and initial_project.is_dir():
            os.chdir(initial_project)
            self.store.record_project_visit(initial_project, self._state)
        elif Path.cwd().resolve() == Path.home().resolve() and self._state.last_project:
            lp = Path(self._state.last_project)
            if lp.is_dir():
                os.chdir(lp)
        elif (Path.cwd() / ".git").exists():
            self.store.record_project_visit(Path.cwd(), self._state)

        self._pinned_agent: str | None = self._state.pinned_agent
        self._chat_id: str = self.store.get_active_chat(Path.cwd().resolve(), self._state)

    def compose(self) -> ComposeResult:
        yield Static("", id="top-bar")
        yield Static("─" * 160, id="divider-top")
        yield FastLog(id="log", wrap=True, highlight=False, markup=False)
        yield Static("─" * 160, id="divider-bottom")
        yield PromptInput(placeholder="▸ ask anything, or /help", id="prompt-input")
        yield Static("", id="status-bar")

    def on_mount(self) -> None:
        self._refresh_bars()
        self._render_chat_view()
        self.set_interval(0.25, self._tick_spinner)
        self.set_interval(5.0, self._refresh_bars)
        self.query_one("#prompt-input", Input).focus()

    def _tick_spinner(self) -> None:
        if self._busy:
            self._spin_idx = (self._spin_idx + 1) % len(SPINNER_FRAMES)
            self._refresh_bars()

    def _refresh_bars(self) -> None:
        cwd = Path.cwd().resolve()
        proj = cwd.name if cwd != Path.home().resolve() else "~"
        ctitle = self.store.get_chat_title(cwd, self._chat_id)
        turns = self.store.load_turns(cwd, chat_id=self._chat_id)
        health = self.engine.assess_chat_health(turns)
        h_col = {"ok": "green", "drifting": "yellow", "rot": "red"}[health.level]

        top = Text()
        top.append(proj, style="bold")
        top.append(f" / {ctitle}   ", style="dim")
        top.append(health.short_badge(), style=h_col)
        if self._busy:
            elapsed = time.perf_counter() - self._run_started
            top.append(f"   {SPINNER_FRAMES[self._spin_idx]} {self._run_label} · {elapsed:.1f}s", style="bold cyan")
        self.query_one("#top-bar", Static).update(top)

        bar = Text()
        if self._busy:
            bar.append(f"{SPINNER_FRAMES[self._spin_idx]} {self._run_label}  ", style="bold cyan")
        elif self._pinned_agent:
            bar.append(f"● {self._pinned_agent}  ", style="bold cyan")
        else:
            bar.append("● auto  ", style="bold cyan")

        bar.append(f"chat {health.remaining_pct:>3.0f}% ")
        bar.append(smooth_bar(health.remaining_pct, 10), style=h_col)

        ac7, ac5 = self.store.effective_agy_quota("agy-claude")
        ag7, ag5 = self.store.effective_agy_quota("agy-gemini")
        h5_c, d7_c = self.store.read_claude_limits()
        quotas: list[str] = []
        if ac7 is not None:
            quotas.append(f"agy-c {ac7:.0f}%" + (f"/{ac5:.0f}%" if ac5 is not None else ""))
        if ag7 is not None:
            quotas.append(f"agy-g {ag7:.0f}%" + (f"/{ag5:.0f}%" if ag5 is not None else ""))
        if d7_c is not None:
            quotas.append(f"cl {d7_c:.0f}%" + (f"/{h5_c:.0f}%" if h5_c is not None else ""))
        if quotas:
            bar.append("  │  7d/5h: ", style="dim")
            bar.append(" · ".join(quotas))

        bar.append("  │  ", style="dim")
        bar.append("^P proj  ^O chats  ^N new  ^A agent  ^Q quit", style="bright_black")
        self.query_one("#status-bar", Static).update(bar)

    def _render_chat_view(self) -> None:
        rl = self.query_one("#log", RichLog)
        rl.clear()
        cwd = Path.cwd().resolve()
        turns = self.store.load_turns(cwd, chat_id=self._chat_id, limit=20)
        if not turns:
            mode = "auto-triage (light -> ollama, repo -> cloud)" if not self._pinned_agent else f"pinned: {self._pinned_agent}"
            rl.write(Text(f"Ready in {cwd.name} · {mode}", style="dim"))
            return
        for t in turns:
            rl.write(Text(f"\n▸ {t.prompt.strip()}", style="bold"))
            ic = "✓" if t.verdict == "verified" else ("◐" if t.verdict == "low" else "✕")
            meta = f"  {ic} {t.agent}" + (f" · {t.tokens // 1000}k tok" if t.tokens else "")
            if t.diff.strip():
                nf, ins, dels = diff_stats(t.diff)
                meta += f" · {nf} files +{ins} -{dels}"
            rl.write(Text(meta, style="dim"))
            if t.response.strip():
                rl.write(Markdown(t.response.strip()))

    def action_pick_project(self) -> None:
        if self._busy:
            return
        cur = Path.cwd().resolve()
        projects = self.store.discover_projects(self._state)
        items = [(str(p), ("▸ " if p == cur else "  ") + p.name) for p in projects]

        def _done(picked: str | None) -> None:
            if picked and Path(picked).is_dir():
                proj = Path(picked)
                os.chdir(proj)
                self.store.record_project_visit(proj, self._state)
                self._chat_id = self.store.get_active_chat(proj, self._state)
                self._refresh_bars()
                self._render_chat_view()
            self.query_one("#prompt-input", Input).focus()

        self.push_screen(FuzzyPickerModal("Switch project", items), _done)

    def action_pick_chat(self) -> None:
        if self._busy:
            return
        cwd = Path.cwd().resolve()
        chats = self.store.list_chats(cwd)
        items: list[tuple[str, str]] = [("__NEW__", "+ New Chat")]
        for c in chats:
            mark = "● " if c.chat_id == self._chat_id else "· "
            items.append((c.chat_id, f"{mark}{c.title} ({c.turns}t)"))

        def _done(picked: str | None) -> None:
            if picked == "__NEW__":
                self._chat_id = self.store.create_chat(cwd, self._state)
            elif picked:
                self._chat_id = picked
                self.store.set_active_chat(cwd, picked, self._state)
            if picked:
                self._refresh_bars()
                self._render_chat_view()
            self.query_one("#prompt-input", Input).focus()

        self.push_screen(FuzzyPickerModal(f"Chats in {cwd.name}", items), _done)

    def action_clear_log(self) -> None:
        self.query_one("#log", RichLog).clear()

    def action_new_chat(self) -> None:
        if self._busy:
            return
        self._chat_id = self.store.create_chat(Path.cwd().resolve(), self._state)
        self._refresh_bars()
        self._render_chat_view()
        self.query_one("#prompt-input", Input).focus()

    def action_cycle_agent(self) -> None:
        if self._busy:
            return
        idx = CYCLE_AGENTS.index(self._pinned_agent) if self._pinned_agent in CYCLE_AGENTS else 0
        self._pinned_agent = CYCLE_AGENTS[(idx + 1) % len(CYCLE_AGENTS)]
        self._state.pinned_agent = self._pinned_agent
        self.store.save_state(self._state)
        self._refresh_bars()

    @on(Input.Submitted, "#prompt-input")
    def _on_submit(self, event: Input.Submitted) -> None:
        inp = self.query_one("#prompt-input", Input)
        line = event.value.strip()
        inp.value = ""
        if not line:
            return
        rl = self.query_one("#log", RichLog)
        if self._busy:
            rl.write(Text("  still running previous turn...", style="yellow"))
            return

        if line in ("/q", "/quit", "/exit", "exit", "quit"):
            self.exit()
            return
        if line in ("/clear", "/cls", "clear", "cls"):
            self.action_clear_log()
            return
        if line in ("/p", "/project"):
            self.action_pick_project()
            return
        if line.startswith("/p ") or line.startswith("/project "):
            target = self.store.resolve_project(line.split(maxsplit=1)[1], self._state)
            if target:
                os.chdir(target)
                self.store.record_project_visit(target, self._state)
                self._chat_id = self.store.get_active_chat(target, self._state)
                self._refresh_bars()
                self._render_chat_view()
            else:
                rl.write(Text("✕ project not found", style="red"))
            return
        if line in ("/c", "/chats"):
            self.action_pick_chat()
            return
        if line in ("/new", "/reset") or line.startswith("/new "):
            title = line[4:].strip() or None if line.startswith("/new ") else None
            self._chat_id = self.store.create_chat(Path.cwd().resolve(), self._state, title=title)
            self._refresh_bars()
            self._render_chat_view()
            return
        if line in ("/handoff", "/compact"):
            cwd = Path.cwd().resolve()
            if not self.store.load_turns(cwd, chat_id=self._chat_id):
                rl.write(Text("  nothing to handoff yet", style="dim"))
                return
            self._busy, self._run_started, self._run_label = True, time.perf_counter(), "ollama-handoff"
            self._refresh_bars()
            self._run_handoff_worker(cwd, self._chat_id)
            return
        if line.startswith("/rename "):
            new_t = line[8:].strip()
            if new_t:
                self.store.rename_chat(Path.cwd().resolve(), self._chat_id, new_t)
                self._refresh_bars()
            return
        if line == "/diff":
            turns = self.store.load_turns(Path.cwd().resolve(), chat_id=self._chat_id, limit=1)
            rl.write(Text(turns[-1].diff if (turns and turns[-1].diff.strip()) else "  no diff in last turn", style="dim"))
            return
        if line in ("/h", "/history"):
            for e in read_entries(self.engine.cfg.runlog_file)[-10:]:
                ic = "✓" if e.verdict == "verified" else ("◐" if e.verdict == "low" else "✕")
                rl.write(Text(f"  {ic} {e.task_id:<24} {e.agent:<11} {e.seconds:>5.1f}s  {e.timestamp}", style="dim"))
            return
        if line.startswith("/quota "):
            parts = line.split()
            if len(parts) >= 3 and parts[1] in ("agy-claude", "agy-gemini"):
                try:
                    d7 = int(parts[2].rstrip("%"))
                    h5 = int(parts[3].rstrip("%")) if len(parts) >= 4 else None
                    self.store.write_agy_limit(parts[1], d7, h5)
                    self._refresh_bars()
                    rl.write(Text(f"▸ saved {parts[1]}: 7d {d7}%" + (f" · 5h {h5}%" if h5 is not None else ""), style="cyan"))
                except ValueError:
                    rl.write(Text("✕ invalid percentage", style="red"))
            else:
                rl.write(Text("  usage: /quota <agy-claude|agy-gemini> <7d%> [5h%]", style="yellow"))
            return
        if line.startswith("/agent") or line.startswith("/a "):
            parts = line.split(maxsplit=1)
            if len(parts) < 2:
                self.action_cycle_agent()
                return
            choice = parts[1].strip().lower()
            if choice == "auto":
                self._pinned_agent = None
            else:
                try:
                    self._pinned_agent = self.engine.choose_agent(preferred=choice).agent
                except Exception as exc:
                    rl.write(Text(f"✕ {exc}", style="red"))
                    return
            self._state.pinned_agent = self._pinned_agent
            self.store.save_state(self._state)
            self._refresh_bars()
            return
        if line in ("/help", "/?"):
            for ln in (
                "  Ctrl+P / /p [name]      switch git project (fuzzy popup)",
                "  Ctrl+O / /c             switch or create chat in current project",
                "  Ctrl+N / /new [title]   start fresh chat",
                "  /handoff                distill clean state via local Ollama (0 quota) -> new chat",
                "  Ctrl+A / /agent <id>    auto-triage or pin (agy-claude|agy-gemini|claude|ollama)",
                "  /rename <t> · /quota <lane> <7d> [5h] · /diff · /history · clear · Ctrl+Q",
            ):
                rl.write(Text(ln, style="dim"))
            return

        cwd = Path.cwd().resolve()
        dec = self.engine.choose_agent(prompt=line, preferred=self._pinned_agent)
        rl.write(Text(f"\n▸ {line}", style="bold"))
        self._busy, self._run_started, self._run_label = True, time.perf_counter(), dec.agent
        self._refresh_bars()
        self._run_turn_worker(line, cwd, self._chat_id, self._pinned_agent)

    @work(thread=True)
    def _run_turn_worker(self, prompt: str, workdir: Path, chat_id: str, pinned: str | None) -> None:
        try:
            outcome = self.engine.execute_chat_turn(prompt, workdir, chat_id, self._state, pinned_agent=pinned)
            self.call_from_thread(self._on_turn_done, outcome)
        except Exception as exc:
            self.call_from_thread(self._on_worker_err, str(exc))

    def _on_turn_done(self, out: TurnOutcome) -> None:
        self._busy = False
        rl = self.query_one("#log", RichLog)
        ic = "✓" if out.verdict.status == "verified" else ("◐" if out.verdict.status == "low" else "✕")
        col = "green" if out.verdict.status == "verified" else ("yellow" if out.verdict.status == "low" else "red")
        meta = Text()
        meta.append(f"  {ic} Worked for {out.result.wall_seconds:.1f}s", style=col)
        meta.append(f" · {out.result.agent_name}", style="dim")
        if out.triaged_local:
            meta.append(" (auto-triage · 0 quota)", style="green")
        elif out.result.tokens is not None:
            meta.append(f" · {out.result.tokens // 1000}k tok", style="dim")
        rl.write(meta)
        for u in out.verdict.unsupported_claims:
            rl.write(Text(f"  ! unverified: {u}", style="yellow"))
        if out.response_text:
            rl.write(Markdown(out.response_text))
        elif out.result.stderr.strip():
            rl.write(Text(out.result.stderr.strip(), style="red"))
        if out.result.diff.strip():
            nf, ins, dels = diff_stats(out.result.diff)
            dl = Text()
            dl.append(f"  {nf} files changed ", style="dim")
            dl.append(f"+{ins}", style="green")
            dl.append(" ")
            dl.append(f"-{dels}", style="red")
            dl.append("  (/diff to review)", style="dim")
            rl.write(dl)
        self._refresh_bars()

    @work(thread=True)
    def _run_handoff_worker(self, workdir: Path, old_chat_id: str) -> None:
        try:
            pkt = self.engine.run_handoff(workdir, old_chat_id, self._state, use_ollama=True)
            self.call_from_thread(self._on_handoff_done, pkt)
        except Exception as exc:
            self.call_from_thread(self._on_worker_err, str(exc))

    def _on_handoff_done(self, pkt: HandoffOutcome) -> None:
        self._busy = False
        self._chat_id = pkt.new_chat_id
        self._refresh_bars()
        self._render_chat_view()
        src = "local Ollama (0 quota)" if pkt.used_ollama else "deterministic extractor"
        self.query_one("#log", RichLog).write(
            Text(f"\n✓ Clean handoff via {src}: ~{pkt.tokens_before // 1000}k -> ~{pkt.tokens_after} tok.", style="green")
        )

    def _on_worker_err(self, err: str) -> None:
        self._busy = False
        self.query_one("#log", RichLog).write(Text(f"✕ error: {err}", style="red"))
        self._refresh_bars()
