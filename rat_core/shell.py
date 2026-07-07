"""Native macOS Terminal interactive shell over `WakeupEngine` (no alternate screen).

Uses normal stdout + Rich Markdown rendering + `fzf` (with prompt_toolkit fallback)
for `Ctrl+P` (project picker) and `Ctrl+O` (chat picker), plus a seamless 1-line
bottom status bar (transparent `bottom_toolbar` while typing + live spinner while running).
"""
from __future__ import annotations

import os
import re
import select
import shutil
import signal
import subprocess
import sys
import termios
import threading
import time
import tty
from dataclasses import dataclass
from pathlib import Path

from rich.console import Console
from rich.live import Live
from rich.markdown import Markdown
from rich.panel import Panel
from rich.rule import Rule

from rat_core.engine import WakeupEngine, diff_stats, expand_file_attachments, format_age, smooth_bar
from rat_core.ledger import StateEvent, extract_diff_events
from rat_core.runlog import read_entries
from rat_core.store import WakeupState
from rat_core.worktree import capture_diff, undo_patch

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


def _short_model_name(model: str | None) -> str:
    if not model or model == "default":
        return ""
    m = model.strip()
    for pfx in ("claude-",):
        if m.startswith(pfx):
            m = m[len(pfx) :]
    for sfx in ("-medium", "-low", "-high"):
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


def _pick_mode(state: WakeupState) -> str | None:
    mode_items = [
        (m, f"{'▸ ' if state.mode == m else '  '}{m:<10} {desc}")
        for m, desc in AGENT_MODES
    ]
    picked, _ = _fzf_pick("mode (Shift+Tab cycles inline)", mode_items)
    return picked


def _pick_effort(state: WakeupState) -> str | None:
    eff_items = [
        (e, f"{'▸ ' if state.effort == e else '  '}{e}")
        for e in EFFORT_LEVELS
    ]
    picked, _ = _fzf_pick("reasoning effort", eff_items)
    return picked


def _pick_model(agent: str | None, state: WakeupState) -> str | None:
    eff_agent = agent or "agy-claude"
    m_list = _list_models_for_agent(eff_agent, state)
    cur = state.pinned_model or "default"
    m_items = [
        (m, f"{'▸ ' if cur == m else '  '}{m}")
        for m in m_list
    ]
    m_items.append(("__CUSTOM__", "  custom... (type model id)"))
    picked, _ = _fzf_pick(f"model ({eff_agent})", m_items)
    if picked == "__CUSTOM__":
        custom = input("  model id: ").strip()
        val = custom or None
        _remember_model(state, eff_agent, val)
        return val or "default"
    return picked


def _pick_agent_config(engine: WakeupEngine, state: WakeupState) -> tuple[str | None, str | None, str, str] | None:
    """Flat 1-step quick switcher: pick an agent directly, or jump to mode/model/effort."""
    probed = engine.probe_runtimes()
    cur_agent = state.pinned_agent
    cur_model = state.pinned_model or "default"
    items: list[tuple[str, str]] = [
        ("auto", f"{'▸ ' if cur_agent is None else '  '}auto         smart triage (sticky coding chat + local Q&A)"),
    ]
    for r in probed:
        if r.name == "gemini":
            continue
        mark = "▸ " if cur_agent == r.name else "  "
        st = "ready" if r.available else "down "
        q = f" · {r.d7_rem:.0f}% 7d" if r.d7_rem is not None else ""
        items.append((f"agent:{r.name}", f"{mark}{r.name:<12} [{st}]{q}"))

    items.extend([
        ("__MODE__", f"  ⚙ mode       [{state.mode}]  — build vs read-only plan/architect/ask"),
        ("__MODEL__", f"  ⚙ model      [{cur_model}]  — pin model override"),
        ("__EFFORT__", f"  ⚙ effort     [{state.effort}]  — low / medium / high / xhigh / max"),
    ])

    picked, _ = _fzf_pick("switch agent or setting", items)
    if not picked:
        return None
    if picked == "auto":
        return None, None, state.mode, state.effort
    if picked.startswith("agent:"):
        new_ag = picked.split(":", 1)[1]
        new_mod = state.pinned_model if new_ag == cur_agent else None
        return new_ag, new_mod, state.mode, state.effort
    if picked == "__MODE__":
        pm = _pick_mode(state)
        return (cur_agent, state.pinned_model, pm, state.effort) if pm else None
    if picked == "__MODEL__":
        pmod = _pick_model(cur_agent, state)
        if pmod is None:
            return None
        return cur_agent, (None if pmod == "default" else pmod), state.mode, state.effort
    if picked == "__EFFORT__":
        peff = _pick_effort(state)
        return (cur_agent, state.pinned_model, state.mode, peff) if peff else None
    return None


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
    """Thread-safe 1-line live spinner in normal Terminal with clean scrollback printing."""

    def __init__(self, label: str) -> None:
        self._label = label
        self._stop = threading.Event()
        self._paused = False
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._t0 = 0.0

    def __enter__(self) -> "_LiveSpinner":
        if sys.stdout.isatty():
            self._t0 = time.perf_counter()
            self._thread = threading.Thread(target=self._run, daemon=True)
            self._thread.start()
        return self

    def _draw_locked(self, frame: str) -> None:
        if self._paused or self._stop.is_set() or not sys.stdout.isatty():
            return
        el = time.perf_counter() - self._t0
        sys.stdout.write(f"\r\033[2K  \033[36m{frame} {self._label}\033[0m \033[2m· {el:.1f}s\033[0m")
        sys.stdout.flush()

    def _run(self) -> None:
        i = 0
        while not self._stop.wait(0.15):
            with self._lock:
                self._draw_locked(SPINNER_FRAMES[i % len(SPINNER_FRAMES)])
            i += 1

    def set_label(self, label: str) -> None:
        with self._lock:
            self._label = label

    def pause(self) -> None:
        with self._lock:
            if not self._paused and sys.stdout.isatty():
                sys.stdout.write("\r\033[2K")
                sys.stdout.flush()
            self._paused = True

    def resume(self) -> None:
        with self._lock:
            self._paused = False

    def println(self, line: str) -> None:
        """Print a permanent status line cleanly above the active spinner."""
        with self._lock:
            if sys.stdout.isatty() and not self._stop.is_set():
                sys.stdout.write(f"\r\033[2K{line}\n")
                if not self._paused:
                    self._draw_locked(SPINNER_FRAMES[0])
                else:
                    sys.stdout.flush()
            else:
                print(line)

    def stop(self) -> None:
        if not self._stop.is_set():
            self._stop.set()
            if self._thread is not None:
                self._thread.join(timeout=0.5)
            with self._lock:
                if sys.stdout.isatty():
                    sys.stdout.write("\r\033[2K")
                    sys.stdout.flush()

    def __exit__(self, *_) -> None:
        self.stop()


