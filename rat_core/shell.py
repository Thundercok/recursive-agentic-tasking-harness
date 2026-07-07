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
from rich.live import Live
from rich.markdown import Markdown

from rat_core.engine import WakeupEngine, diff_stats, expand_file_attachments, format_age, smooth_bar
from rat_core.ledger import StateEvent, extract_diff_events
from rat_core.runlog import read_entries
from rat_core.store import WakeupState
from rat_core.worktree import undo_patch

SPINNER_FRAMES = ("⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏")
CYCLE_AGENTS: list[str | None] = [None, "agy-cheap", "agy-claude", "agy-gemini", "claude", "codex", "ollama"]
EFFORT_LEVELS: tuple[str, ...] = ("low", "medium", "high", "xhigh", "max")
AGENT_MODES: tuple[tuple[str, str], ...] = (
    ("build", "full read/write & shell execution (default)"),
    ("plan", "read-only analysis & step-by-step plan"),
    ("ask", "read-only Q&A, no file edits"),
    ("architect", "system design & trade-offs before edits"),
)
RUNTIME_MODELS: dict[str, list[str]] = {
    "agy-claude": ["default", "claude-sonnet-5-5-medium", "claude-sonnet-5-5-low"],
    "agy-gemini": ["default", "gemini-4-carbon-medium", "gemini-4-hydrogen-low"],
    "agy-cheap": ["default", "gemini-4-hydrogen-low", "claude-sonnet-5-5-low"],
    "claude": ["default", "sonnet", "opus", "haiku"],
    "codex": ["default"],
    "ollama": ["default", "qwen3:4b-instruct", "gemma4:e4b", "qwen3:4b", "qwen2.5:1.5b"],
}


def _list_ollama_models() -> list[str]:
    """Return installed Ollama model names, or empty list on failure."""
    if not shutil.which("ollama"):
        return []
    try:
        out = subprocess.check_output(["ollama", "list"], text=True, timeout=2.0)
        models: list[str] = []
        for line in out.splitlines()[1:]:
            parts = line.split()
            if parts and not parts[0].startswith("embedding"):
                models.append(parts[0])
        return models
    except Exception:
        return []


def _remember_model(state: WakeupState, agent: str | None, model: str | None) -> None:
    if not agent or not model or model == "default":
        return
    rm = state.recent_models if isinstance(state.recent_models, dict) else {}
    cur = [m for m in rm.get(agent, []) if m != model]
    cur.insert(0, model)
    rm[agent] = cur[:10]
    state.recent_models = rm


def _list_models_for_agent(agent: str, state: WakeupState) -> list[str]:
    seen: set[str] = {"default"}
    out = ["default"]
    dynamic = _list_ollama_models() if agent == "ollama" else []
    recent = (state.recent_models or {}).get(agent, [])
    for m in [*dynamic, *recent, *RUNTIME_MODELS.get(agent, [])]:
        if m and m not in seen:
            seen.add(m)
            out.append(m)
    return out


def _pick_agent_config(engine: WakeupEngine, state: WakeupState) -> tuple[str | None, str | None, str, str] | None:
    """Interactive 3-axis selector: Runtime/Agent -> Model -> Mode -> Effort."""
    probed = engine.probe_runtimes()
    cur_agent = state.pinned_agent
    items: list[tuple[str, str]] = [
        (
            "auto",
            f"{'▸ ' if cur_agent is None else '  '}auto        smart triage (local + cloud)",
        )
    ]
    for r in probed:
        if r.name == "gemini":
            continue
        mark = "▸ " if cur_agent == r.name else "  "
        st = "ready" if r.available else "down "
        q = f" · {r.d7_rem:.0f}% 7d" if r.d7_rem is not None else ""
        items.append((r.name, f"{mark}{r.name:<11} [{st}]{q}"))

    picked_agent, _ = _fzf_pick("1/4 · runtime / agent", items)
    if not picked_agent:
        return None
    new_agent = None if picked_agent == "auto" else picked_agent

    # 2. Model
    new_model = state.pinned_model
    if new_agent is not None:
        m_list = _list_models_for_agent(new_agent, state)
        m_items = [
            (m, f"{'▸ ' if (new_model or 'default') == m else '  '}{m}")
            for m in m_list
        ]
        m_items.append(("__CUSTOM__", "  custom... (type model id)"))
        picked_model, _ = _fzf_pick(f"2/4 · model ({new_agent})", m_items)
        if picked_model == "__CUSTOM__":
            custom = input("  model id: ").strip()
            new_model = custom or None
            _remember_model(state, new_agent, new_model)
        elif picked_model:
            new_model = None if picked_model == "default" else picked_model
    else:
        new_model = None

    # 3. Mode
    mode_items = [
        (m, f"{'▸ ' if state.mode == m else '  '}{m:<10} {desc}")
        for m, desc in AGENT_MODES
    ]
    picked_mode, _ = _fzf_pick("3/4 · mode", mode_items)
    new_mode = picked_mode or state.mode

    # 4. Effort
    eff_items = [
        (e, f"{'▸ ' if state.effort == e else '  '}{e}")
        for e in EFFORT_LEVELS
    ]
    picked_eff, _ = _fzf_pick("4/4 · reasoning effort", eff_items)
    new_eff = picked_eff or state.effort

    return new_agent, new_model, new_mode, new_eff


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
    preview_cmd: str | None = None,
) -> tuple[str | None, str]:
    """Use native `fzf --height 40% --reverse`; returns (selected_key, pressed_key)."""
    if not items:
        return None, ""
    if shutil.which("fzf"):
        lines = [f"{k}\t{lbl}" for k, lbl in items]
        cmd = [
            "fzf",
            "--height=45%",
            "--reverse",
            "--border=rounded",
            "--with-nth=2..",
            "--delimiter=\t",
            f"--prompt={prompt_label} ▸ ",
        ]
        if preview_cmd:
            cmd.extend(["--preview", preview_cmd, "--preview-window=right:50%:wrap"])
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

    def set_label(self, label: str) -> None:
        self._label = label

    def stop(self) -> None:
        if not self._stop.is_set():
            self._stop.set()
            if self._thread is not None:
                self._thread.join(timeout=0.5)
                sys.stdout.write("\r\033[2K")
                sys.stdout.flush()

    def __exit__(self, *_) -> None:
        self.stop()


