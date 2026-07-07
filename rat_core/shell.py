"""Native macOS Terminal interactive shell over `WakeupEngine` (no alternate screen).

Uses normal stdout + Rich Markdown rendering + `fzf` (with prompt_toolkit fallback)
for `Ctrl+P` (project picker) and `Ctrl+O` (chat picker), plus a seamless 1-line
bottom status bar (transparent `bottom_toolbar` while typing + live spinner while running).
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

from rich.console import Console
from rich.markdown import Markdown

from rat_core.engine import WakeupEngine, diff_stats, expand_file_attachments, smooth_bar
from rat_core.runlog import read_entries
from rat_core.store import WakeupState

SPINNER_FRAMES = ("⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏")
CYCLE_AGENTS: list[str | None] = [None, "agy-claude", "agy-gemini", "claude", "ollama"]


def _short_cwd() -> str:
    cwd, home = Path.cwd().resolve(), Path.home().resolve()
    if cwd == home:
        return "~"
    try:
        return "~/" + str(cwd.relative_to(home))
    except ValueError:
        return str(cwd)


def _fzf_pick(
    prompt_label: str,
    items: list[tuple[str, str]],
    expect_keys: tuple[str, ...] = (),
) -> tuple[str | None, str]:
    """Use native `fzf --height 40% --reverse`; returns (selected_key, pressed_key)."""
    if not items:
        return None, ""
    if shutil.which("fzf"):
        lines = [f"{k}\t{lbl}" for k, lbl in items]
        cmd = [
            "fzf",
            "--height=40%",
            "--reverse",
            "--border=none",
            "--with-nth=2..",
            "--delimiter=\t",
            f"--prompt={prompt_label} ▸ ",
        ]
        if expect_keys:
            cmd.append("--expect=" + ",".join(expect_keys))
        proc = subprocess.run(
            cmd,
            input="\n".join(lines),
            stdout=subprocess.PIPE,
            text=True,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            out_lines = proc.stdout.splitlines()
            if expect_keys and len(out_lines) >= 2:
                pressed = out_lines[0].strip()
                selected = out_lines[1].split("\t", 1)[0]
                return selected, pressed
            return out_lines[0].split("\t", 1)[0], ""
        return None, ""

    # Fallback: prompt_toolkit fuzzy completer
    from prompt_toolkit import prompt as pt_prompt
    from prompt_toolkit.completion import FuzzyWordCompleter
    from prompt_toolkit.formatted_text import ANSI

    by_lbl = {lbl: k for k, lbl in items}
    try:
        picked = pt_prompt(
            ANSI(f"\033[36m  {prompt_label} ▸ \033[0m"),
            completer=FuzzyWordCompleter(list(by_lbl.keys())),
            complete_while_typing=True,
        ).strip()
    except (EOFError, KeyboardInterrupt):
        return None, ""
    return by_lbl.get(picked), ""


class _LiveSpinner:
    """Draws a 1-line live spinner in normal Terminal while an agent is thinking."""

    def __init__(self, label: str) -> None:
        self._label = label
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._t0 = 0.0

    def __enter__(self) -> "_LiveSpinner":
        if sys.stdout.isatty():
            self._t0 = time.perf_counter()
            self._thread = threading.Thread(target=self._run, daemon=True)
            self._thread.start()
        return self

    def _run(self) -> None:
        i = 0
        while not self._stop.wait(0.15):
            el = time.perf_counter() - self._t0
            frame = SPINNER_FRAMES[i % len(SPINNER_FRAMES)]
            sys.stdout.write(f"\r\033[2K  \033[36m{frame} {self._label}\033[0m \033[2m· {el:.1f}s\033[0m")
            sys.stdout.flush()
            i += 1

    def stop(self) -> None:
        if not self._stop.is_set():
            self._stop.set()
            if self._thread is not None:
                self._thread.join(timeout=0.5)
                sys.stdout.write("\r\033[2K")
                sys.stdout.flush()

    def __exit__(self, *_) -> None:
        self.stop()


def _format_toolbar(engine: WakeupEngine, pinned_agent: str | None, chat_id: str) -> str:
    cwd = Path.cwd().resolve()
    turns = engine.store.load_turns(cwd, chat_id=chat_id)
    health = engine.assess_chat_health(turns)
    h_code = {"ok": "32", "drifting": "33", "rot": "31"}[health.level]
    active_lbl = pinned_agent or "auto"

    ac7, ac5 = engine.store.effective_agy_quota("agy-claude")
    ag7, ag5 = engine.store.effective_agy_quota("agy-gemini")
    h5_c, d7_c = engine.store.read_claude_limits()
    quotas: list[str] = []
    if ac7 is not None:
        quotas.append(f"agy-c {ac7:.0f}%" + (f"/{ac5:.0f}%" if ac5 is not None else ""))
    if ag7 is not None:
        quotas.append(f"agy-g {ag7:.0f}%" + (f"/{ag5:.0f}%" if ag5 is not None else ""))
    if d7_c is not None:
        quotas.append(f"cl {d7_c:.0f}%" + (f"/{h5_c:.0f}%" if h5_c is not None else ""))
    q_str = ("  \033[2m│\033[0m  " + " · ".join(quotas)) if quotas else ""

    rem_k = f"{health.remaining_tokens // 1000}k"
    cap_k = f"{health.token_cap // 1000}k"
    handoff_hint = " \033[31m/handoff\033[0m" if health.level == "rot" else ""
    return (
        f"\033[36m● {active_lbl}\033[0m  "
        f"chat {health.remaining_pct:.0f}% \033[{h_code}m{smooth_bar(health.remaining_pct, 10)}\033[0m "
        f"\033[2m({rem_k}/{cap_k})\033[0m{handoff_hint}"
        f"{q_str}  \033[2m│  ^P proj  ^O chats  ^N new  ^A agent\033[0m"
    )


def _print_header(engine: WakeupEngine, chat_id: str, pinned_agent: str | None) -> None:
    cwd = Path.cwd().resolve()
    ctitle = engine.store.get_chat_title(cwd, chat_id)
    turns = engine.store.load_turns(cwd, chat_id=chat_id)
    health = engine.assess_chat_health(turns)
    h_code = {"ok": "32", "drifting": "33", "rot": "31"}[health.level]
    mode = pinned_agent or "auto (triage: on)"
    print(f"\033[1m{cwd.name}\033[0m \033[2m/ {ctitle}\033[0m   \033[{h_code}m{health.short_badge()}\033[0m   \033[36m▸ {mode}\033[0m")
    print("\033[2m" + ("─" * 78) + "\033[0m")
    if turns:
        for t in turns[-2:]:
            p_s = t.prompt.strip().splitlines()[0][:72]
            r_s = (t.response.strip().splitlines()[0][:72] if t.response.strip() else "")
            print(f"  \033[2m> {p_s}\033[0m")
            if r_s:
                print(f"  \033[2m  {t.agent}: {r_s}\033[0m")


def run_shell(engine: WakeupEngine, initial_project: Path | None = None) -> int:
    """Run native macOS Terminal interactive session over `WakeupEngine`."""
    console = Console()
    store = engine.store
    state: WakeupState = store.load_state()

    if initial_project is not None and initial_project.is_dir():
        os.chdir(initial_project)
        store.record_project_visit(initial_project, state)
    elif (Path.cwd() / ".git").exists():
        store.record_project_visit(Path.cwd(), state)

    pinned_agent: str | None = state.pinned_agent
    chat_id = store.get_active_chat(Path.cwd().resolve(), state)

    _print_header(engine, chat_id, pinned_agent)

    session = None
    if sys.stdin.isatty() and sys.stdout.isatty():
        try:
            from prompt_toolkit import PromptSession
            from prompt_toolkit.completion import WordCompleter
            from prompt_toolkit.history import FileHistory
            from prompt_toolkit.key_binding import KeyBindings
            from prompt_toolkit.styles import Style

            kb = KeyBindings()
            kb.add("c-p")(lambda ev: ev.app.exit(result="__PICK_PROJECT__"))
            kb.add("c-o")(lambda ev: ev.app.exit(result="__PICK_CHAT__"))
            kb.add("c-n")(lambda ev: ev.app.exit(result="/new"))
            kb.add("c-x")(lambda ev: ev.app.exit(result="/archive"))
            kb.add("c-a")(lambda ev: ev.app.exit(result="__CYCLE_AGENT__"))
            kb.add("c-l")(lambda ev: ev.app.exit(result="/clear"))

            engine.cfg.state_dir.mkdir(parents=True, exist_ok=True)
            words = [
                "/p", "/c", "/new", "/handoff", "/archive", "/unarchive",
                "/rename", "/agent", "/quota", "/diff", "/history", "/clear", "/help", "/quit",
            ]
            session = PromptSession(
                history=FileHistory(str(engine.cfg.state_dir / "wakeup_input_history")),
                completer=WordCompleter(words, sentence=True),
                key_bindings=kb,
                style=Style.from_dict({
                    "bottom-toolbar": "bg:default noreverse",
                    "completion-menu.completion": "bg:default",
                    "completion-menu.completion.current": "reverse bold",
                }),
            )
        except Exception:
            session = None

    while True:
        cwd = Path.cwd().resolve()
        proj = cwd.name if cwd != Path.home().resolve() else "~"
        ct = store.get_chat_title(cwd, chat_id)
        suffix = f"/{ct[:18]}" if ct and ct not in ("default", "new chat") else ""
        active_lbl = pinned_agent or "auto"

        try:
            if session is not None:
                from prompt_toolkit.formatted_text import ANSI

                raw = session.prompt(
                    ANSI(f"\n\033[36m{active_lbl}\033[0m \033[2m{proj}{suffix} ▸\033[0m "),
                    bottom_toolbar=lambda: ANSI(_format_toolbar(engine, pinned_agent, chat_id)),
                )
            else:
                raw = input(f"\n{active_lbl} {proj}{suffix} ▸ ")
        except (EOFError, KeyboardInterrupt):
            print()
            return 0

        line = raw.strip()
        if not line:
            continue

        if line in ("/q", "/quit", "/exit", "exit", "quit"):
            return 0
        if line in ("/clear", "/cls", "clear", "cls"):
            print("\033[2J\033[H", end="", flush=True)
            _print_header(engine, chat_id, pinned_agent)
            continue

        if line == "__PICK_PROJECT__" or line in ("/p", "/project"):
            projects = store.discover_projects(state)
            if not projects:
                print("\033[2m  no projects saved yet (use `/p add` in a folder or `/p add <path>`)\033[0m")
                continue
            items = [(str(p), ("▸ " if p == cwd else "  ") + p.name) for p in projects]
            picked, _ = _fzf_pick("project", items)
            if picked and Path(picked).is_dir():
                os.chdir(picked)
                store.record_project_visit(Path(picked), state)
                chat_id = store.get_active_chat(Path(picked), state)
                _print_header(engine, chat_id, pinned_agent)
            continue

        if line.startswith("/p ") or line.startswith("/project "):
            arg = line.split(maxsplit=1)[1].strip()
            if arg == "add" or arg.startswith("add "):
                raw_p = arg[3:].strip()
                target_p = Path(raw_p).expanduser() if raw_p else cwd
                try:
                    added = store.add_project(target_p, state)
                    os.chdir(added)
                    chat_id = store.get_active_chat(added, state)
                    print(f"\033[36m  + added project ▸ {added.name} ({_short_cwd()})\033[0m")
                    _print_header(engine, chat_id, pinned_agent)
                except FileNotFoundError as exc:
                    print(f"\033[31m  {exc}\033[0m")
                continue
            if arg.startswith("rm ") or arg.startswith("remove "):
                q = arg.split(maxsplit=1)[1].strip()
                removed = store.remove_project(q, state)
                if removed:
                    print(f"\033[33m  - removed project ▸ {removed.name}\033[0m")
                else:
                    print("\033[31m  project not found in list\033[0m")
                continue
            target = store.resolve_project(arg, state)
            if target:
                os.chdir(target)
                store.record_project_visit(target, state)
                chat_id = store.get_active_chat(target, state)
                _print_header(engine, chat_id, pinned_agent)
            else:
                print("\033[31m  project not found (use `/p add <path>` to add one)\033[0m")
            continue

        if line == "__PICK_CHAT__" or line in ("/c", "/chats"):
            chats = store.list_chats(cwd)
            items = [("__NEW__", "+ New Chat")]
            for c in chats:
                mark = "● " if c.chat_id == chat_id else "· "
                items.append((c.chat_id, f"{mark}{c.title} ({c.turns}t)"))
            picked, pressed = _fzf_pick(f"chats ({cwd.name}) [Enter open · ^X archive]", items, expect_keys=("ctrl-x",))
            if pressed == "ctrl-x" and picked and picked != "__NEW__":
                old_t = store.get_chat_title(cwd, picked)
                chat_id = store.archive_chat(cwd, picked, state)
                print(f"\033[33m  archived ▸ {old_t}  (/unarchive to restore)\033[0m")
                _print_header(engine, chat_id, pinned_agent)
            elif picked == "__NEW__":
                chat_id = store.create_chat(cwd, state)
                _print_header(engine, chat_id, pinned_agent)
            elif picked:
                chat_id = picked
                store.set_active_chat(cwd, picked, state)
                _print_header(engine, chat_id, pinned_agent)
            continue

        if line == "/archive":
            old_t = store.get_chat_title(cwd, chat_id)
            chat_id = store.archive_chat(cwd, chat_id, state)
            print(f"\033[33m  archived ▸ {old_t}  (/unarchive to restore)\033[0m")
            _print_header(engine, chat_id, pinned_agent)
            continue

        if line == "/unarchive":
            restored = store.unarchive_last_chat(cwd, state)
            if restored:
                chat_id = restored
                print(f"\033[36m  restored ▸ {store.get_chat_title(cwd, chat_id)}\033[0m")
                _print_header(engine, chat_id, pinned_agent)
            else:
                print("\033[2m  no archived chats in this project\033[0m")
            continue

        if line == "__CYCLE_AGENT__":
            idx = CYCLE_AGENTS.index(pinned_agent) if pinned_agent in CYCLE_AGENTS else 0
            pinned_agent = CYCLE_AGENTS[(idx + 1) % len(CYCLE_AGENTS)]
            state.pinned_agent = pinned_agent
            store.save_state(state)
            print(f"\033[36m  route ▸ {pinned_agent or 'auto (triage: on)'}\033[0m")
            continue

        if line in ("/new", "/reset") or line.startswith("/new "):
            title = line[4:].strip() or None if line.startswith("/new ") else None
            chat_id = store.create_chat(cwd, state, title=title)
            _print_header(engine, chat_id, pinned_agent)
            continue

        if line in ("/handoff", "/compact"):
            if not store.load_turns(cwd, chat_id=chat_id):
                print("\033[2m  nothing to handoff yet\033[0m")
                continue
            with _LiveSpinner("ollama-handoff"):
                pkt = engine.run_handoff(cwd, chat_id, state, use_ollama=True)
            chat_id = pkt.new_chat_id
            src = "local Ollama (0 quota)" if pkt.used_ollama else "deterministic"
            print(f"\033[32m  ✓ Clean handoff via {src}: ~{pkt.tokens_before // 1000}k -> ~{pkt.tokens_after} tok\033[0m")
            console.print(Markdown(pkt.summary))
            continue

        if line.startswith("/rename "):
            new_t = line[8:].strip()
            if new_t:
                store.rename_chat(cwd, chat_id, new_t)
                print(f"\033[36m  renamed ▸ {new_t}\033[0m")
            continue

        if line == "/diff":
            turns = store.load_turns(cwd, chat_id=chat_id, limit=1)
            print(turns[-1].diff if (turns and turns[-1].diff.strip()) else "\033[2m  no diff in last turn\033[0m")
            continue

        if line in ("/h", "/history"):
            for e in read_entries(engine.cfg.runlog_file)[-10:]:
                ic = "\033[32m✓\033[0m" if e.verdict == "verified" else ("\033[33m◐\033[0m" if e.verdict == "low" else "\033[31m✕\033[0m")
                print(f"  {ic} {e.task_id:<24} {e.agent:<11} {e.seconds:>5.1f}s  \033[2m{e.timestamp}\033[0m")
            continue

        if line.startswith("/quota "):
            parts = line.split()
            if len(parts) >= 3 and parts[1] in ("agy-claude", "agy-gemini"):
                try:
                    d7 = int(parts[2].rstrip("%"))
                    h5 = int(parts[3].rstrip("%")) if len(parts) >= 4 else None
                    store.write_agy_limit(parts[1], d7, h5)
                    print(f"\033[36m  saved {parts[1]}: 7d {d7}%" + (f" · 5h {h5}%" if h5 is not None else "") + "\033[0m")
                except ValueError:
                    print("\033[31m  invalid percentage\033[0m")
            else:
                print("\033[33m  usage: /quota <agy-claude|agy-gemini> <7d%> [5h%]\033[0m")
            continue

        if line.startswith("/agent") or line.startswith("/a "):
            parts = line.split(maxsplit=1)
            if len(parts) < 2:
                print(f"\033[2m  active: {active_lbl} (Ctrl+A to cycle)\033[0m")
                continue
            choice = parts[1].strip().lower()
            if choice == "auto":
                pinned_agent = None
            else:
                try:
                    pinned_agent = engine.choose_agent(preferred=choice).agent
                except Exception as exc:
                    print(f"\033[31m  {exc}\033[0m")
                    continue
            state.pinned_agent = pinned_agent
            store.save_state(state)
            print(f"\033[36m  route ▸ {pinned_agent or 'auto (triage: on)'}\033[0m")
            continue

        if line in ("/help", "/?"):
            print("\033[2m  Ctrl+P / /p [name]      switch git project (fzf)\033[0m")
            print("\033[2m  Ctrl+O / /c             switch or archive chat in project (Enter open · ^X archive)\033[0m")
            print("\033[2m  Ctrl+N / /new [title]   start fresh chat\033[0m")
            print("\033[2m  /archive · /unarchive   archive active chat or restore last archived\033[0m")
            print("\033[2m  /handoff                distill clean state via local Ollama (0 quota) -> new chat\033[0m")
            print("\033[2m  @file or drag path      attach file contents (bounded to 24 KB/file)\033[0m")
            print("\033[2m  Ctrl+A / /agent <id>    auto-triage or pin (agy-claude|agy-gemini|claude|ollama)\033[0m")
            print("\033[2m  Ctrl+C (while running)  cancel current turn without exiting wakeup\033[0m")
            print("\033[2m  /rename · /quota · /diff · /history · clear · /quit\033[0m")
            continue

        # Execute turn via WakeupEngine (live streaming + @file attachment + Ctrl+C cancel)
        try:
            expanded_prompt, attached = expand_file_attachments(line, cwd)
            for fp, n_lines, trunc in attached:
                rel = str(fp.relative_to(cwd)) if fp.is_relative_to(cwd) else fp.name
                t_note = " (truncated)" if trunc else ""
                print(f"  \033[2m+ attached {rel} ({n_lines} lines{t_note})\033[0m")

            dec = engine.choose_agent(prompt=expanded_prompt, preferred=pinned_agent)
            streamed = False
            spinner = _LiveSpinner(f"{dec.agent} (^C cancel)")

            def _on_delta(chunk: str) -> None:
                nonlocal streamed
                if not streamed:
                    spinner.stop()
                    streamed = True
                sys.stdout.write(chunk)
                sys.stdout.flush()

            with spinner:
                out = engine.execute_chat_turn(
                    expanded_prompt,
                    cwd,
                    chat_id,
                    state,
                    pinned_agent=pinned_agent,
                    on_delta=_on_delta if sys.stdout.isatty() else None,
                )

            if streamed:
                print()
            ic = "\033[32m✓\033[0m" if out.verdict.status == "verified" else ("\033[33m◐\033[0m" if out.verdict.status == "low" else "\033[31m✕\033[0m")
            tag = " \033[32m(auto-triage · 0 quota)\033[0m" if out.triaged_local else (f" · {out.result.tokens // 1000}k tok" if out.result.tokens else "")
            print(f"  {ic} \033[2mWorked for {out.result.wall_seconds:.1f}s · {out.result.agent_name}{tag}\033[0m")
            for u in out.verdict.unsupported_claims:
                print(f"  \033[33m! unverified: {u}\033[0m")
            if not streamed:
                if out.response_text:
                    console.print(Markdown(out.response_text))
                elif out.result.stderr.strip():
                    print(f"\033[31m{out.result.stderr.strip()}\033[0m")
            elif out.result.exit_code != 0 and out.result.stderr.strip():
                print(f"\033[31m{out.result.stderr.strip()}\033[0m")
            if out.result.diff.strip():
                nf, ins, dels = diff_stats(out.result.diff)
                print(f"  \033[2m{nf} files changed\033[0m \033[32m+{ins}\033[0m \033[31m-{dels}\033[0m  \033[2m(/diff to review)\033[0m")
        except KeyboardInterrupt:
            print("\n\033[33m  ✕ cancelled current turn\033[0m")
        except Exception as exc:
            print(f"\033[31m  error: {exc}\033[0m")