_TOOLBAR_CACHE: dict[str, object] = {"key": None, "ts": 0.0, "text": ""}
_TOOLBAR_TTL_SECONDS = 5.0


def _invalidate_toolbar_cache() -> None:
    _TOOLBAR_CACHE["key"] = None


def _format_toolbar(
    engine: WakeupEngine,
    pinned_agent: str | None,
    chat_id: str,
    mode: str = "build",
    model: str | None = None,
    effort: str = "medium",
) -> str:
    cwd = Path.cwd().resolve()
    now = time.monotonic()
    cache_key = (id(engine), str(cwd), pinned_agent, chat_id, mode, model, effort)
    if _TOOLBAR_CACHE["key"] == cache_key and (now - float(_TOOLBAR_CACHE["ts"])) < _TOOLBAR_TTL_SECONDS:
        return str(_TOOLBAR_CACHE["text"])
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

    ct = "" if health.tokens_exact else "~"
    rem_k = f"{ct}{health.remaining_tokens // 1000}k/{health.token_cap // 1000}k"
    chat_part = f"\033[{h_code}mchat {health.turns}t · {rem_k}\033[0m" + (" \033[31m/handoff\033[0m" if health.level == "rot" else "")
    bg_part = _bg_toolbar_part()
    q_cnt = len(getattr(engine.store.load_state(), "queued_messages", None) or [])
    q_part = f"  \033[33m· queued {q_cnt}\033[0m" if q_cnt else ""

    rendered = (
        f"\033[36m● {active_lbl}\033[0m{mode_pill}  \033[2m│\033[0m  {chat_part}{bg_part}{q_part}"
        f"  \033[2m│  ^A agent  ⇧Tab mode  /? help\033[0m"
    )
    _TOOLBAR_CACHE["key"] = cache_key
    _TOOLBAR_CACHE["ts"] = now
    _TOOLBAR_CACHE["text"] = rendered
    return rendered


SLASH_COMMANDS: tuple[tuple[str, str], ...] = (
    ("/build", "switch to build mode (or `/build <prompt>` to execute immediately)"),
    ("/plan", "switch to enforced read-only plan mode (or `/plan <prompt>`)"),
    ("/architect", "switch to enforced read-only architect mode (or `/architect <prompt>`)"),
    ("/ask", "switch to enforced read-only Q&A mode (or `/ask <prompt>`)"),
    ("/mode", "pick session mode (build / plan / architect / ask; Shift+Tab cycles)"),
    ("/model", "pick or pin model for active agent"),
    ("/effort", "pick reasoning effort (low / medium / high / xhigh / max)"),
    ("/agent", "quick-switch runtime, mode, model, or effort (^A)"),
    ("/diff", "colorized git diff from last turn (or working tree)"),
    ("/undo", "revert files modified in the last turn"),
    ("/review", "review current git diff for bugs and edge cases"),
    ("/commit", "draft commit message from staged diff via local Ollama (0 quota)"),
    ("/state", "view/edit SLSC session ledger (+rule, +dec, +task, done)"),
    ("/health", "inspect chat health, token budget, and deprecation status"),
    ("/bg", "run prompt in background worktree (/bg <prompt>) or list bg jobs"),
    ("/queue", "inspect or remove queued messages (/queue, /queue rm N, /queue clear)"),
    ("/verify", "SLSC k=3 local self-consistency check (0 cloud quota)"),
    ("/handoff", "replay ledger + distill state via local Ollama -> new chat"),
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
    ("/quota", "calibrate Antigravity 7d/5h % or AI credits"),
    ("/log", "read earlier turns of this chat in full (/log N, default 10; q to quit)"),
    ("/history", "show recent verified runs"),
    ("/clear", "clear screen"),
    ("/reload", "restart wakeup cleanly"),
    ("/help", "show shortcuts, detailed quotas, and commands"),
    ("/quit", "exit wakeup"),
)