_TOOLBAR_CACHE: dict[str, object] = {"key": None, "ts": 0.0, "text": ""}
_TOOLBAR_TTL_SECONDS = 5.0


def _invalidate_toolbar_cache() -> None:
    _TOOLBAR_CACHE["key"] = None


def _format_toolbar(engine: WakeupEngine, pinned_agent: str | None, chat_id: str) -> str:
    cwd = Path.cwd().resolve()
    now = time.monotonic()
    cache_key = (id(engine), str(cwd), pinned_agent, chat_id)
    if _TOOLBAR_CACHE["key"] == cache_key and (now - float(_TOOLBAR_CACHE["ts"])) < _TOOLBAR_TTL_SECONDS:
        return str(_TOOLBAR_CACHE["text"])
    turns = engine.store.load_turns(cwd, chat_id=chat_id)
    health = engine.assess_chat_health(turns, lane=pinned_agent)
    h_code = {"ok": "32", "drifting": "33", "rot": "31"}[health.level]
    active_lbl = pinned_agent or "auto"

    runtimes = {r.name: r for r in engine.probe_runtimes()}
    ac = runtimes.get("agy-claude")
    ag = runtimes.get("agy-gemini")
    cl = runtimes.get("claude")

    # Honest bar matching the active lane:
    # - ollama -> ∞ local + 32k chat health bar
    # - cloud/auto -> weekly credits (7d) bar with `~` for estimated vs exact
    if pinned_agent == "ollama":
        bar_str = f"\033[32m∞ local\033[0m  chat {health.remaining_pct:.0f}% \033[{h_code}m{smooth_bar(health.remaining_pct, 10)}\033[0m \033[2m({health.token_cap // 1000}k)\033[0m"
        chat_part = " \033[31m/handoff\033[0m" if health.level == "rot" else ""
        bar_lane = "ollama"
    else:
        bar_lane = pinned_agent if pinned_agent in ("agy-claude", "agy-gemini", "claude") else "agy-claude"
        rt = runtimes.get(bar_lane)
        if rt and rt.d7_rem is not None:
            if rt.d7_rem <= 0.0:
                cred = engine.store.read_credits()
                c_tag = f"~{cred} cr" if cred is not None else "credits"
                bar_str = f"\033[31m0% · {c_tag}\033[0m"
            else:
                q_col = "31" if rt.d7_rem < 15 else ("33" if rt.d7_rem < 40 else "32")
                t = "~" if rt.quota_source == "estimated" else ""
                bar_str = f"7d {t}{rt.d7_rem:.0f}% \033[{q_col}m{smooth_bar(rt.d7_rem, 10)}\033[0m"
                if rt.h5_rem is not None:
                    bar_str += f" \033[2m5h {t}{rt.h5_rem:.0f}%\033[0m"
        else:
            bar_str = "\033[2m7d n/a\033[0m"
        ct = "" if health.tokens_exact else "~"
        rem_k = f"{ct}{health.remaining_tokens // 1000}k/{health.token_cap // 1000}k"
        chat_part = f"  \033[2m│\033[0m  \033[{h_code}mchat {rem_k}\033[0m" + (" \033[31m/handoff\033[0m" if health.level == "rot" else "")

    others: list[str] = []
    if bar_lane != "agy-claude" and ac and ac.d7_rem is not None:
        others.append(f"agy-c ~{ac.d7_rem:.0f}%")
    if bar_lane != "agy-gemini" and ag and ag.d7_rem is not None:
        others.append(f"agy-g ~{ag.d7_rem:.0f}%")
    if bar_lane != "claude" and cl and cl.d7_rem is not None:
        others.append(f"cl {cl.d7_rem:.0f}%")
    o_str = (" · " + " · ".join(others)) if others else ""
    st_badge = engine.store.get_session_state(cwd, chat_id=chat_id).badge()
    st_part = f"  \033[2m│  state {st_badge}\033[0m" if st_badge else ""

    rendered = (
        f"\033[36m● {active_lbl}\033[0m  {bar_str}\033[2m{o_str}\033[0m{chat_part}{st_part}"
        f"  \033[2m│  ^P proj  ^O chats  ^A agent  ^X arch\033[0m"
    )
    _TOOLBAR_CACHE["key"] = cache_key
    _TOOLBAR_CACHE["ts"] = now
    _TOOLBAR_CACHE["text"] = rendered
    return rendered