_FILE_LINK_RE = re.compile(r"\[([^\]]+)\]\(file://[^)]+\)")


@dataclass
class _BgJob:
    chat_id: str
    title: str
    agent: str
    status: str = "running"
    summary: str = ""


_BG_JOBS: dict[str, _BgJob] = {}
_BG_LOCK = threading.Lock()


def _watch_turn_keys(done_event: threading.Event, cancel_event: threading.Event) -> str:
    """Wait for `done_event`; return `'done'`, `'bg'` (Ctrl+B), or `'cancel'` (Ctrl+C)."""
    if not sys.stdin.isatty():
        done_event.wait()
        return "done"
    fd = sys.stdin.fileno()
    try:
        old_attrs = termios.tcgetattr(fd)
    except Exception:
        done_event.wait()
        return "done"
    try:
        tty.setcbreak(fd)
        while not done_event.is_set():
            r, _, _ = select.select([fd], [], [], 0.06)
            if r:
                ch = os.read(fd, 1)
                if ch == b"\x02":  # Ctrl+B -> detach
                    return "bg"
                if ch == b"\x03":  # Ctrl+C (when ISIG disabled) -> abort
                    cancel_event.set()
                    return "cancel"
        return "done"
    except KeyboardInterrupt:
        cancel_event.set()
        return "cancel"
    except Exception:
        done_event.wait()
        return "done"
    finally:
        try:
            termios.tcsetattr(fd, termios.TCSADRAIN, old_attrs)
        except Exception:
            pass


def _diff_changed_files(diff_text: str) -> list[str]:
    """Extract ordered relative filenames from unified `git diff` output."""
    seen: set[str] = set()
    files: list[str] = []
    for ln in diff_text.splitlines():
        if ln.startswith("diff --git "):
            parts = ln.split()
            if len(parts) >= 4:
                b_path = parts[3]
                if b_path.startswith("b/"):
                    b_path = b_path[2:]
                if b_path and b_path != "/dev/null" and b_path not in seen:
                    seen.add(b_path)
                    files.append(b_path)
    return files


def _is_inside_project(cur: Path, saved: list[Path]) -> bool:
    """True when `cur` is inside a git repo (below $HOME) or matches a saved project."""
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


def _bg_toolbar_part() -> str:
    with _BG_LOCK:
        jobs = list(_BG_JOBS.values())
    if not jobs:
        return ""
    running = sum(1 for j in jobs if j.status == "running")
    done = sum(1 for j in jobs if j.status == "done")
    err = sum(1 for j in jobs if j.status == "error")
    bits: list[str] = []
    if running:
        bits.append(f"\033[33m{running} run\033[0m")
    if done:
        bits.append(f"\033[32m{done} ✓\033[0m")
    if err:
        bits.append(f"\033[31m{err} ✕\033[0m")
    return "  \033[2m│  bg " + " ".join(bits) + "\033[0m"


def _graceful_exit(
    store,
    state: WakeupState,
    engine: WakeupEngine | None = None,
    cwd: Path | None = None,
    chat_id: str | None = None,
    pinned_agent: str | None = None,
) -> int:
    """Persist state, restore terminal, and print a clean exit summary."""
    sys.stdout.write("\r\033[K\033[0m\033[?25h")
    sys.stdout.flush()
    try:
        store.save_state(state)
    except Exception:
        pass
    parts = ["state saved"]
    if engine is not None and cwd is not None and chat_id is not None:
        try:
            turns = store.load_turns(cwd, chat_id=chat_id)
            h = engine.assess_chat_health(turns, lane=pinned_agent)
            parts.append(f"{h.turns}t")
            parts.append(f"{h.remaining_tokens // 1000}k/{h.token_cap // 1000}k")
        except Exception:
            pass
    if cwd is not None:
        try:
            nf, _, _ = diff_stats(capture_diff(cwd))
            if nf:
                parts.append(f"{nf} files modified")
        except Exception:
            pass
    print(f"\033[2m  ── bye ({' · '.join(parts)}) ──\033[0m\n")
    return 0


def _clean_markdown(text: str) -> str:
    """Strip verbose file:// URIs from markdown links so terminal output stays scannable."""
    return _FILE_LINK_RE.sub(r"`\1`", text)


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