SLASH_COMMANDS: tuple[tuple[str, str], ...] = (
    ("/state", "view/edit SLSC session ledger (+rule, +dec, +task, done)"),
    ("/verify", "SLSC k=3 local self-consistency check (0 cloud quota)"),
    ("/handoff", "replay ledger + distill state via local Ollama -> new chat"),
    ("/diff", "colorized git diff from last turn (or working tree)"),
    ("/review", "review current git diff for bugs and edge cases"),
    ("/commit", "draft commit message from staged diff via local Ollama (0 quota)"),
    ("/undo", "revert files modified in the last turn"),
    ("/new", "start a fresh chat in current project"),
    ("/p", "switch project or browse folders (fzf)"),
    ("/p add", "add current folder (or given path) to project list"),
    ("/p rm", "remove a project from list"),
    ("/sh", "drop into your $SHELL here; `exit` returns (also bare `!`)"),
    ("/cd", "change directory and remember project"),
    ("/c", "switch or archive chats in project (fzf)"),
    ("/archive", "archive current chat (non-destructive)"),
    ("/unarchive", "restore last archived chat"),
    ("/rename", "rename current chat"),
    ("/agent", "pin runtime or return to auto-triage"),
    ("/quota", "calibrate Antigravity 7d/5h % or AI credits"),
    ("/log", "read earlier turns of this chat in full (/log N, default 10; q to quit)"),
    ("/history", "show recent verified runs"),
    ("/clear", "clear screen"),
    ("/help", "show shortcuts, detailed quotas, and commands"),
    ("/quit", "exit wakeup"),
)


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


def _list_repo_files(cwd: Path, limit: int = 200) -> list[str]:
    """Fast list of relative file paths in cwd for `@file` completion."""
    if (cwd / ".git").exists():
        proc = subprocess.run(
            ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
            cwd=str(cwd),
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()][:limit]
    files: list[str] = []
    skip = {".git", ".venv", "node_modules", "__pycache__", ".build"}
    for root, dirs, fnames in os.walk(cwd):
        dirs[:] = [d for d in dirs if d not in skip]
        for fn in fnames:
            rel = os.path.relpath(os.path.join(root, fn), cwd)
            files.append(rel)
            if len(files) >= limit:
                return files
    return files


def _build_completer():
    from prompt_toolkit.completion import Completer, Completion

    class _WakeupCompleter(Completer):
        def get_completions(self, document, complete_event):
            text = document.text_before_cursor
            if text.startswith("/"):
                low = text.lower()
                for cmd, desc in SLASH_COMMANDS:
                    if cmd.startswith(low):
                        yield Completion(cmd, start_position=-len(text), display_meta=desc)
                return

            # `@path` completion anywhere in the line
            word = document.get_word_before_cursor(WORD=True)
            if word.startswith("@"):
                query = word[1:].lower()
                cwd = Path.cwd().resolve()
                for rel in _list_repo_files(cwd):
                    if not query or query in rel.lower():
                        yield Completion(f"@{rel}", start_position=-len(word), display_meta="file")

    return _WakeupCompleter()


def _run_inline_shell(cmd_str: str, cwd: Path) -> None:
    """Run `!command` directly inside wakeup without spending any tokens."""
    if not cmd_str:
        return
    try:
        proc = subprocess.run(cmd_str, cwd=str(cwd), shell=True)
        if proc.returncode != 0:
            print(f"\033[33m  exit={proc.returncode}\033[0m")
    except KeyboardInterrupt:
        print("\n\033[33m  ✕ cancelled shell command\033[0m")


def _run_subshell(cwd: Path) -> None:
    """Drop into an interactive $SHELL in `cwd`; `exit` / Ctrl+D returns to wakeup.

    Standard Unix pattern (same as vim's `:sh` or `git rebase -x`): spawn the user's login
    shell as a child process, wait for it, then resume. Chat state is untouched because
    this process is just blocked in wait() the whole time.
    """
    shell = os.environ.get("SHELL") or "/bin/zsh"
    env = dict(os.environ, WAKEUP_SUBSHELL="1")  # lets your prompt show you're nested
    print(f"\033[2m  subshell: {shell} in {cwd}  (type `exit` or press Ctrl+D to return)\033[0m")
    try:
        subprocess.run([shell, "-i"], cwd=str(cwd), env=env)
    except KeyboardInterrupt:
        pass
    print("\033[2m  back in wakeup\033[0m")


def _browse_folders(start_dir: Path) -> Path | None:
    """Interactive fzf folder navigator (up/down/select current folder)."""
    cur = start_dir.expanduser().resolve()
    while True:
        items: list[tuple[str, str]] = [("__SELECT__", f"✓ Open here: {cur.name} ({_short_cwd_for(cur)})")]
        if cur.parent != cur:
            items.append(("__UP__", "  .. (parent folder)"))
        try:
            subdirs = sorted(
                (p for p in cur.iterdir() if p.is_dir() and not p.name.startswith(".")),
                key=lambda p: (0 if (p / ".git").exists() else 1, p.name.lower()),
            )
        except PermissionError:
            subdirs = []
        for d in subdirs:
            tag = "● " if (d / ".git").exists() else "  "
            items.append((str(d), f"{tag}{d.name}/"))

        picked, _ = _fzf_pick(f"browse · {_short_cwd_for(cur)}", items)
        if picked is None:
            return None
        if picked == "__SELECT__":
            return cur
        if picked == "__UP__":
            cur = cur.parent
            continue
        nxt = Path(picked)
        if nxt.is_dir():
            cur = nxt