def _compose_while_running(
    session,
    done_ev: threading.Event,
    cancel_ev: threading.Event,
    state: WakeupState,
    store: WakeupStore,
    cwd: Path,
    chat_id: str,
    pinned_agent: str | None,
) -> str:
    """Allow composing and queuing follow-up messages while an agent turn is running."""
    from prompt_toolkit.formatted_text import ANSI
    from prompt_toolkit.patch_stdout import patch_stdout

    def _wake_on_done() -> None:
        done_ev.wait()
        try:
            if session.app and session.app.is_running:
                session.app.exit(result="__TURN_DONE__")
        except Exception:
            pass

    watcher = threading.Thread(target=_wake_on_done, daemon=True)
    watcher.start()

    with patch_stdout(raw=True):
        while not done_ev.is_set() and not cancel_ev.is_set():
            try:
                q_n = len(state.queued_messages or [])
                q_lbl = f"\033[33m(queued {q_n})\033[0m " if q_n else ""
                txt = session.prompt(
                    lambda: ANSI(f"\n\033[2mcompose\033[0m {q_lbl}\033[36m▸\033[0m ")
                )
            except KeyboardInterrupt:
                cancel_ev.set()
                return "cancel"
            except EOFError:
                return ""
            if txt == "__TURN_DONE__":
                return ""
            clean = txt.strip()
            if not clean:
                continue
            q = list(state.queued_messages or [])
            q.append({
                "prompt": clean,
                "project": str(cwd),
                "chat_id": chat_id,
                "agent": pinned_agent,
                "model": state.pinned_model,
                "effort": state.effort,
                "mode": state.mode,
            })
            state.queued_messages = q
            store.save_state(state)
            _invalidate_toolbar_cache()
            prev = clean.splitlines()[0][:56]
            print(f"  \033[36m+ queued ({len(q)}):\033[0m {prev}")
    return ""


def _print_header(
    engine: WakeupEngine,
    chat_id: str,
    pinned_agent: str | None,
    state: WakeupState | None = None,
) -> None:
    print()
    cwd = Path.cwd().resolve()
    ctitle = engine.store.get_chat_title(cwd, chat_id)
    turns = engine.store.load_turns(cwd, chat_id=chat_id)
    health = engine.assess_chat_health(turns, lane=pinned_agent)
    h_code = {"ok": "32", "drifting": "33", "rot": "31"}[health.level]
    route_lbl = pinned_agent or "auto"
    cur_mode = state.mode if state is not None else "build"
    cur_model = _short_model_name(state.pinned_model if state is not None else None)
    cur_eff = state.effort if state is not None else "medium"
    if cur_model:
        route_lbl = f"{route_lbl} · {cur_model}"
    m_badge = _mode_badge(cur_mode, show_build=True)
    eff_part = f" \033[2m({cur_eff})\033[0m" if cur_eff != "medium" else ""
    print(
        f"\033[1;97m{cwd.name}\033[0m \033[37m/ {ctitle}\033[0m   "
        f"\033[36m▸ {route_lbl}\033[0m {m_badge}{eff_part}"
    )
    print("\033[90m" + ("─" * 78) + "\033[0m")


def run_shell(engine: WakeupEngine, initial_project: Path | None = None) -> int:
    """Run native macOS Terminal interactive session over `WakeupEngine`."""
    console = Console()
    store = engine.store
    state: WakeupState = store.load_state()

    if initial_project is not None and initial_project.is_dir():
        os.chdir(initial_project)
        store.record_project_visit(initial_project, state)
    elif sys.stdin.isatty() and sys.stdout.isatty():
        cur = Path.cwd().resolve()
        saved = store.discover_projects(state)
        if _is_inside_project(cur, saved):
            store.record_project_visit(cur, state)
        else:
            # Only prompt with workspace chooser when launched outside a project (e.g. ~)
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

    _print_header(engine, chat_id, pinned_agent, state=state)

    session = None
    if sys.stdin.isatty() and sys.stdout.isatty():
        try:
            from prompt_toolkit import PromptSession
            from prompt_toolkit.history import FileHistory
            from prompt_toolkit.key_binding import KeyBindings
            from prompt_toolkit.styles import Style

            def _toggle_mode_key(ev) -> None:
                state.mode = _cycle_mode(state.mode)
                store.save_state(state)
                _invalidate_toolbar_cache()
                ev.app.invalidate()

            kb = KeyBindings()
            kb.add("s-tab")(_toggle_mode_key)
            kb.add("c-t")(_toggle_mode_key)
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

        def _prompt_ansi() -> str:
            if state.mode != "build":
                p_col = MODE_COLORS.get(state.mode, "33")
                return f"\n\033[{p_col}m{state.mode}\033[0m \033[36m▸\033[0m "
            return "\n\033[36m▸\033[0m "

        if state.queued_messages:
            q_list = list(state.queued_messages)
            match_idx = next(
                (i for i, it in enumerate(q_list) if it.get("project") == str(cwd) and it.get("chat_id") == chat_id),
                None,
            )
            if match_idx is not None:
                q_item = q_list.pop(match_idx)
                state.queued_messages = q_list
                store.save_state(state)
                _invalidate_toolbar_cache()
                line = str(q_item.get("prompt") or "").strip()
                if line:
                    pinned_agent = q_item.get("agent")
                    state.pinned_agent = pinned_agent
                    state.pinned_model = q_item.get("model")
                    state.effort = str(q_item.get("effort") or "medium")
                    state.mode = str(q_item.get("mode") or "build")
                    prev = line.splitlines()[0][:64]
                    print(f"\n\033[2m▸ running queued:\033[0m {prev}")
                    raw = line
                    # Jump straight to execution without prompting
                    if session is not None or True:
                        pass
                else:
                    continue
        if not (state.queued_messages is not None and "raw" in locals() and raw == line and line):
            pass

        try:
            if "q_item" in locals() and q_item is not None:
                raw = str(q_item.get("prompt") or "")
                q_item = None
            elif session is not None:
                from prompt_toolkit.formatted_text import ANSI

                raw = session.prompt(
                    lambda: ANSI(_prompt_ansi()),
                    bottom_toolbar=lambda: ANSI(
                        _format_toolbar(
                            engine,
                            pinned_agent,
                            chat_id,
                            mode=state.mode,
                            model=state.pinned_model,
                            effort=state.effort,
                        )
                    ),
                )
            else:
                active_lbl = pinned_agent or "auto"
                m_tag = f" [{state.mode}]" if state.mode != "build" else ""
                raw = input(f"\n{active_lbl}{m_tag} {proj}{suffix} ▸ ")
        except EOFError:
            print()
            return _graceful_exit(store, state, engine, cwd, chat_id, pinned_agent)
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
            return _graceful_exit(store, state, engine, cwd, chat_id, pinned_agent)
        if line in ("/clear", "/cls", "clear", "cls"):
            print("\033[2J\033[H", end="", flush=True)
            _print_header(engine, chat_id, pinned_agent, state=state)
            continue

        if line.startswith("/cd "):
            target = Path(line[4:].strip()).expanduser()
            if target.is_dir():
                resolved = store.add_project(target, state)
                os.chdir(resolved)
                chat_id = store.get_active_chat(resolved, state)
                _print_header(engine, chat_id, pinned_agent, state=state)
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
                _print_header(engine, chat_id, pinned_agent, state=state)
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
                    _print_header(engine, chat_id, pinned_agent, state=state)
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
                _print_header(engine, chat_id, pinned_agent, state=state)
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
                _print_header(engine, chat_id, pinned_agent, state=state)
            elif picked == "__NEW__":
                chat_id = store.create_chat(cwd, state)
                _print_header(engine, chat_id, pinned_agent, state=state)
            elif picked:
                chat_id = picked
                store.set_active_chat(cwd, picked, state)
                _print_header(engine, chat_id, pinned_agent, state=state)
            continue

        if line == "/archive":
            old_t = store.get_chat_title(cwd, chat_id)
            chat_id = store.archive_chat(cwd, chat_id, state)
            print(f"\033[33m  archived ▸ {old_t}  (/unarchive to restore)\033[0m")
            _print_header(engine, chat_id, pinned_agent, state=state)
            continue

        if line == "/unarchive":
            restored = store.unarchive_last_chat(cwd, state)
            if restored:
                chat_id = restored
                print(f"\033[36m  restored ▸ {store.get_chat_title(cwd, chat_id)}\033[0m")
                _print_header(engine, chat_id, pinned_agent, state=state)
            else:
                print("\033[2m  no archived chats in this project\033[0m")
            continue

        if line == "__CYCLE_AGENT__":
            sel = _pick_agent_config(engine, state)
            if sel is not None:
                pinned_agent, state.pinned_model, state.mode, state.effort = sel
                state.pinned_agent = pinned_agent
                store.save_state(state)
                _invalidate_toolbar_cache()
                m_lbl = f" · {state.pinned_model}" if state.pinned_model else ""
                print(
                    f"\033[36m  route ▸ {pinned_agent or 'auto'}{m_lbl} "
                    f"[{state.mode} · {state.effort}]\033[0m"
                )
            continue

        if line.startswith("/queue") or line == "/q" or line.startswith("/q "):
            parts = line.split(maxsplit=2)
            q = list(state.queued_messages or [])
            sub = parts[1].lower() if len(parts) > 1 else ""
            if not sub:
                if not q:
                    print("\033[2m  queue is empty\033[0m")
                else:
                    for idx_q, item in enumerate(q, 1):
                        prev = str(item.get("prompt", "")).splitlines()[0][:64]
                        m_tag = item.get("mode") or "build"
                        print(f"  \033[33m[{idx_q}]\033[0m {prev} \033[2m({m_tag})\033[0m")
            elif sub == "clear":
                state.queued_messages = []
                store.save_state(state)
                _invalidate_toolbar_cache()
                print("\033[36m  cleared message queue\033[0m")
            elif sub in ("rm", "del", "remove") and len(parts) > 2 and parts[2].isdigit():
                idx_rm = int(parts[2]) - 1
                if 0 <= idx_rm < len(q):
                    removed = q.pop(idx_rm)
                    state.queued_messages = q
                    store.save_state(state)
                    _invalidate_toolbar_cache()
                    print(f"\033[36m  removed [{idx_rm + 1}]:\033[0m {str(removed.get('prompt', ''))[:48]}")
                else:
                    print(f"\033[33m  invalid index {parts[2]} (1..{len(q)})\033[0m")
            else:
                print("\033[2m  usage: /queue | /queue rm <N> | /queue clear\033[0m")
            continue

        if line in ("/reload", "/restart"):
            print("\033[36m  reloading wakeup...\033[0m")
            os.execv(sys.executable, [sys.executable, *sys.argv])

        if line in ("/new", "/reset") or line.startswith("/new "):
            title = line[4:].strip() or None if line.startswith("/new ") else None
            chat_id = store.create_chat(cwd, state, title=title)
            _print_header(engine, chat_id, pinned_agent, state=state)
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
                    console.print(Markdown(_clean_markdown(out.response_text)))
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

        if line == "/bg" or line.startswith("/bg "):
            bg_prompt = line[3:].strip()
            if not bg_prompt:
                with _BG_LOCK:
                    jobs = list(_BG_JOBS.values())
                if not jobs:
                    print("\033[2m  no background jobs (/bg <prompt> to start one)\033[0m")
                else:
                    for j in jobs:
                        ic = "\033[33m◐\033[0m" if j.status == "running" else ("\033[32m✓\033[0m" if j.status == "done" else "\033[31m✕\033[0m")
                        tail = f" — {j.summary}" if j.summary else ""
                        print(f"  {ic} [{j.agent}] {j.title}{tail}")
                continue
            expanded_bg, _ = expand_file_attachments(bg_prompt, cwd)
            dec_bg = engine.choose_agent(prompt=expanded_bg, preferred=pinned_agent)
            title_bg = store.get_chat_title(cwd, chat_id) or chat_id[:8]
            job = _BgJob(chat_id=chat_id, title=title_bg, agent=dec_bg.agent, status="running")
            with _BG_LOCK:
                _BG_JOBS[chat_id] = job

            def _run_bg(cid: str = chat_id, p_txt: str = expanded_bg, j: _BgJob = job) -> None:
                try:
                    out_bg = engine.execute_chat_turn(
                        p_txt,
                        cwd,
                        cid,
                        state,
                        pinned_agent=pinned_agent,
                        model=state.pinned_model,
                        effort=state.effort,
                        mode=state.mode,
                        use_worktree=True,
                    )
                    first_line = (out_bg.response_text or "").strip().splitlines()[0][:60] if out_bg.response_text else ""
                    with _BG_LOCK:
                        j.status = "done" if out_bg.result.exit_code == 0 else "error"
                        j.summary = first_line or f"exit {out_bg.result.exit_code}"
                except Exception as exc:
                    with _BG_LOCK:
                        j.status = "error"
                        j.summary = str(exc)[:60]

            threading.Thread(target=_run_bg, daemon=True).start()
            print(f"\033[36m  ▸ started in background worktree [{dec_bg.agent}] ({title_bg})\033[0m")
            continue

        if line == "/health":
            turns = store.load_turns(cwd, chat_id=chat_id)
            h = engine.assess_chat_health(turns, lane=pinned_agent)
            col = {"ok": "green", "drifting": "yellow", "rot": "red"}[h.level]
            pfx = "" if h.tokens_exact else "~"
            used_pct = min(100, int((h.last_tokens / max(1, h.token_cap)) * 100))
            body = (
                f"[bold {col}]Status: {h.level.upper()}[/bold {col}]  [dim]({h.reason})[/dim]\n"
                f"Turns: [bold]{h.turns}[/bold]  ·  Corrections: [bold]{h.corrections}[/bold] (recent: {h.recent_corrections})  ·  Unverified: [bold]{h.verifier_flags}[/bold]\n"
                f"Context: [bold]{pfx}{h.last_tokens:,}[/bold] / {h.token_cap:,} tokens ({used_pct}% used, {pfx}{h.remaining_tokens:,} remaining)"
            )
            if h.level == "rot":
                body += "\n[red]Recommendation:[/red] chat is deprecating — run [bold]/handoff[/bold] (local distill) or [bold]/new[/bold]."
            elif h.level == "drifting":
                body += "\n[yellow]Recommendation:[/yellow] keep an eye on context; consider [bold]/handoff[/bold] soon."
            console.print(Panel(body, title="Chat Health", border_style=col, expand=False))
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
                    _invalidate_toolbar_cache()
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
            _invalidate_toolbar_cache()
            print(f"\033[36m  route ▸ {pinned_agent or 'auto (triage: on)'}\033[0m")
            continue

        if line == "/model" or line.startswith("/model "):
            parts = line.split(maxsplit=1)
            if len(parts) < 2:
                picked_m = _pick_model(pinned_agent, state)
                if picked_m is not None:
                    state.pinned_model = None if picked_m in ("default", "none", "auto") else picked_m
                    store.save_state(state)
                    _invalidate_toolbar_cache()
                    print(f"\033[36m  model ▸ {state.pinned_model or 'default'}\033[0m")
            else:
                val = parts[1].strip()
                state.pinned_model = None if val in ("default", "none", "auto") else val
                _remember_model(state, pinned_agent, state.pinned_model)
                store.save_state(state)
                _invalidate_toolbar_cache()
                print(f"\033[36m  model ▸ {state.pinned_model or 'default'}\033[0m")
            continue

        if line == "/mode" or line.startswith("/mode "):
            parts = line.split(maxsplit=1)
            valid_modes = {m for m, _ in AGENT_MODES}
            if len(parts) < 2:
                picked_md = _pick_mode(state)
                if picked_md:
                    state.mode = picked_md
                    store.save_state(state)
                    _invalidate_toolbar_cache()
                    ro = " (read-only enforced)" if state.mode != "build" else " (read/write)"
                    print(f"\033[36m  mode ▸ {state.mode}\033[0m\033[2m{ro}\033[0m")
            else:
                val = parts[1].strip().lower()
                if val not in valid_modes:
                    print(f"\033[33m  unknown mode `{val}` (choose: {', '.join(MODE_ORDER)})\033[0m")
                else:
                    state.mode = val
                    store.save_state(state)
                    _invalidate_toolbar_cache()
                    ro = " (read-only enforced)" if state.mode != "build" else " (read/write)"
                    print(f"\033[36m  mode ▸ {state.mode}\033[0m\033[2m{ro}\033[0m")
            continue

        # Direct 1-word mode shortcuts: `/build`, `/plan`, `/architect`, `/ask` (optionally with inline prompt!)
        matched_shortcut_mode: str | None = None
        for m_cand in MODE_ORDER:
            if line == f"/{m_cand}" or line.startswith(f"/{m_cand} "):
                matched_shortcut_mode = m_cand
                break
        if matched_shortcut_mode is not None:
            inline_rest = line[len(matched_shortcut_mode) + 1 :].strip()
            state.mode = matched_shortcut_mode
            store.save_state(state)
            _invalidate_toolbar_cache()
            ro = " (read-only enforced)" if state.mode != "build" else " (read/write)"
            print(f"\033[36m  mode ▸ {state.mode}\033[0m\033[2m{ro}\033[0m")
            if not inline_rest:
                continue
            line = inline_rest

        if line == "/effort" or line.startswith("/effort "):
            parts = line.split(maxsplit=1)
            if len(parts) < 2:
                picked_ef = _pick_effort(state)
                if picked_ef:
                    state.effort = picked_ef
                    store.save_state(state)
                    _invalidate_toolbar_cache()
                    print(f"\033[36m  effort ▸ {state.effort}\033[0m")
            else:
                val = parts[1].strip().lower()
                if val not in EFFORT_LEVELS:
                    print(f"\033[33m  unknown effort `{val}` (choose: {', '.join(EFFORT_LEVELS)})\033[0m")
                else:
                    state.effort = val
                    store.save_state(state)
                    _invalidate_toolbar_cache()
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
            print("\033[2m  Hotkeys:     ⇧Tab/^T mode · ^A agent · ^P proj · ^O chats · ^N new · ^X archive · ^R history · ^Z suspend · Alt+Enter newline\033[0m")
            continue

        # Execute turn via WakeupEngine (clean transient streaming + tool visibility + real Ctrl+C process abort)
        try:
            expanded_prompt, attached = expand_file_attachments(line, cwd)
            for fp, n_lines, trunc in attached:
                rel = str(fp.relative_to(cwd)) if fp.is_relative_to(cwd) else fp.name
                if fp.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}:
                    sz_kb = max(1, fp.stat().st_size // 1024)
                    print(f"  \033[36m+ attached image {rel}\033[0m \033[2m({sz_kb} KB)\033[0m")
                else:
                    t_note = " (truncated)" if trunc else ""
                    print(f"  \033[2m+ attached {rel} ({n_lines} lines{t_note})\033[0m")

            recent_t = store.load_turns(cwd, chat_id=chat_id, limit=5)
            has_cloud_t = any(t.agent not in ("ollama", "handoff") for t in recent_t)
            dec = engine.choose_agent(
                prompt=expanded_prompt,
                preferred=pinned_agent,
                allow_local_triage=not has_cloud_t,
            )
            mode_tag = f" · {state.mode}" if state.mode != "build" else ""
            spinner = _LiveSpinner(f"{dec.agent}{mode_tag} (^C stop · ^B bg)")

            stream_lock = threading.Lock()
            streamed_any = False
            seg_buf: list[str] = []
            live: Live | None = None
            detached = False
            cancel_ev = threading.Event()
            done_ev = threading.Event()
            turn_box: dict[str, object] = {}

            def _flush_segment_locked() -> None:
                nonlocal live
                if live is not None:
                    live.stop()
                    live = None
                if seg_buf:
                    seg_txt = "".join(seg_buf).strip()
                    seg_buf.clear()
                    if seg_txt:
                        console.print(Markdown(_clean_markdown(seg_txt)))
                spinner.resume()

            def _on_progress(tok_n: int, exact: bool, step_i: int) -> None:
                pfx = "" if exact else "~"
                k_s = f"{pfx}{tok_n / 1000:.0f}k" if tok_n >= 1000 else f"{pfx}{tok_n}"
                st_s = f" · step {step_i}" if step_i > 0 else ""
                spinner.set_label(f"{dec.agent}{mode_tag} · {k_s}{st_s} (^C stop · ^B bg)")

            def _on_tool(step_i: int, verb: str, detail: str, tok_n: int, exact: bool, el: float) -> None:
                if detached or cancel_ev.is_set():
                    return
                with stream_lock:
                    _flush_segment_locked()
                    pfx = "" if exact else "~"
                    k_s = f"{pfx}{tok_n / 1000:.0f}k" if tok_n >= 1000 else f"{pfx}{tok_n}"
                    if verb in ("edit", "write"):
                        head = f"\033[33m✎ {verb}\033[0m"
                        det = f" \033[37m{detail}\033[0m" if detail else ""
                    elif verb == "run":
                        head = "\033[36m$ run\033[0m"
                        det = f" \033[37m{detail}\033[0m" if detail else ""
                    elif verb == "search":
                        head = "\033[2m⌕ search\033[0m"
                        det = f" \033[2m{detail}\033[0m" if detail else ""
                    else:
                        head = f"\033[2m· {verb}\033[0m"
                        det = f" \033[2m{detail}\033[0m" if detail else ""
                    warn = "  \033[33m(^C to stop)\033[0m" if tok_n >= 100_000 else ""
                    spinner.println(f"  {head}{det}  \033[2m{k_s} · {el:.1f}s\033[0m{warn}")

            def _on_delta(chunk: str) -> None:
                nonlocal streamed_any, live
                if detached or cancel_ev.is_set() or not chunk:
                    return
                with stream_lock:
                    if not seg_buf and not chunk.strip():
                        return
                    if live is None:
                        spinner.pause()
                        if not streamed_any:
                            print()
                        streamed_any = True
                        live = Live(
                            Markdown(""),
                            console=console,
                            refresh_per_second=12,
                            transient=True,
                            vertical_overflow="ellipsis",
                        )
                        live.start()
                    seg_buf.append(chunk)
                    live.update(Markdown(_clean_markdown("".join(seg_buf))))

            def _fg_worker() -> None:
                try:
                    res_out = engine.execute_chat_turn(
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
                        on_tool=_on_tool if sys.stdout.isatty() else None,
                        cancel_event=cancel_ev,
                    )
                    turn_box["out"] = res_out
                    if detached:
                        first_line = (res_out.response_text or "").strip().splitlines()[0][:60] if res_out.response_text else ""
                        with _BG_LOCK:
                            job_ref = _BG_JOBS.get(chat_id)
                            if job_ref is not None:
                                job_ref.status = "done" if res_out.result.exit_code == 0 else "error"
                                job_ref.summary = first_line or f"exit {res_out.result.exit_code}"
                except Exception as exc:
                    turn_box["err"] = exc
                    if detached:
                        with _BG_LOCK:
                            job_ref = _BG_JOBS.get(chat_id)
                            if job_ref is not None:
                                job_ref.status = "error"
                                job_ref.summary = str(exc)[:60]
                finally:
                    done_ev.set()

            worker_t = threading.Thread(target=_fg_worker, daemon=True)
            with spinner:
                worker_t.start()
                if session is not None and sys.stdin.isatty() and sys.stdout.isatty():
                    key_action = _compose_while_running(
                        session, done_ev, cancel_ev, state, store, cwd, chat_id, pinned_agent
                    )
                else:
                    key_action = _watch_turn_keys(done_ev, cancel_ev)
                if key_action == "bg":
                    detached = True
                elif key_action == "cancel":
                    cancel_ev.set()
                    worker_t.join(timeout=2.0)

            with stream_lock:
                _flush_segment_locked()
            spinner.stop()

            if detached:
                title_bg = store.get_chat_title(cwd, chat_id) or chat_id[:8]
                with _BG_LOCK:
                    _BG_JOBS[chat_id] = _BgJob(chat_id=chat_id, title=title_bg, agent=dec.agent, status="running")
                print(f"\n\033[36m  ▸ detached to background [{dec.agent}] ({title_bg})\033[0m")
                continue

            if cancel_ev.is_set():
                print("\n\033[33m  ✕ stopped agent process\033[0m")
                out_c = turn_box.get("out")
                if out_c is not None and getattr(out_c, "result", None) and out_c.result.diff.strip():
                    c_files = _diff_changed_files(out_c.result.diff)
                    nf, ins, dels = diff_stats(out_c.result.diff)
                    f_str = ", ".join(c_files[:4]) + (f" +{len(c_files) - 4} more" if len(c_files) > 4 else "")
                    print(
                        f"  \033[33m! {nf} file(s) modified before stop:\033[0m {f_str} "
                        f"\033[32m+{ins}\033[0m \033[31m-{dels}\033[0m  \033[2m(/undo to revert · /diff to inspect)\033[0m"
                    )
                _invalidate_toolbar_cache()
                continue

            if "err" in turn_box:
                raise turn_box["err"]  # type: ignore[misc]
            out = turn_box["out"]  # type: ignore[assignment]

            if not streamed_any:
                if out.response_text:
                    print()
                    console.print(Markdown(_clean_markdown(out.response_text)))
                    console.print(Rule(style="dim"))
                elif out.result.stderr.strip():
                    print(f"\033[31m{out.result.stderr.strip()}\033[0m")
            else:
                if out.result.exit_code != 0 and out.result.stderr.strip():
                    print(f"\033[31m{out.result.stderr.strip()}\033[0m")
                console.print(Rule(style="dim"))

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
                changed_files = _diff_changed_files(out.result.diff)
                nf, ins, dels = diff_stats(out.result.diff)
                f_preview = ", ".join(changed_files[:4]) + (f" (+{len(changed_files) - 4} more)" if len(changed_files) > 4 else "")
                print(
                    f"  \033[33m✎\033[0m \033[37m{f_preview or f'{nf} files'}\033[0m  "
                    f"\033[32m+{ins}\033[0m \033[31m-{dels}\033[0m  \033[2m(/diff · /undo)\033[0m"
                )
            _invalidate_toolbar_cache()
        except KeyboardInterrupt:
            print("\n\033[33m  ✕ cancelled current turn\033[0m")
        except Exception as exc:
            print(f"\033[31m  error: {exc}\033[0m")