def _short_cwd_for(p: Path) -> str:
    home = Path.home().resolve()
    if p == home:
        return "~"
    try:
        return "~/" + str(p.relative_to(home))
    except ValueError:
        return str(p)


def _print_header(engine: WakeupEngine, chat_id: str, pinned_agent: str | None) -> None:
    cwd = Path.cwd().resolve()
    ctitle = engine.store.get_chat_title(cwd, chat_id)
    turns = engine.store.load_turns(cwd, chat_id=chat_id)
    health = engine.assess_chat_health(turns, lane=pinned_agent)
    h_code = {"ok": "32", "drifting": "33", "rot": "31"}[health.level]
    mode = pinned_agent or "auto (triage: on)"
    print(f"\033[1;97m{cwd.name}\033[0m \033[37m/ {ctitle}\033[0m   \033[{h_code}m{health.short_badge()}\033[0m   \033[36m▸ {mode}\033[0m")
    print("\033[90m" + ("─" * 78) + "\033[0m")
    if turns:
        last_p = turns[-1].prompt.strip().splitlines()[0][:64]
        print(f'  \033[37mLast: "{last_p}" ({len(turns)} turns · /log to read)\033[0m')


def run_shell(engine: WakeupEngine, initial_project: Path | None = None) -> int:
    """Run native macOS Terminal interactive session over `WakeupEngine`."""
    console = Console()
    store = engine.store
    state: WakeupState = store.load_state()

    if initial_project is not None and initial_project.is_dir():
        os.chdir(initial_project)
        store.record_project_visit(initial_project, state)
    elif sys.stdin.isatty() and sys.stdout.isatty():
        # Clean startup chooser screen before entering the prompt
        cur = Path.cwd().resolve()
        saved = store.discover_projects(state)
        items: list[tuple[str, str]] = [
            (str(cur), f"▸ Current folder: {cur.name}"),
            ("__BROWSE__", "+ Browse folders..."),
        ]
        for p in saved:
            if p != cur:
                n_chats = len(store.list_chats(p))
                c_tag = f" ({n_chats} chats)" if n_chats else ""
                items.append((str(p), f"  {p.name}{c_tag}"))
        preview = (
            'p={1}; '
            'if [ "$p" = "__BROWSE__" ]; then echo "Browse filesystem folders..."; '
            'elif [ -d "$p" ]; then '
            '  echo "$(basename "$p")"; echo "────────────────────────"; '
            '  if [ -d "$p/.git" ]; then '
            '    br=$(git -C "$p" branch --show-current 2>/dev/null); '
            '    mod=$(git -C "$p" status --porcelain 2>/dev/null | grep -c "^ M\\|^M" || true); '
            '    echo "branch: ${br:-detached} (${mod} modified)"; echo ""; '
            '    git -C "$p" log -3 --format="%h %s" 2>/dev/null; '
            '  else '
            '    ls -1 "$p" 2>/dev/null | head -n 8; '
            '  fi; '
            'fi'
        )
        picked, _ = _fzf_pick("wakeup · choose workspace", items, preview_cmd=preview)
        if picked is None:
            return 0
        if picked == "__BROWSE__":
            chosen = _browse_folders(cur)
            if chosen is None:
                return 0
            picked = str(chosen)
        if Path(picked).is_dir():
            os.chdir(picked)
            store.record_project_visit(Path(picked), state)
    elif (Path.cwd() / ".git").exists():
        store.record_project_visit(Path.cwd(), state)

    pinned_agent: str | None = state.pinned_agent
    chat_id = store.get_active_chat(Path.cwd().resolve(), state)

    _print_header(engine, chat_id, pinned_agent)

    session = None
    if sys.stdin.isatty() and sys.stdout.isatty():
        try:
            from prompt_toolkit import PromptSession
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
            # Enter submits; Alt+Enter (Esc then Enter) or Ctrl+J inserts a newline for multiline code/prompts
            kb.add("escape", "enter")(lambda ev: ev.current_buffer.insert_text("\n"))
            kb.add("c-j")(lambda ev: ev.current_buffer.insert_text("\n"))

            engine.cfg.state_dir.mkdir(parents=True, exist_ok=True)
            session = PromptSession(
                history=FileHistory(str(engine.cfg.state_dir / "wakeup_input_history")),
                completer=_build_completer(),
                complete_while_typing=True,
                key_bindings=kb,
                enable_suspend=True,  # Ctrl+Z backgrounds wakeup; `fg` in your terminal resumes it
                style=Style.from_dict({
                    "": "ansibrightcyan",
                    "bottom-toolbar": "bg:default noreverse",
                    "completion-menu.completion": "bg:default",
                    "completion-menu.completion.current": "reverse bold",
                    "completion-menu.meta.completion": "bg:default #888888",
                    "completion-menu.meta.completion.current": "reverse",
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
                    ANSI(f"\n\033[1;36m{active_lbl}\033[0m \033[37m{proj}{suffix}\033[0m \033[36m▸\033[0m "),
                    bottom_toolbar=lambda: ANSI(_format_toolbar(engine, pinned_agent, chat_id)),
                )
            else:
                raw = input(f"\n{active_lbl} {proj}{suffix} ▸ ")
        except EOFError:
            print()
            return 0
        except KeyboardInterrupt:
            print("^C")
            continue

        line = raw.strip()
        if not line:
            continue

        if line in ("!", "/sh", "/shell"):
            _run_subshell(cwd)
            continue

        if line.startswith("!"):
            bang = line[1:].strip()
            if bang == "cd" or bang.startswith("cd "):
                # a child process can't change our cwd, so handle `cd` in-process
                target = Path(bang[2:].strip() or "~").expanduser()
                target = target if target.is_absolute() else cwd / target
                if target.is_dir():
                    os.chdir(target.resolve())
                    print(f"\033[2m  cwd: {Path.cwd()}\033[0m")
                else:
                    print(f"\033[31m  not a directory: {target}\033[0m")
                continue
            _run_inline_shell(bang, cwd)
            continue

        if line in ("/q", "/quit", "/exit", "exit", "quit"):
            return 0
        if line in ("/clear", "/cls", "clear", "cls"):
            print("\033[2J\033[H", end="", flush=True)
            _print_header(engine, chat_id, pinned_agent)
            continue

        if line.startswith("/cd "):
            target = Path(line[4:].strip()).expanduser()
            if target.is_dir():
                resolved = store.add_project(target, state)
                os.chdir(resolved)
                chat_id = store.get_active_chat(resolved, state)
                _print_header(engine, chat_id, pinned_agent)
            else:
                print(f"\033[31m  not a directory: {target}\033[0m")
            continue

        if line == "__PICK_PROJECT__" or line in ("/p", "/project"):
            projects = store.discover_projects(state)
            items = [("__BROWSE__", "+ Browse folders...")]
            items.extend((str(p), ("▸ " if p == cwd else "  ") + p.name) for p in projects)
            picked, _ = _fzf_pick("project", items)
            if picked == "__BROWSE__":
                chosen = _browse_folders(cwd)
                picked = str(chosen) if chosen is not None else None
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
            sel = _pick_agent_config(engine, state)
            if sel is not None:
                pinned_agent, state.pinned_model, state.mode, state.effort = sel
                state.pinned_agent = pinned_agent
                store.save_state(state)
                m_lbl = f" · {state.pinned_model}" if state.pinned_model else ""
                print(
                    f"\033[36m  route ▸ {pinned_agent or 'auto'}{m_lbl} "
                    f"[{state.mode} · {state.effort}]\033[0m"
                )
            continue

        if line in ("/reload", "/restart"):
            print("\033[36m  reloading wakeup...\033[0m")
            os.execv(sys.executable, [sys.executable, *sys.argv])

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

        if line == "/state" or line.startswith("/state "):
            rest = line[6:].strip()
            turn_n = len(store.load_turns(cwd, chat_id=chat_id))
            if rest.startswith("+rule ") or rest.startswith("+constraint "):
                val = rest.split(maxsplit=1)[1].strip()
                if val:
                    store.append_ledger_events(cwd, [StateEvent(turn_n, "constraint", val[:32], val, "user")], chat_id=chat_id)
                    print(f"\033[32m  + constraint saved:\033[0m {val}")
            elif rest.startswith("+dec ") or rest.startswith("+decision "):
                val = rest.split(maxsplit=1)[1].strip()
                if val:
                    store.append_ledger_events(cwd, [StateEvent(turn_n, "decision", val[:32], val, "user")], chat_id=chat_id)
                    print(f"\033[32m  + decision saved:\033[0m {val}")
            elif rest.startswith("+task "):
                val = rest[6:].strip()
                if val:
                    key = f"t{len(store.get_session_state(cwd, chat_id=chat_id).open_tasks) + 1}"
                    store.append_ledger_events(cwd, [StateEvent(turn_n, "task_open", key, val, "user")], chat_id=chat_id)
                    print(f"\033[32m  + open task [{key}]:\033[0m {val}")
            elif rest.startswith("done "):
                key = rest[5:].strip()
                if key:
                    store.append_ledger_events(cwd, [StateEvent(turn_n, "task_done", key, "", "user")], chat_id=chat_id)
                    print(f"\033[32m  ✓ marked done:\033[0m {key}")
            else:
                st = store.get_session_state(cwd, chat_id=chat_id)
                if st.is_empty():
                    print("\033[2m  session state ledger is empty  (use `/state +rule ...`, `+dec ...`, `+task ...`)\033[0m")
                else:
                    print(f"\033[1mSLSC Session State Ledger\033[0m  \033[2m({st.event_count} events replayed)\033[0m")
                    print("\033[2m" + ("─" * 74) + "\033[0m")
                    if st.constraints:
                        print("  \033[33mConstraints:\033[0m")
                        for _, v in st.constraints.items():
                            print(f"    • {v}")
                    if st.decisions:
                        print("  \033[36mDecisions:\033[0m")
                        for _, v in st.decisions.items():
                            print(f"    • {v}")
                    if st.open_tasks:
                        print("  \033[35mOpen Tasks:\033[0m")
                        for k, v in st.open_tasks.items():
                            print(f"    [ ] \033[1m{k}\033[0m  {v}")
                    if st.completed_tasks:
                        print("  \033[32mCompleted:\033[0m")
                        for k, v in list(st.completed_tasks.items())[-5:]:
                            print(f"    [x] \033[2m{k}  {v}\033[0m")
                    if st.files:
                        print(f"  \033[2mFiles ({len(st.files)}): {', '.join(st.files[-10:])}\033[0m")
            continue

        if line.startswith("/verify "):
            q = line[8:].strip()
            if not q:
                print("\033[33m  usage: /verify <question>\033[0m")
                continue
            try:
                with _LiveSpinner("ollama SLSC k=3 verify"):
                    best, ep_lbl, ep_note, _ = engine.execute_slsc_verify(q, cwd, k=3)
                if ep_lbl == "verified":
                    print(f"  \033[32m✓ SLSC verified\033[0m \033[2m({ep_note} · 0 cloud quota)\033[0m")
                else:
                    print(f"  \033[33m⚠ SLSC low confidence\033[0m \033[2m({ep_note} · recommend cloud agent)\033[0m")
                console.print(Markdown(best))
            except Exception as exc:
                print(f"\033[31m  verify failed: {exc}\033[0m")
            continue

        if line == "/diff":
            turns = store.load_turns(cwd, chat_id=chat_id, limit=1)
            diff_txt = turns[-1].diff if (turns and turns[-1].diff.strip()) else ""
            if not diff_txt and (cwd / ".git").exists():
                proc = subprocess.run(["git", "diff"], cwd=str(cwd), capture_output=True, text=True, check=False)
                diff_txt = proc.stdout.strip()
            if diff_txt:
                _print_color_diff(diff_txt)
            else:
                print("\033[2m  no diff in last turn or working tree\033[0m")
            continue

        if line == "/review":
            if not (cwd / ".git").exists():
                print("\033[33m  /review requires a git repository\033[0m")
                continue
            proc = subprocess.run(["git", "diff", "HEAD"], cwd=str(cwd), capture_output=True, text=True, check=False)
            diff_txt = proc.stdout.strip()
            if not diff_txt:
                print("\033[2m  no changes to review\033[0m")
                continue
            review_prompt = (
                "Review this git diff concisely for bugs, edge cases, and regressions. "
                "Bullet points only, max 150 words.\n\n```diff\n"
                + diff_txt[:12000]
                + "\n```"
            )
            try:
                with _LiveSpinner("reviewing diff"):
                    out = engine.execute_chat_turn(
                        review_prompt, cwd, chat_id, state, pinned_agent=pinned_agent
                    )
                if out.response_text:
                    console.print(Markdown(out.response_text))
                elif out.result.stderr.strip():
                    print(f"\033[31m{out.result.stderr.strip()}\033[0m")
            except KeyboardInterrupt:
                print("\n\033[33m  ✕ cancelled review\033[0m")
            except Exception as exc:
                print(f"\033[31m  review failed: {exc}\033[0m")
            continue

        if line == "/commit":
            if not (cwd / ".git").exists():
                print("\033[33m  /commit requires a git repository\033[0m")
                continue
            proc = subprocess.run(["git", "diff", "--staged"], cwd=str(cwd), capture_output=True, text=True, check=False)
            staged = proc.stdout.strip()
            if not staged:
                print("\033[2m  nothing staged (use `!git add ...` first)\033[0m")
                continue
            if not shutil.which("ollama"):
                print("\033[33m  ollama not found on PATH\033[0m")
                continue
            msg_prompt = (
                "Write a single-line conventional git commit message (max 72 chars, no quotes, no preamble) "
                "for this staged diff:\n\n" + staged[:8000]
            )
            try:
                with _LiveSpinner("drafting commit [ollama]"):
                    draft = subprocess.run(
                        ["ollama", "run", engine.cfg.local_model, msg_prompt],
                        stdin=subprocess.DEVNULL,
                        capture_output=True,
                        text=True,
                        timeout=30.0,
                        check=False,
                    )
                commit_msg = (draft.stdout.strip().splitlines()[0] if draft.stdout.strip() else "").strip("`\"' ")
                if not commit_msg:
                    print("\033[33m  could not draft commit message\033[0m")
                    continue
                print(f"  \033[36mcommit:\033[0m {commit_msg}")
                if input("  Commit with this message? [y/N] ").strip().lower() == "y":
                    res = subprocess.run(["git", "commit", "-m", commit_msg], cwd=str(cwd), capture_output=True, text=True, check=False)
                    if res.returncode == 0:
                        print("\033[32m  ✓ committed\033[0m")
                    else:
                        print(f"\033[31m  commit failed: {res.stderr.strip()}\033[0m")
                else:
                    print("\033[2m  commit cancelled\033[0m")
            except KeyboardInterrupt:
                print("\n\033[33m  ✕ cancelled commit\033[0m")
            except Exception as exc:
                print(f"\033[31m  commit failed: {exc}\033[0m")
            continue

        if line == "/undo":
            if not (cwd / ".git").exists():
                print("\033[33m  /undo requires a git repository\033[0m")
                continue
            turns = store.load_turns(cwd, chat_id=chat_id, limit=1)
            diff_txt = turns[-1].diff if (turns and turns[-1].diff.strip()) else ""
            ok, msg = undo_patch(cwd, diff_txt)
            if not ok:
                print(f"\033[33m  cannot undo: {msg}\033[0m")
                continue
            _print_color_diff(diff_txt)
            if input("  Revert exactly these changes? [y/N] ").strip().lower() != "y":
                print("\033[2m  undo cancelled\033[0m")
                continue
            ok, msg = undo_patch(cwd, diff_txt, apply=True)
            print("\033[33m  ↺ reverted last turn\033[0m" if ok else f"\033[31m  undo failed: {msg}\033[0m")
            continue

        if line == "/log" or line.startswith("/log "):
            arg = line[4:].strip().lower()
            all_turns = store.load_turns(cwd, chat_id=chat_id)
            if not all_turns:
                print("\033[2m  this chat has no turns yet (/chats to open another)\033[0m")
                continue
            count = len(all_turns) if arg == "all" else (int(arg) if arg.isdigit() and int(arg) > 0 else 5)
            first = max(0, len(all_turns) - count) + 1
            for n, t in enumerate(all_turns[first - 1 :], start=first):
                print(f"\n\033[90m── turn {n}/{len(all_turns)} · {t.agent} · {t.verdict} ──\033[0m")
                print(f"\033[1;36m>\033[0m \033[1m{t.prompt.strip()}\033[0m")
                console.print(Markdown(t.response.strip() or "_(no response)_"))
            continue

        if line in ("/h", "/history"):
            for e in read_entries(engine.cfg.runlog_file)[-10:]:
                ic = "\033[32m✓\033[0m" if e.verdict == "verified" else ("\033[33m◐\033[0m" if e.verdict == "low" else "\033[31m✕\033[0m")
                print(f"  {ic} {e.task_id:<24} {e.agent:<11} {e.seconds:>5.1f}s  \033[2m{e.timestamp}\033[0m")
            continue

        if line.startswith("/quota "):
            parts = line.split()
            if len(parts) >= 3 and parts[1] == "credits":
                try:
                    c_val = int(parts[2])
                    store.write_credits(c_val)
                    print(f"\033[36m  saved AI credits: {c_val}\033[0m")
                except ValueError:
                    print("\033[31m  invalid credit number\033[0m")
            elif len(parts) >= 3 and parts[1] in ("agy-claude", "agy-gemini"):
                try:
                    d7 = int(parts[2].rstrip("%"))
                    h5 = int(parts[3].rstrip("%")) if len(parts) >= 4 else None
                    store.write_agy_limit(parts[1], d7, h5)
                    print(f"\033[36m  saved {parts[1]}: 7d {d7}%" + (f" · 5h {h5}%" if h5 is not None else "") + "\033[0m")
                except ValueError:
                    print("\033[31m  invalid percentage\033[0m")
            else:
                print("\033[33m  usage: /quota <agy-claude|agy-gemini> <7d%> [5h%]  or  /quota credits <amount>\033[0m")
            continue

        if line.startswith("/agent") or line.startswith("/a "):
            parts = line.split(maxsplit=1)
            if len(parts) < 2:
                sel = _pick_agent_config(engine, state)
                if sel is not None:
                    pinned_agent, state.pinned_model, state.mode, state.effort = sel
                    state.pinned_agent = pinned_agent
                    store.save_state(state)
                    m_lbl = f" · {state.pinned_model}" if state.pinned_model else ""
                    print(
                        f"\033[36m  route ▸ {pinned_agent or 'auto'}{m_lbl} "
                        f"[{state.mode} · {state.effort}]\033[0m"
                    )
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

        if line.startswith("/model"):
            parts = line.split(maxsplit=1)
            if len(parts) < 2:
                print(f"\033[2m  model: {state.pinned_model or 'default'}\033[0m")
            else:
                val = parts[1].strip()
                state.pinned_model = None if val in ("default", "none", "auto") else val
                store.save_state(state)
                print(f"\033[36m  model ▸ {state.pinned_model or 'default'}\033[0m")
            continue

        if line.startswith("/mode"):
            parts = line.split(maxsplit=1)
            valid_modes = {m for m, _ in AGENT_MODES}
            if len(parts) < 2:
                print(f"\033[2m  mode: {state.mode} ({', '.join(sorted(valid_modes))})\033[0m")
            else:
                val = parts[1].strip().lower()
                if val not in valid_modes:
                    print(f"\033[33m  unknown mode `{val}` (choose: {', '.join(sorted(valid_modes))})\033[0m")
                else:
                    state.mode = val
                    store.save_state(state)
                    print(f"\033[36m  mode ▸ {state.mode}\033[0m")
            continue

        if line.startswith("/effort"):
            parts = line.split(maxsplit=1)
            if len(parts) < 2:
                print(f"\033[2m  effort: {state.effort} ({', '.join(EFFORT_LEVELS)})\033[0m")
            else:
                val = parts[1].strip().lower()
                if val not in EFFORT_LEVELS:
                    print(f"\033[33m  unknown effort `{val}` (choose: {', '.join(EFFORT_LEVELS)})\033[0m")
                else:
                    state.effort = val
                    store.save_state(state)
                    print(f"\033[36m  effort ▸ {state.effort}\033[0m")
            continue

        if line in ("/help", "/?"):
            print("\033[1mQuotas & Runtimes\033[0m  \033[2m(no ~ = exact API · ~ = estimated from calibration + live tokens)\033[0m")
            print("\033[2m" + ("─" * 78) + "\033[0m")
            agy_raw = store.read_agy_limits()
            for r in engine.probe_runtimes():
                dot = "\033[32m●\033[0m" if (r.available and r.healthy) else ("\033[33m◐\033[0m" if r.available else "\033[2m○\033[0m")
                if r.d7_rem is not None:
                    q_col = "31" if r.d7_rem < 15 else ("33" if r.d7_rem < 40 else "32")
                    t = "~" if r.quota_source == "estimated" else ""
                    d7_col = f"{t}{r.d7_rem:.0f}%".rjust(4)
                    h5_part = f"  5h {(t + f'{r.h5_rem:.0f}%').rjust(4)}" if r.h5_rem is not None else "          "
                    age = format_age(r.quota_age_seconds)
                    src_tag = f"{r.quota_source}" + (f", {age}" if age else "")
                    spent = int((agy_raw.get(r.name) or {}).get("spent_tokens") or 0)
                    sp_part = f" · +{spent // 1000}k" if spent > 0 else ""
                    print(f"  {dot} {r.name:<11} 7d {d7_col} \033[{q_col}m{smooth_bar(r.d7_rem, 10)}\033[0m{h5_part}  \033[2m({src_tag}{sp_part})\033[0m")
                else:
                    print(f"  {dot} {r.name:<11} \033[2m{r.note}\033[0m")

            turns = store.load_turns(cwd, chat_id=chat_id)
            h = engine.assess_chat_health(turns, lane=pinned_agent)
            h_col = {"ok": "32", "drifting": "33", "rot": "31"}[h.level]
            exact_tag = "exact API tokens" if h.tokens_exact else "estimated tokens"
            print(
                f"\n\033[1mChat Health\033[0m  \033[{h_col}m{h.short_badge()}\033[0m  "
                f"\033[2m· {exact_tag} · turns {h.turns} · fix {h.corrections} · flags {h.verifier_flags}\033[0m"
            )

            print("\n\033[1mCommands & Hotkeys\033[0m")
            print("\033[2m" + ("─" * 74) + "\033[0m")
            for cmd, desc in SLASH_COMMANDS:
                print(f"  \033[36m{cmd:<12}\033[0m \033[2m{desc}\033[0m")
            print("\033[2m  !<cmd>       run shell command inline (!git status, !pytest)\033[0m")
            print("\033[2m  @file        attach file contents (Tab completes repo files)\033[0m")
            print("\033[2m  Hotkeys:     ^Z suspend (fg resumes) · ^D quit · ^C clear line · ^R search history · ^P proj · ^O chats · ^N new · ^X archive · ^A agent · Alt+Enter newline\033[0m")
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
            stream_buf: list[str] = []
            live: Live | None = None
            spinner = _LiveSpinner(f"running [{dec.agent}] (^C abort)")

            def _on_progress(tok_n: int, exact: bool, step_i: int) -> None:
                pfx = "" if exact else "~"
                k_s = f"{pfx}{tok_n / 1000:.0f}k" if tok_n >= 1000 else f"{pfx}{tok_n}"
                st_s = f" step {step_i}" if step_i > 0 else ""
                spinner.set_label(f"running [{dec.agent}] {k_s}{st_s} (^C abort)")

            def _on_delta(chunk: str) -> None:
                nonlocal streamed, live
                if not chunk:
                    return
                if not streamed:
                    if not chunk.strip():
                        return
                    spinner.stop()
                    streamed = True
                    print()
                    live = Live(Markdown(""), console=console, refresh_per_second=12)
                    live.start()
                stream_buf.append(chunk)
                if live is not None:
                    live.update(Markdown("".join(stream_buf)))

            with spinner:
                out = engine.execute_chat_turn(
                    expanded_prompt,
                    cwd,
                    chat_id,
                    state,
                    pinned_agent=pinned_agent,
                    model=state.pinned_model,
                    effort=state.effort,
                    mode=state.mode,
                    on_delta=_on_delta if sys.stdout.isatty() else None,
                    on_progress=_on_progress if sys.stdout.isatty() else None,
                )

            if live is not None:
                live.stop()
                print()
            elif streamed:
                print()
            if not streamed:
                if out.response_text:
                    print()
                    console.print(Markdown(out.response_text))
                    print()
                elif out.result.stderr.strip():
                    print(f"\033[31m{out.result.stderr.strip()}\033[0m")
            elif out.result.exit_code != 0 and out.result.stderr.strip():
                print(f"\033[31m{out.result.stderr.strip()}\033[0m")

            ic = "\033[32m✓\033[0m" if out.verdict.status == "verified" else ("\033[33m◐\033[0m" if out.verdict.status == "low" else "\033[31m✕\033[0m")
            if out.escalated_from:
                tag = f" \033[33m(escalated: {out.escalated_from} -> {out.result.agent_name})\033[0m"
            elif out.triaged_local:
                tag = " \033[2m(local)\033[0m"
            else:
                tag = f" · {out.result.tokens // 1000}k tok" if out.result.tokens else ""
            print(f"  {ic} \033[37m{out.result.agent_name} · {out.result.wall_seconds:.1f}s{tag}\033[0m")
            for u in out.verdict.unsupported_claims:
                print(f"  \033[33m! unverified: {u}\033[0m")
            if out.verdict.status != "verified":
                print(f"  \033[33m  check: {out.verdict.summary}\033[0m")
            if "escalation" in out.epistemic_note and not out.escalated_from:
                print(f"  \033[33m! {out.epistemic_note}\033[0m")
            if out.result.diff.strip():
                nf, ins, dels = diff_stats(out.result.diff)
                print(f"  \033[2m{nf} files changed\033[0m \033[32m+{ins}\033[0m \033[31m-{dels}\033[0m  \033[2m(/diff · /undo)\033[0m")
            _invalidate_toolbar_cache()
        except KeyboardInterrupt:
            print("\n\033[33m  ✕ cancelled current turn\033[0m")
        except Exception as exc:
            print(f"\033[31m  error: {exc}\033[0m")
