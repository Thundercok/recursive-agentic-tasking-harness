"""Slash command table, fzf pickers, and cross-project session switcher for wakeup."""
from __future__ import annotations

import ast
import os
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

from rich.console import Console
from rich.markdown import Markdown
from rich.panel import Panel

from rat_core.engine import WakeupEngine, diff_stats, format_age, smooth_bar
from rat_core.ledger import StateEvent
from rat_core.models import models_for_agent
from rat_core.picker import inline_agent_palette_async, inline_multiselect_async, inline_select, inline_select_async
from rat_core.runlog import read_entries
from rat_core.runtime import ExecutionManager, format_step_phrase
from rat_core.session import SessionConfig, SessionManager, session_key
from rat_core.token_diet import format_diet_report, scout_candidate_targets
from rat_core.ui import (
    AGENT_MODES,
    EFFORT_LEVELS,
    MODE_ORDER,
    RUNTIME_MODELS,
    ShellEventView,
    _clean_markdown,
    _invalidate_toolbar_cache,
    _print_color_diff,
    _short_model_name,
    render_markdown_ansi,
)
from rat_core.worktree import capture_diff, undo_patch

SLASH_COMMANDS: tuple[tuple[str, str], ...] = (
    ("/switch", "switch between active, unread, or ready chats across projects (^O)"),
    ("/build", "switch to build mode (or `/build <prompt>` to execute immediately)"),
    ("/plan", "switch to enforced read-only plan mode (or `/plan <prompt>`)"),
    ("/architect", "switch to enforced read-only architect mode (or `/architect <prompt>`)"),
    ("/ask", "switch to enforced read-only Q&A mode (or `/ask <prompt>`)"),
    ("/mode", "pick session mode (build / plan / architect / ask; Shift+Tab cycles)"),
    ("/model", "pick or pin model for active agent"),
    ("/effort", "pick reasoning effort (low / medium / high / xhigh / max)"),
    ("/agent", "quick-switch runtime, mode, model, or effort (^A)"),
    ("/queue", "inspect, run, or remove queued messages (/queue, /queue run, /queue rm N, /queue clear)"),
    ("/retry", "re-run the last user prompt with current session config (/r)"),
    ("/race", "race 2+ agents in isolated worktrees (/race a1,a2 <prompt>)"),
    ("/steps", "expand the last turn's activity tree"),
    ("/apply", "preview and apply changes from an isolated worktree"),
    ("/assist", "toggle human-assist token-saver pre-flight (on/off)"),
    ("/pin", "open multi-select Smart Context Tray (/pin [prompt] or ^G)"),
    ("/lean", "toggle lean mode (--disable-slash-commands, on/off)"),
    ("/diet", "show cumulative token savings ledger"),
    ("/status", "compact runtime, quota & active session summary"),
    ("/diff", "colorized git diff from last turn (or working tree)"),
    ("/undo", "revert files modified in the last turn"),
    ("/review", "review current git diff for bugs and edge cases"),
    ("/commit", "draft commit message from staged diff via local Ollama (0 quota)"),
    ("/state", "view/edit SLSC session ledger (+rule, +dec, +task, done)"),
    ("/health", "5-signal chat health, burn rate, signal% & recovery prescription"),
    ("/trim", "drop hidden tool sludge in-place (0 quota, keep this chat)"),
    ("/rewind", "pop last N turns & clear from model memory (/rewind [N])"),
    ("/doctor", "guided 1-key recovery for bloat, sludge, spinning, or thrashing"),
    ("/bg", "run prompt in background worktree (/bg <prompt>) or list bg jobs"),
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
    ("/archived", "browse, restore, or pull context from archived chats"),
    ("/unarchive", "restore last archived chat"),
    ("/recall", "pull an archived chat's context into current chat (/recall [query])"),
    ("/rename", "rename current chat"),
    ("/quota", "calibrate Antigravity 7d/5h % or AI credits"),
    ("/log", "read earlier turns of this chat in full (/log N, default 10)"),
    ("/history", "show recent verified runs"),
    ("/clear", "clear screen"),
    ("/reload", "restart wakeup cleanly"),
    ("/help", "show shortcuts, detailed quotas, and commands"),
    ("/quit", "exit wakeup"),
)


def _short_cwd_for(p: Path) -> str:
    home = Path.home().resolve()
    if p == home:
        return "~"
    try:
        return "~/" + str(p.relative_to(home))
    except ValueError:
        return str(p)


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
            "--ansi",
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
                sel = out_lines[1].split("\t", 1)[0]
                return sel, pressed
            sel = out_lines[-1].split("\t", 1)[0]
            return sel, ""
        return None, ""

    # Fallback: prompt_toolkit fuzzy completer
    from prompt_toolkit import prompt as pt_prompt
    from prompt_toolkit.completion import FuzzyWordCompleter
    from prompt_toolkit.formatted_text import ANSI

    label_to_key = {lbl: k for k, lbl in items}
    comp = FuzzyWordCompleter(list(label_to_key.keys()))
    try:
        ans = pt_prompt(ANSI(f"\033[36m{prompt_label} ▸\033[0m "), completer=comp).strip()
        return label_to_key.get(ans), ""
    except (EOFError, KeyboardInterrupt):
        return None, ""


def _browse_folders(start_dir: Path) -> Path | None:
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


def _list_repo_files(cwd: Path, limit: int = 200) -> list[str]:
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


def _list_python_symbols(py_file: Path) -> list[tuple[str, str]]:
    """Return `(symbol_name, Lstart-end)` pairs for top-level defs/classes and methods."""
    try:
        tree = ast.parse(py_file.read_text(encoding="utf-8", errors="ignore"))
    except Exception:
        return []
    out: list[tuple[str, str]] = []
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            e_ln = int(getattr(node, "end_lineno", node.lineno) or node.lineno)
            out.append((node.name, f"L{node.lineno}-{e_ln}"))
        elif isinstance(node, ast.ClassDef):
            e_ln = int(getattr(node, "end_lineno", node.lineno) or node.lineno)
            out.append((node.name, f"L{node.lineno}-{e_ln}"))
            for sub in node.body:
                if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    se = int(getattr(sub, "end_lineno", sub.lineno) or sub.lineno)
                    out.append((f"{node.name}.{sub.name}", f"L{sub.lineno}-{se}"))
    return out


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
            word = document.get_word_before_cursor(WORD=True)
            if word.startswith("@"):
                cwd = Path.cwd().resolve()
                raw_at = word[1:]
                if "#" in raw_at:
                    rel_part, sym_q = raw_at.split("#", 1)
                    py_file = (cwd / rel_part).resolve()
                    if py_file.is_file() and py_file.suffix.lower() == ".py":
                        sym_q_low = sym_q.lower()
                        for sym, span in _list_python_symbols(py_file):
                            if not sym_q_low or sym_q_low in sym.lower():
                                yield Completion(f"@{rel_part}#{sym}", start_position=-len(word), display_meta=span)
                    return
                query = raw_at.lower()
                for rel in _list_repo_files(cwd):
                    if not query or query in rel.lower():
                        yield Completion(f"@{rel}", start_position=-len(word), display_meta="file")

    return _WakeupCompleter()


def _list_ollama_models() -> list[str]:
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


def _remember_model(sessions: SessionManager, agent: str | None, model: str | None) -> None:
    if not agent or not model or model == "default":
        return
    rm = sessions.state.recent_models if isinstance(sessions.state.recent_models, dict) else {}
    cur = [m for m in rm.get(agent, []) if m != model]
    cur.insert(0, model)
    rm[agent] = cur[:10]
    sessions.state.recent_models = rm
    sessions.store.save_state(sessions.state)


def _list_models_for_agent(agent: str, sessions: SessionManager) -> list[str]:
    seen: set[str] = {"default"}
    out = ["default"]
    dynamic = _list_ollama_models() if agent == "ollama" else []
    recent = (sessions.state.recent_models or {}).get(agent, [])
    for m in [*dynamic, *recent, *RUNTIME_MODELS.get(agent, [])]:
        if m and m not in seen:
            seen.add(m)
            out.append(m)
    return out


def _pick_mode(cur_mode: str) -> str | None:
    mode_items = [
        (m, f"{'▸ ' if cur_mode == m else '  '}{m:<10} {desc}")
        for m, desc in AGENT_MODES
    ]
    picked, _ = _fzf_pick("mode (Shift+Tab cycles inline)", mode_items)
    return picked


def _pick_effort(cur_effort: str) -> str | None:
    eff_items = [(e, f"{'▸ ' if cur_effort == e else '  '}{e}") for e in EFFORT_LEVELS]
    picked, _ = _fzf_pick("reasoning effort", eff_items)
    return picked


def _pick_model(agent: str | None, cur_model: str | None, sessions: SessionManager) -> str | None:
    eff_agent = agent or "agy-claude"
    m_list = _list_models_for_agent(eff_agent, sessions)
    cur = cur_model or "default"
    m_items = [(m, f"{'▸ ' if cur == m else '  '}{m}") for m in m_list]
    m_items.append(("__CUSTOM__", "  custom... (type model id)"))
    picked, _ = _fzf_pick(f"model ({eff_agent})", m_items)
    if picked == "__CUSTOM__":
        custom = input("  model id: ").strip()
        val = custom or None
        _remember_model(sessions, eff_agent, val)
        return val or "default"
    return picked


@dataclass
class CommandContext:
    engine: WakeupEngine
    sessions: SessionManager
    runtime: ExecutionManager
    view: ShellEventView
    console: Console
    cwd: Path
    chat_id: str
    confirm_exit: bool = False
    dismissed_rot_chats: set[str] = field(default_factory=set)


@dataclass
class CommandResult:
    handled: bool = True
    exit_code: int | None = None
    inline_prompt: str | None = None


async def pick_agent_or_setting_async(ctx: CommandContext) -> None:
    """Unified 1-screen borderless inline palette for runtime, model, mode, and effort."""
    new_cfg = await inline_agent_palette_async(ctx.engine, ctx.sessions, ctx.cwd, ctx.chat_id)
    if new_cfg is None:
        return
    ctx.sessions.set_config(ctx.cwd, ctx.chat_id, new_cfg)
    _invalidate_toolbar_cache()
    m_lbl = f" · {new_cfg.model}" if new_cfg.model else ""
    print(f"\033[36m  route ▸ {new_cfg.agent or 'auto'}{m_lbl} [{new_cfg.mode} · {new_cfg.effort}]\033[0m")


async def run_doctor_async(ctx: CommandContext) -> None:
    """Guided 1-key recovery for bloat, sludge, spinning, or thrashing."""
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
    h = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
    skey = session_key(ctx.cwd, ctx.chat_id)
    col = {"ok": "32", "drifting": "33", "rot": "31"}[h.level]
    print(f"  \033[{col}m♥ {h.score}% ({h.syndrome})\033[0m \033[2m· {h.reason}\033[0m")

    all_opts: dict[str, tuple[str, str]] = {
        "trim": ("trim", "Trim tool sludge in-place (/trim · 0 quota, keep this chat)"),
        "rewind": ("rewind", "Rewind last turn (/rewind 1 · clear from model memory)"),
        "plan": ("plan", "Switch to read-only plan mode (/plan)"),
        "handoff": ("handoff", "Full /handoff to fresh chat"),
        "keep": ("keep", "Keep chatting as-is"),
    }
    order = ["trim", "rewind", "plan", "handoff", "keep"]
    if h.syndrome in ("spinning", "thrashing"):
        order = ["rewind", "plan", "trim", "handoff", "keep"]
    elif h.syndrome == "bloat":
        order = ["handoff", "trim", "rewind", "plan", "keep"]

    opts = [all_opts[k] for k in order]
    pick_h, _ = await inline_select_async(f"doctor · {h.syndrome}", opts)
    if not pick_h or pick_h == "keep":
        return
    if pick_h == "trim":
        before_t, after_t = ctx.engine.trim_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
        ctx.dismissed_rot_chats.discard(skey)
        _invalidate_toolbar_cache()
        print(f"\033[32m  ✓ trimmed ~{before_t // 1000}k -> ~{after_t} tok\033[0m")
    elif pick_h == "rewind":
        dispatch_command("/rewind 1", ctx)
    elif pick_h == "plan":
        ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, cfg.model, "plan", cfg.effort))
        _invalidate_toolbar_cache()
        print("\033[33m  mode ▸ plan (read-only)\033[0m")
    elif pick_h == "handoff":
        pkt = ctx.engine.run_handoff(ctx.cwd, ctx.chat_id, ctx.sessions.state, use_ollama=True)
        ctx.chat_id = pkt.new_chat_id
        ctx.dismissed_rot_chats.discard(skey)
        ctx.engine.store.record_diet_savings(
            ctx.sessions.state,
            "handoff_saved_tokens",
            max(0, pkt.tokens_before - pkt.tokens_after),
        )
        _invalidate_toolbar_cache()
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print, show_recap=False)
        print(f"\033[38;5;114m  ✓ compacted ~{pkt.tokens_before // 1000}k -> ~{pkt.tokens_after} tok\033[0m")
        print(render_markdown_ansi(pkt.summary))


async def pin_prompt_slices_async(ctx: CommandContext, raw_prompt: str, *, for_draft: bool = False) -> str | None:
    """Multi-select Smart Context Tray (`/pin [prompt]` or `Ctrl+G` on live draft)."""
    clean = raw_prompt.strip()
    turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=2)
    recent_err = turns[-1].response if turns else ""
    hits = scout_candidate_targets(
        clean,
        ctx.cwd,
        max_hits=6,
        recent_error_text=recent_err,
        include_ambient=True,
    )
    if not hits:
        if for_draft:
            print("\033[2m  (no matching symbols, git diffs, or tracebacks found)\033[0m")
            return None
        print("\033[2m  (no matching repo symbols found — sending raw prompt)\033[0m")
        return clean or None

    badges = {
        "traceback": "\033[31m[err]\033[0m ",
        "diff": "\033[33m[diff]\033[0m",
        "caller": "\033[35m[call]\033[0m",
        "symbol": "\033[36m[sym]\033[0m ",
        "file": "\033[2m[file]\033[0m",
    }
    by_key: dict[str, object] = {}
    choices: list[tuple[str, str]] = []
    pre: set[str] = set()
    for idx_h, h in enumerate(hits):
        k = f"hit:{idx_h}"
        by_key[k] = h
        sym_s = f"#{h.symbol}" if h.symbol else ""
        b = badges.get(h.source, "\033[2m[ref]\033[0m ")
        prev_s = f"  \033[2m{h.preview[:42]}\033[0m" if h.preview else ""
        choices.append((k, f"{b} @{h.rel_path}{sym_s} \033[2m(L{h.start_line}-{h.end_line})\033[0m{prev_s}"))
        if h.score >= 12 and len(pre) < 2:
            pre.add(k)
    if not for_draft:
        choices.append(("__RAW__", "Send raw prompt (let agent search)"))

    picked_keys = await inline_multiselect_async("⚡ smart context tray", choices, preselected=pre)
    if not picked_keys:
        return None
    if picked_keys == ["__RAW__"]:
        return clean or None

    refs: list[str] = []
    est_save = 0
    for pk in picked_keys:
        h = by_key.get(pk)
        if h is None:
            continue
        ref = f"@{h.rel_path}:{h.start_line}-{h.end_line}"  # type: ignore[attr-defined]
        if ref not in refs and ref not in raw_prompt:
            refs.append(ref)
            est_save += int(h.est_saved_tokens)  # type: ignore[attr-defined]

    if not refs:
        return clean or None

    if for_draft:
        new_draft = (raw_prompt.rstrip() + " " + " ".join(refs)).strip()
        ctx.sessions.set_draft(ctx.cwd, ctx.chat_id, new_draft)
        print(f"  \033[36m+ pinned into draft:\033[0m {' '.join(refs)}")
        return new_draft

    ctx.engine.store.record_diet_savings(ctx.sessions.state, "slice_saved_tokens", est_save)
    return (
        f"{clean} {' '.join(refs)}\n"
        "[PINNED SCOPE: Focus on attached slices first; skip broad repo search unless needed.]"
    ).strip()


async def pick_and_switch_session_async(ctx: CommandContext) -> None:
    """Cross-project inline session switcher (^O / /switch / /c)."""
    cur_skey = session_key(ctx.cwd, ctx.chat_id)
    summaries = ctx.sessions.list_all_sessions(ctx.cwd, ctx.runtime.active_statuses())
    items: list[tuple[str, str]] = [("__NEW__", f"  + New chat in {ctx.cwd.name}")]
    by_key: dict[str, object] = {}
    for s in summaries:
        by_key[s.session_key] = s
        mark = "▸" if s.session_key == cur_skey else " "
        badge = {
            "working": "\033[36m● working\033[0m",
            "unread": "\033[32m◆ unread \033[0m",
            "error": "\033[31m✕ error  \033[0m",
            "ready": "\033[2m○ ready  \033[0m",
        }[s.status]
        ag = s.config.agent or "auto"
        ms = _short_model_name(s.config.model)
        ag_lbl = f"{ag}·{ms}" if ms else ag
        q_lbl = f" · \033[33mq:{s.queued_count}\033[0m" if s.queued_count else ""
        items.append(
            (
                s.session_key,
                f"{mark} {badge}  {s.project_dir.name}/{s.title[:26]:<26}  \033[2m{ag_lbl} [{s.config.mode}] · {s.turns}t\033[0m{q_lbl}",
            )
        )

    arch_list = ctx.engine.store.list_archived_chats(ctx.cwd)
    if arch_list:
        items.append((
            "__ARCHIVED__",
            f"  📦 Archived chats ({len(arch_list)})  \033[38;5;245mbrowse, restore, or pull context\033[0m",
        ))

    picked, pressed = await inline_select_async("switch session (^X archive)", items, expect_keys=("ctrl-x",))
    if not picked:
        return
    if picked == "__ARCHIVED__":
        await pick_archived_chat_async(ctx)
        return
    if picked == "__NEW__":
        ctx.chat_id = ctx.engine.store.create_chat(ctx.cwd, ctx.sessions.state)
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return

    sel = by_key.get(picked)
    if sel is None:
        return
    if pressed == "ctrl-x":
        if ctx.runtime.is_running(sel.session_key):  # type: ignore[attr-defined]
            print("\033[33m  cannot archive a working session — stop it first with ^C\033[0m")
            return
        old_t = ctx.engine.store.get_chat_title(sel.project_dir, sel.chat_id)  # type: ignore[attr-defined]
        next_cid = ctx.engine.store.archive_chat(sel.project_dir, sel.chat_id, ctx.sessions.state)  # type: ignore[attr-defined]
        print(f"\033[33m  archived ▸ {old_t}  (/unarchive to restore)\033[0m")
        if sel.session_key == cur_skey:  # type: ignore[attr-defined]
            ctx.chat_id = next_cid
            ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return

    target_proj = sel.project_dir  # type: ignore[attr-defined]
    target_cid = sel.chat_id  # type: ignore[attr-defined]
    if target_proj != ctx.cwd:
        os.chdir(target_proj)
        ctx.cwd = target_proj
        ctx.engine.store.record_project_visit(target_proj, ctx.sessions.state)
    ctx.chat_id = target_cid
    ctx.engine.store.set_active_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
    _invalidate_toolbar_cache()
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)


async def pick_archived_chat_async(ctx: CommandContext) -> None:
    """Browse archived chats in current project: restore, pull context, or read log."""
    store = ctx.engine.store
    arch = store.list_archived_chats(ctx.cwd)
    if not arch:
        print("\033[38;5;245m  no archived chats in this project\033[0m")
        return
    items = [
        (c.chat_id, f"  {c.title[:36]:<36}  \033[38;5;245m{c.turns}t · {c.last_agent or '—'} · {c.chat_id}\033[0m")
        for c in arch
    ]
    cid, _ = await inline_select_async(f"archived chats ({len(arch)})", items)
    if not cid:
        return
    title = store.get_chat_title(ctx.cwd, cid)
    act, _ = await inline_select_async(
        f"archived · {title[:32]}",
        [
            ("pull", "Pull context into current chat (keep archived)"),
            ("restore", "Restore & switch to this chat"),
            ("log", "Read last 5 turns here (read-only)"),
        ],
    )
    if not act:
        return
    if act == "restore":
        store.unarchive_chat(ctx.cwd, cid, ctx.sessions.state)
        ctx.chat_id = cid
        _invalidate_toolbar_cache()
        print(f"\033[38;5;114m  ✓ restored ▸ {title}\033[0m")
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return
    if act == "pull":
        pkt = store.export_chat_context(ctx.cwd, cid)
        turn_n = len(store.load_turns(ctx.cwd, chat_id=ctx.chat_id))
        store.append_ledger_events(
            ctx.cwd,
            [StateEvent(turn_n, "fact", f"archived:{cid}", pkt[:180], "user")],
            chat_id=ctx.chat_id,
        )
        print(f"\033[38;5;114m  ✓ pulled context from archived `{title}` into current chat ledger\033[0m")
        return
    if act == "log":
        turns = store.load_turns(ctx.cwd, chat_id=cid, limit=5)
        for n, t in enumerate(turns, 1):
            print(f"\n\033[38;5;245m── archived {title[:24]} · turn {n}/{len(turns)} · {t.agent} ──\033[0m")
            print(f"\033[38;5;81m❯\033[0m \033[1m{t.prompt.strip()}\033[0m")
            print(render_markdown_ansi(t.response.strip() or "_(no response)_"))


async def pick_project_async(ctx: CommandContext) -> None:
    projects = ctx.engine.store.discover_projects(ctx.sessions.state)
    items: list[tuple[str, str]] = [("__BROWSE__", "+ Browse folders...")]
    items.extend((str(p), ("▸ " if p == ctx.cwd else "  ") + p.name) for p in projects)
    picked, _ = await inline_select_async("project", items)
    if picked == "__BROWSE__":
        chosen = _browse_folders(ctx.cwd)
        picked = str(chosen) if chosen is not None else None
    if picked and Path(picked).is_dir():
        target = Path(picked).resolve()
        os.chdir(target)
        ctx.cwd = target
        ctx.engine.store.record_project_visit(target, ctx.sessions.state)
        ctx.chat_id = ctx.engine.store.get_active_chat(target, ctx.sessions.state)
        _invalidate_toolbar_cache()
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)


def pick_agent_or_setting(ctx: CommandContext) -> None:
    """Flat 1-step quick switcher for the current session only."""
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    probed = ctx.engine.probe_runtimes()
    cur_agent = cfg.agent
    cur_model = cfg.model or "default"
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
        ("__MODE__", f"  ⚙ mode       [{cfg.mode}]  — build vs read-only plan/architect/ask"),
        ("__MODEL__", f"  ⚙ model      [{cur_model}]  — pin model override"),
        ("__EFFORT__", f"  ⚙ effort     [{cfg.effort}]  — low / medium / high / xhigh / max"),
    ])

    picked, _ = _fzf_pick("switch agent or setting", items)
    if not picked:
        return
    if picked == "auto":
        new_cfg = SessionConfig(None, None, cfg.mode, cfg.effort)
    elif picked.startswith("agent:"):
        new_ag = picked.split(":", 1)[1]
        new_mod = cfg.model if new_ag == cur_agent else None
        new_cfg = SessionConfig(new_ag, new_mod, cfg.mode, cfg.effort)
    elif picked == "__MODE__":
        pm = _pick_mode(cfg.mode)
        if not pm:
            return
        new_cfg = SessionConfig(cfg.agent, cfg.model, pm, cfg.effort)
    elif picked == "__MODEL__":
        pmod = _pick_model(cur_agent, cfg.model, ctx.sessions)
        if pmod is None:
            return
        new_cfg = SessionConfig(cfg.agent, None if pmod == "default" else pmod, cfg.mode, cfg.effort)
    elif picked == "__EFFORT__":
        peff = _pick_effort(cfg.effort)
        if not peff:
            return
        new_cfg = SessionConfig(cfg.agent, cfg.model, cfg.mode, peff)
    else:
        return

    ctx.sessions.set_config(ctx.cwd, ctx.chat_id, new_cfg)
    _invalidate_toolbar_cache()
    m_lbl = f" · {new_cfg.model}" if new_cfg.model else ""
    print(f"\033[36m  route ▸ {new_cfg.agent or 'auto'}{m_lbl} [{new_cfg.mode} · {new_cfg.effort}]\033[0m")


async def run_doctor_async(ctx: CommandContext) -> None:
    """Guided 1-key recovery for bloat, sludge, spinning, or thrashing."""
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)
    turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
    h = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
    skey = session_key(ctx.cwd, ctx.chat_id)
    col = {"ok": "32", "drifting": "33", "rot": "31"}[h.level]
    print(f"  \033[{col}m♥ {h.score}% ({h.syndrome})\033[0m \033[2m· {h.reason}\033[0m")

    all_opts: dict[str, tuple[str, str]] = {
        "trim": ("trim", "Trim tool sludge in-place (/trim · 0 quota, keep this chat)"),
        "rewind": ("rewind", "Rewind last turn (/rewind 1 · clear from model memory)"),
        "plan": ("plan", "Switch to read-only plan mode (/plan)"),
        "handoff": ("handoff", "Full /handoff to fresh chat"),
        "keep": ("keep", "Keep chatting as-is"),
    }
    order = ["trim", "rewind", "plan", "handoff", "keep"]
    if h.syndrome in ("spinning", "thrashing"):
        order = ["rewind", "plan", "trim", "handoff", "keep"]
    elif h.syndrome == "bloat":
        order = ["handoff", "trim", "rewind", "plan", "keep"]

    opts = [all_opts[k] for k in order]
    pick_h, _ = await inline_select_async(f"doctor · {h.syndrome}", opts)
    if not pick_h or pick_h == "keep":
        return
    if pick_h == "trim":
        before_t, after_t = ctx.engine.trim_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
        ctx.dismissed_rot_chats.discard(skey)
        _invalidate_toolbar_cache()
        print(f"\033[32m  ✓ trimmed ~{before_t // 1000}k -> ~{after_t} tok\033[0m")
    elif pick_h == "rewind":
        dispatch_command("/rewind 1", ctx)
    elif pick_h == "plan":
        ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, cfg.model, "plan", cfg.effort))
        _invalidate_toolbar_cache()
        print("\033[33m  mode ▸ plan (read-only)\033[0m")
    elif pick_h == "handoff":
        pkt = ctx.engine.run_handoff(ctx.cwd, ctx.chat_id, ctx.sessions.state, use_ollama=True)
        ctx.chat_id = pkt.new_chat_id
        ctx.dismissed_rot_chats.discard(skey)
        ctx.engine.store.record_diet_savings(
            ctx.sessions.state,
            "handoff_saved_tokens",
            max(0, pkt.tokens_before - pkt.tokens_after),
        )
        _invalidate_toolbar_cache()
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print, show_recap=False)
        print(f"\033[38;5;114m  ✓ compacted ~{pkt.tokens_before // 1000}k -> ~{pkt.tokens_after} tok\033[0m")
        print(render_markdown_ansi(pkt.summary))


async def pin_prompt_slices_async(ctx: CommandContext, raw_prompt: str, *, for_draft: bool = False) -> str | None:
    """Multi-select Smart Context Tray (`/pin [prompt]` or `Ctrl+G` on live draft)."""
    clean = raw_prompt.strip()
    turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=2)
    recent_err = turns[-1].response if turns else ""
    hits = scout_candidate_targets(
        clean,
        ctx.cwd,
        max_hits=6,
        recent_error_text=recent_err,
        include_ambient=True,
    )
    if not hits:
        if for_draft:
            print("\033[2m  (no matching symbols, git diffs, or tracebacks found)\033[0m")
            return None
        print("\033[2m  (no matching repo symbols found — sending raw prompt)\033[0m")
        return clean or None

    badges = {
        "traceback": "\033[31m[err]\033[0m ",
        "diff": "\033[33m[diff]\033[0m",
        "caller": "\033[35m[call]\033[0m",
        "symbol": "\033[36m[sym]\033[0m ",
        "file": "\033[2m[file]\033[0m",
    }
    by_key: dict[str, object] = {}
    choices: list[tuple[str, str]] = []
    pre: set[str] = set()
    for idx_h, h in enumerate(hits):
        k = f"hit:{idx_h}"
        by_key[k] = h
        sym_s = f"#{h.symbol}" if h.symbol else ""
        b = badges.get(h.source, "\033[2m[ref]\033[0m ")
        prev_s = f"  \033[2m{h.preview[:42]}\033[0m" if h.preview else ""
        choices.append((k, f"{b} @{h.rel_path}{sym_s} \033[2m(L{h.start_line}-{h.end_line})\033[0m{prev_s}"))
        if h.score >= 12 and len(pre) < 2:
            pre.add(k)
    if not for_draft:
        choices.append(("__RAW__", "Send raw prompt (let agent search)"))

    picked_keys = await inline_multiselect_async("⚡ smart context tray", choices, preselected=pre)
    if not picked_keys:
        return None
    if picked_keys == ["__RAW__"]:
        return clean or None

    refs: list[str] = []
    est_save = 0
    for pk in picked_keys:
        h = by_key.get(pk)
        if h is None:
            continue
        ref = f"@{h.rel_path}:{h.start_line}-{h.end_line}"  # type: ignore[attr-defined]
        if ref not in refs and ref not in raw_prompt:
            refs.append(ref)
            est_save += int(h.est_saved_tokens)  # type: ignore[attr-defined]

    if not refs:
        return clean or None

    if for_draft:
        new_draft = (raw_prompt.rstrip() + " " + " ".join(refs)).strip()
        ctx.sessions.set_draft(ctx.cwd, ctx.chat_id, new_draft)
        print(f"  \033[36m+ pinned into draft:\033[0m {' '.join(refs)}")
        return new_draft

    ctx.engine.store.record_diet_savings(ctx.sessions.state, "slice_saved_tokens", est_save)
    return (
        f"{clean} {' '.join(refs)}\n"
        "[PINNED SCOPE: Focus on attached slices first; skip broad repo search unless needed.]"
    ).strip()


def pick_and_switch_session(ctx: CommandContext) -> None:
    """Cross-project session switcher (^O / /switch / /c)."""
    cur_skey = session_key(ctx.cwd, ctx.chat_id)
    summaries = ctx.sessions.list_all_sessions(ctx.cwd, ctx.runtime.active_statuses())
    items: list[tuple[str, str]] = [("__NEW__", f"  + New chat in {ctx.cwd.name}")]
    by_key: dict[str, object] = {}
    for s in summaries:
        by_key[s.session_key] = s
        mark = "▸" if s.session_key == cur_skey else " "
        badge = {
            "working": "\033[36m● working\033[0m",
            "unread": "\033[32m◆ unread \033[0m",
            "error": "\033[31m✕ error  \033[0m",
            "ready": "\033[2m○ ready  \033[0m",
        }[s.status]
        ag = s.config.agent or "auto"
        ms = _short_model_name(s.config.model)
        ag_lbl = f"{ag}·{ms}" if ms else ag
        q_lbl = f" · \033[33mq:{s.queued_count}\033[0m" if s.queued_count else ""
        items.append(
            (
                s.session_key,
                f"{mark} {badge}  {s.project_dir.name}/{s.title[:26]:<26}  \033[2m{ag_lbl} [{s.config.mode}] · {s.turns}t\033[0m{q_lbl}",
            )
        )

    picked, pressed = _fzf_pick(
        "switch session [Enter open · ^X archive]",
        items,
        expect_keys=("ctrl-x",),
    )
    if not picked:
        return
    if picked == "__NEW__":
        ctx.chat_id = ctx.engine.store.create_chat(ctx.cwd, ctx.sessions.state)
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return

    sel = by_key.get(picked)
    if sel is None:
        return
    if pressed == "ctrl-x":
        if ctx.runtime.is_running(sel.session_key):  # type: ignore[attr-defined]
            print("\033[33m  cannot archive a working session — stop it first with ^C\033[0m")
            return
        old_t = ctx.engine.store.get_chat_title(sel.project_dir, sel.chat_id)  # type: ignore[attr-defined]
        next_cid = ctx.engine.store.archive_chat(sel.project_dir, sel.chat_id, ctx.sessions.state)  # type: ignore[attr-defined]
        print(f"\033[33m  archived ▸ {old_t}  (/unarchive to restore)\033[0m")
        if sel.session_key == cur_skey:  # type: ignore[attr-defined]
            ctx.chat_id = next_cid
            ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return

    target_proj = sel.project_dir  # type: ignore[attr-defined]
    target_cid = sel.chat_id  # type: ignore[attr-defined]
    if target_proj != ctx.cwd:
        os.chdir(target_proj)
        ctx.cwd = target_proj
        ctx.engine.store.record_project_visit(target_proj, ctx.sessions.state)
    ctx.chat_id = target_cid
    ctx.engine.store.set_active_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
    _invalidate_toolbar_cache()
    ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)


async def pick_archived_chat_async(ctx: CommandContext) -> None:
    """Browse archived chats in current project: restore, pull context, or read log."""
    store = ctx.engine.store
    arch = store.list_archived_chats(ctx.cwd)
    if not arch:
        print("\033[38;5;245m  no archived chats in this project\033[0m")
        return
    items = [
        (c.chat_id, f"  {c.title[:36]:<36}  \033[38;5;245m{c.turns}t · {c.last_agent or '—'} · {c.chat_id}\033[0m")
        for c in arch
    ]
    cid, _ = await inline_select_async(f"archived chats ({len(arch)})", items)
    if not cid:
        return
    title = store.get_chat_title(ctx.cwd, cid)
    act, _ = await inline_select_async(
        f"archived · {title[:32]}",
        [
            ("pull", "Pull context into current chat (keep archived)"),
            ("restore", "Restore & switch to this chat"),
            ("log", "Read last 5 turns here (read-only)"),
        ],
    )
    if not act:
        return
    if act == "restore":
        store.unarchive_chat(ctx.cwd, cid, ctx.sessions.state)
        ctx.chat_id = cid
        _invalidate_toolbar_cache()
        print(f"\033[38;5;114m  ✓ restored ▸ {title}\033[0m")
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return
    if act == "pull":
        pkt = store.export_chat_context(ctx.cwd, cid)
        turn_n = len(store.load_turns(ctx.cwd, chat_id=ctx.chat_id))
        store.append_ledger_events(
            ctx.cwd,
            [StateEvent(turn_n, "fact", f"archived:{cid}", pkt[:180], "user")],
            chat_id=ctx.chat_id,
        )
        print(f"\033[38;5;114m  ✓ pulled context from archived `{title}` into current chat ledger\033[0m")
        return
    if act == "log":
        turns = store.load_turns(ctx.cwd, chat_id=cid, limit=5)
        for n, t in enumerate(turns, 1):
            print(f"\n\033[38;5;245m── archived {title[:24]} · turn {n}/{len(turns)} · {t.agent} ──\033[0m")
            print(f"\033[38;5;81m❯\033[0m \033[1m{t.prompt.strip()}\033[0m")
            print(render_markdown_ansi(t.response.strip() or "_(no response)_"))


def pick_project(ctx: CommandContext) -> None:
    projects = ctx.engine.store.discover_projects(ctx.sessions.state)
    items: list[tuple[str, str]] = [("__BROWSE__", "+ Browse folders...")]
    items.extend((str(p), ("▸ " if p == ctx.cwd else "  ") + p.name) for p in projects)
    picked, _ = _fzf_pick("project", items)
    if picked == "__BROWSE__":
        chosen = _browse_folders(ctx.cwd)
        picked = str(chosen) if chosen is not None else None
    if picked and Path(picked).is_dir():
        target = Path(picked).resolve()
        os.chdir(target)
        ctx.cwd = target
        ctx.engine.store.record_project_visit(target, ctx.sessions.state)
        ctx.chat_id = ctx.engine.store.get_active_chat(target, ctx.sessions.state)
        _invalidate_toolbar_cache()
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)


def _run_inline_shell(cmd_str: str, cwd: Path) -> None:
    if not cmd_str:
        return
    print(f"\n  \033[38;5;245m$ {cmd_str}\033[0m")
    try:
        proc = subprocess.run(cmd_str, cwd=str(cwd), shell=True)
        if proc.returncode != 0:
            print(f"\033[33m  exit={proc.returncode}\033[0m")
    except KeyboardInterrupt:
        print("\n\033[33m  ✕ cancelled shell command\033[0m")


def _run_subshell(cwd: Path) -> None:
    shell = os.environ.get("SHELL") or "/bin/zsh"
    env = dict(os.environ, WAKEUP_SUBSHELL="1")
    print(f"\033[2m  subshell: {shell} in {cwd}  (type `exit` or press Ctrl+D to return)\033[0m")
    try:
        subprocess.run([shell, "-i"], cwd=str(cwd), env=env)
    except KeyboardInterrupt:
        pass
    print("\033[2m  back in wakeup\033[0m")


def dispatch_command(line: str, ctx: CommandContext) -> CommandResult:
    """Handle slash commands and `!` shell escapes. Returns CommandResult(handled=False) for normal prompts."""
    store = ctx.engine.store
    cfg = ctx.sessions.get_config(ctx.cwd, ctx.chat_id)

    if line in ("!", "/sh", "/shell"):
        _run_subshell(ctx.cwd)
        return CommandResult()

    if line.startswith("!"):
        bang = line[1:].strip()
        if bang == "cd" or bang.startswith("cd "):
            target = Path(bang[2:].strip() or "~").expanduser()
            target = target if target.is_absolute() else ctx.cwd / target
            if target.is_dir():
                os.chdir(target.resolve())
                ctx.cwd = Path.cwd().resolve()
                print(f"\033[2m  cwd: {ctx.cwd}\033[0m")
            else:
                print(f"\033[31m  not a directory: {target}\033[0m")
            return CommandResult()
        _run_inline_shell(bang, ctx.cwd)
        return CommandResult()

    if line in ("/q", "/quit", "/exit", "exit", "quit"):
        wc = ctx.runtime.working_count()
        if wc > 0 and not ctx.confirm_exit:
            ctx.confirm_exit = True
            print(f"\033[33m  {wc} session(s) still working — type /quit or press ^D again to stop & exit\033[0m")
            return CommandResult()
        ctx.runtime.cancel_all()
        return CommandResult(exit_code=0)

    if line in ("/clear", "/cls", "clear", "cls"):
        print("\033[2J\033[H", end="", flush=True)
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return CommandResult()

    if line.startswith("/cd "):
        target = Path(line[4:].strip()).expanduser()
        if target.is_dir():
            resolved = store.add_project(target, ctx.sessions.state)
            os.chdir(resolved)
            ctx.cwd = resolved
            ctx.chat_id = store.get_active_chat(resolved, ctx.sessions.state)
            _invalidate_toolbar_cache()
            ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        else:
            print(f"\033[31m  not a directory: {target}\033[0m")
        return CommandResult()

    if line in ("/p", "/project"):
        pick_project(ctx)
        return CommandResult()

    if line.startswith("/p ") or line.startswith("/project "):
        arg = line.split(maxsplit=1)[1].strip()
        if arg == "add" or arg.startswith("add "):
            raw_p = arg[3:].strip()
            target_p = Path(raw_p).expanduser() if raw_p else ctx.cwd
            try:
                added = store.add_project(target_p, ctx.sessions.state)
                os.chdir(added)
                ctx.cwd = added
                ctx.chat_id = store.get_active_chat(added, ctx.sessions.state)
                print(f"\033[36m  + added project ▸ {added.name} ({_short_cwd_for(added)})\033[0m")
                ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
            except FileNotFoundError as exc:
                print(f"\033[31m  {exc}\033[0m")
            return CommandResult()
        if arg.startswith("rm ") or arg.startswith("remove "):
            q = arg.split(maxsplit=1)[1].strip()
            removed = store.remove_project(q, ctx.sessions.state)
            print(f"\033[33m  - removed project ▸ {removed.name}\033[0m" if removed else "\033[31m  project not found in list\033[0m")
            return CommandResult()
        target = store.resolve_project(arg, ctx.sessions.state)
        if target:
            os.chdir(target)
            ctx.cwd = target
            store.record_project_visit(target, ctx.sessions.state)
            ctx.chat_id = store.get_active_chat(target, ctx.sessions.state)
            _invalidate_toolbar_cache()
            ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        else:
            print("\033[31m  project not found (use `/p add <path>` to add one)\033[0m")
        return CommandResult()

    if line in ("/c", "/chats", "/switch"):
        pick_and_switch_session(ctx)
        return CommandResult()

    if line == "/archive":
        if ctx.runtime.is_running(session_key(ctx.cwd, ctx.chat_id)):
            print("\033[33m  cannot archive while this session is working — stop it first with ^C\033[0m")
            return CommandResult()
        old_t = store.get_chat_title(ctx.cwd, ctx.chat_id)
        ctx.chat_id = store.archive_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
        print(f"\033[33m  archived ▸ {old_t}  (/unarchive to restore)\033[0m")
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return CommandResult()

    if line == "/archived":
        arch = store.list_archived_chats(ctx.cwd)
        if not arch:
            print("\033[38;5;245m  no archived chats in this project\033[0m")
        else:
            for c in arch:
                print(f"  \033[38;5;245m○\033[0m {c.title[:40]:<40}  \033[38;5;245m{c.turns}t · {c.chat_id}\033[0m")
        return CommandResult()

    if line == "/recall" or line.startswith("/recall "):
        q = line[7:].strip()
        arch = store.list_archived_chats(ctx.cwd)
        if not arch:
            print("\033[38;5;245m  no archived chats to recall in this project\033[0m")
            return CommandResult()
        target = next(
            (c for c in arch if q and (q.lower() in c.chat_id.lower() or q.lower() in c.title.lower())),
            arch[0],
        )
        pkt = store.export_chat_context(ctx.cwd, target.chat_id)
        turn_n = len(store.load_turns(ctx.cwd, chat_id=ctx.chat_id))
        store.append_ledger_events(
            ctx.cwd,
            [StateEvent(turn_n, "fact", f"archived:{target.chat_id}", pkt[:180], "user")],
            chat_id=ctx.chat_id,
        )
        print(f"\033[38;5;114m  ✓ recalled `{target.title}` ({target.chat_id}) into current chat\033[0m")
        return CommandResult()

    if line == "/unarchive":
        restored = store.unarchive_last_chat(ctx.cwd, ctx.sessions.state)
        if restored:
            ctx.chat_id = restored
            print(f"\033[36m  restored ▸ {store.get_chat_title(ctx.cwd, ctx.chat_id)}\033[0m")
            ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        else:
            print("\033[2m  no archived chats in this project\033[0m")
        return CommandResult()

    if line.startswith("/queue") or line == "/qu" or line.startswith("/qu "):
        parts = line.split(maxsplit=2)
        sub = parts[1].lower() if len(parts) > 1 else ""
        q = ctx.sessions.list_queue(ctx.cwd, ctx.chat_id)
        if not sub:
            if not q:
                tot = ctx.sessions.total_queued_count()
                extra = f" ({tot} in other sessions)" if tot else ""
                print(f"\033[2m  queue is empty{extra}\033[0m")
            else:
                for idx_q, item in enumerate(q, 1):
                    prev = item.prompt.splitlines()[0][:64]
                    print(f"  \033[33m[{idx_q}]\033[0m {prev} \033[2m({item.mode})\033[0m")
        elif sub == "run":
            if ctx.runtime.drain_next_queued(ctx.cwd, ctx.chat_id):
                print("\033[36m  ▸ started next queued message\033[0m")
            else:
                print("\033[2m  nothing to run (queue empty or session already working)\033[0m")
        elif sub == "clear":
            n = ctx.sessions.clear_queue(ctx.cwd, ctx.chat_id)
            _invalidate_toolbar_cache()
            print(f"\033[36m  cleared {n} queued message(s)\033[0m")
        elif sub in ("rm", "del", "remove") and len(parts) > 2 and parts[2].isdigit():
            removed = ctx.sessions.remove_queued(ctx.cwd, ctx.chat_id, int(parts[2]))
            _invalidate_toolbar_cache()
            if removed:
                print(f"\033[36m  removed [{parts[2]}]:\033[0m {removed.prompt[:48]}")
            else:
                print(f"\033[33m  invalid index {parts[2]} (1..{len(q)})\033[0m")
        else:
            print("\033[2m  usage: /queue | /queue run | /queue rm <N> | /queue clear\033[0m")
        return CommandResult()

    if line in ("/reload", "/restart"):
        if ctx.runtime.working_count() > 0:
            ctx.runtime.cancel_all()
        print("\033[36m  reloading wakeup...\033[0m")
        os.execv(sys.executable, [sys.executable, *sys.argv])

    if line in ("/new", "/reset") or line.startswith("/new "):
        title = line[4:].strip() or None if line.startswith("/new ") else None
        ctx.dismissed_rot_chats.discard(session_key(ctx.cwd, ctx.chat_id))
        ctx.chat_id = store.create_chat(ctx.cwd, ctx.sessions.state, title=title)
        _invalidate_toolbar_cache()
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print)
        return CommandResult()

    if line in ("/handoff", "/compact"):
        if not store.load_turns(ctx.cwd, chat_id=ctx.chat_id):
            print("\033[38;5;245m  nothing to handoff yet\033[0m")
            return CommandResult()
        ctx.dismissed_rot_chats.discard(session_key(ctx.cwd, ctx.chat_id))
        print("\033[38;5;245m  · running handoff [ollama]...\033[0m")
        pkt = ctx.engine.run_handoff(ctx.cwd, ctx.chat_id, ctx.sessions.state, use_ollama=True)
        ctx.chat_id = pkt.new_chat_id
        _invalidate_toolbar_cache()
        ctx.view.enter_session(ctx.cwd, ctx.chat_id, print, show_recap=False)
        src = "local Ollama (0 quota)" if pkt.used_ollama else "deterministic"
        print(f"\033[38;5;114m  ✓ Clean handoff via {src}: ~{pkt.tokens_before // 1000}k -> ~{pkt.tokens_after} tok\033[0m\n")
        print(render_markdown_ansi(pkt.summary))
        return CommandResult()

    if line.startswith("/rename "):
        new_t = line[8:].strip()
        if new_t:
            store.rename_chat(ctx.cwd, ctx.chat_id, new_t)
            _invalidate_toolbar_cache()
            print(f"\033[36m  renamed ▸ {new_t}\033[0m")
        return CommandResult()

    if line == "/state" or line.startswith("/state "):
        rest = line[6:].strip()
        turn_n = len(store.load_turns(ctx.cwd, chat_id=ctx.chat_id))
        if rest.startswith("+rule ") or rest.startswith("+constraint "):
            val = rest.split(maxsplit=1)[1].strip()
            if val:
                store.append_ledger_events(ctx.cwd, [StateEvent(turn_n, "constraint", val[:32], val, "user")], chat_id=ctx.chat_id)
                print(f"\033[32m  + constraint saved:\033[0m {val}")
        elif rest.startswith("+dec ") or rest.startswith("+decision "):
            val = rest.split(maxsplit=1)[1].strip()
            if val:
                store.append_ledger_events(ctx.cwd, [StateEvent(turn_n, "decision", val[:32], val, "user")], chat_id=ctx.chat_id)
                print(f"\033[32m  + decision saved:\033[0m {val}")
        elif rest.startswith("+task "):
            val = rest[6:].strip()
            if val:
                key = f"t{len(store.get_session_state(ctx.cwd, chat_id=ctx.chat_id).open_tasks) + 1}"
                store.append_ledger_events(ctx.cwd, [StateEvent(turn_n, "task_open", key, val, "user")], chat_id=ctx.chat_id)
                print(f"\033[32m  + open task [{key}]:\033[0m {val}")
        elif rest.startswith("done "):
            key = rest[5:].strip()
            if key:
                store.append_ledger_events(ctx.cwd, [StateEvent(turn_n, "task_done", key, "", "user")], chat_id=ctx.chat_id)
                print(f"\033[32m  ✓ marked done:\033[0m {key}")
        else:
            st = store.get_session_state(ctx.cwd, chat_id=ctx.chat_id)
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
        return CommandResult()

    if line.startswith("/verify "):
        q = line[8:].strip()
        if not q:
            print("\033[33m  usage: /verify <question>\033[0m")
            return CommandResult()
        try:
            print("\033[2m  · running ollama SLSC k=3 verify...\033[0m")
            best, ep_lbl, ep_note, _ = ctx.engine.execute_slsc_verify(q, ctx.cwd, k=3)
            if ep_lbl == "verified":
                print(f"  \033[32m✓ SLSC verified\033[0m \033[2m({ep_note} · 0 cloud quota)\033[0m")
            else:
                print(f"  \033[33m⚠ SLSC low confidence\033[0m \033[2m({ep_note} · recommend cloud agent)\033[0m")
            ctx.console.print(Markdown(best))
        except Exception as exc:
            print(f"\033[31m  verify failed: {exc}\033[0m")
        return CommandResult()

    if line == "/diff":
        turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
        diff_txt = turns[-1].diff if (turns and turns[-1].diff.strip()) else ""
        if not diff_txt and (ctx.cwd / ".git").exists():
            proc = subprocess.run(["git", "diff"], cwd=str(ctx.cwd), capture_output=True, text=True, check=False)
            diff_txt = proc.stdout.strip()
        if diff_txt:
            _print_color_diff(diff_txt)
        else:
            print("\033[2m  no diff in last turn or working tree\033[0m")
        return CommandResult()

    if line == "/review":
        if not (ctx.cwd / ".git").exists():
            print("\033[33m  /review requires a git repository\033[0m")
            return CommandResult()
        proc = subprocess.run(["git", "diff", "HEAD"], cwd=str(ctx.cwd), capture_output=True, text=True, check=False)
        diff_txt = proc.stdout.strip()
        if not diff_txt:
            print("\033[2m  no changes to review\033[0m")
            return CommandResult()
        review_prompt = (
            "Review this git diff concisely for bugs, edge cases, and regressions. "
            "Bullet points only, max 150 words.\n\n```diff\n"
            + diff_txt[:12000]
            + "\n```"
        )
        return CommandResult(handled=True, inline_prompt=review_prompt)

    if line == "/commit":
        if not (ctx.cwd / ".git").exists():
            print("\033[33m  /commit requires a git repository\033[0m")
            return CommandResult()
        proc = subprocess.run(["git", "diff", "--staged"], cwd=str(ctx.cwd), capture_output=True, text=True, check=False)
        staged = proc.stdout.strip()
        if not staged:
            print("\033[2m  nothing staged (use `!git add ...` first)\033[0m")
            return CommandResult()
        if not shutil.which("ollama"):
            print("\033[33m  ollama not found on PATH\033[0m")
            return CommandResult()
        msg_prompt = (
            "Write a single-line conventional git commit message (max 72 chars, no quotes, no preamble) "
            "for this staged diff:\n\n" + staged[:8000]
        )
        try:
            print("\033[2m  · drafting commit [ollama]...\033[0m")
            draft = subprocess.run(
                ["ollama", "run", ctx.engine.cfg.local_model, msg_prompt],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=30.0,
                check=False,
            )
            commit_msg = (draft.stdout.strip().splitlines()[0] if draft.stdout.strip() else "").strip("`\"' ")
            if not commit_msg:
                print("\033[33m  could not draft commit message\033[0m")
                return CommandResult()
            print(f"  \033[36mcommit:\033[0m {commit_msg}")
            if input("  Commit with this message? [y/N] ").strip().lower() == "y":
                res = subprocess.run(["git", "commit", "-m", commit_msg], cwd=str(ctx.cwd), capture_output=True, text=True, check=False)
                print("\033[32m  ✓ committed\033[0m" if res.returncode == 0 else f"\033[31m  commit failed: {res.stderr.strip()}\033[0m")
            else:
                print("\033[2m  commit cancelled\033[0m")
        except KeyboardInterrupt:
            print("\n\033[33m  ✕ cancelled commit\033[0m")
        except Exception as exc:
            print(f"\033[31m  commit failed: {exc}\033[0m")
        return CommandResult()

    if line == "/undo":
        if not (ctx.cwd / ".git").exists():
            print("\033[33m  /undo requires a git repository\033[0m")
            return CommandResult()
        turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
        diff_txt = turns[-1].diff if (turns and turns[-1].diff.strip()) else ""
        ok, msg = undo_patch(ctx.cwd, diff_txt)
        if not ok:
            print(f"\033[33m  cannot undo: {msg}\033[0m")
            return CommandResult()
        _print_color_diff(diff_txt)
        if input("  Revert exactly these changes? [y/N] ").strip().lower() != "y":
            print("\033[2m  undo cancelled\033[0m")
            return CommandResult()
        ok, msg = undo_patch(ctx.cwd, diff_txt, apply=True)
        print("\033[33m  ↺ reverted last turn\033[0m" if ok else f"\033[31m  undo failed: {msg}\033[0m")
        return CommandResult()

    if line == "/bg" or line.startswith("/bg "):
        bg_prompt = line[3:].strip()
        if not bg_prompt:
            statuses = ctx.runtime.active_statuses()
            if not statuses:
                print("\033[2m  no active background runs (/bg <prompt> to start one)\033[0m")
            else:
                for skey, (st, det) in statuses.items():
                    print(f"  \033[36m●\033[0m {skey} [{st}] {det}")
            return CommandResult()
        ctx.runtime.submit(ctx.cwd, ctx.chat_id, bg_prompt, config=cfg, use_worktree=True)
        print("\033[36m  ▸ started in background worktree\033[0m")
        return CommandResult()

    if line == "/trim":
        turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
        if not turns:
            print("\033[2m  nothing to trim yet\033[0m")
            return CommandResult()
        before_t, after_t = ctx.engine.trim_chat(ctx.cwd, ctx.chat_id, ctx.sessions.state)
        ctx.dismissed_rot_chats.discard(session_key(ctx.cwd, ctx.chat_id))
        _invalidate_toolbar_cache()
        print(f"\033[32m  ✓ trimmed in-place: ~{before_t // 1000}k -> ~{after_t} tok (same chat kept)\033[0m")
        return CommandResult()

    if line == "/rewind" or line.startswith("/rewind "):
        arg = line[7:].strip()
        n_pop = int(arg) if arg.isdigit() and int(arg) > 0 else 1
        popped = store.pop_turns(ctx.cwd, count=n_pop, chat_id=ctx.chat_id)
        if not popped:
            print("\033[2m  no turns to rewind\033[0m")
            return CommandResult()
        skey = session_key(ctx.cwd, ctx.chat_id)
        ctx.dismissed_rot_chats.discard(skey)
        ctx.engine.warm_pool.close_session(skey)
        store.clear_conversation_ids_for_chat(ctx.cwd, ctx.sessions.state, chat_id=ctx.chat_id)
        _invalidate_toolbar_cache()
        print(f"\033[33m  ↺ rewound {len(popped)} turn(s) & cleared upstream memory\033[0m")
        diffs = [t.diff for t in popped if t.diff.strip()]
        if diffs and (ctx.cwd / ".git").exists():
            if input("  Revert file changes from rewound turn(s)? [y/N] ").strip().lower() == "y":
                for d_txt in reversed(diffs):
                    undo_patch(ctx.cwd, d_txt, apply=True)
                print("\033[32m  ✓ reverted file changes\033[0m")
        return CommandResult()

    if line == "/health":
        turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
        h = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
        col = {"ok": "green", "drifting": "yellow", "rot": "red"}[h.level]
        pfx = "" if h.tokens_exact else "~"
        used_pct = min(100, int((h.last_tokens / max(1, h.token_cap)) * 100))
        rw_s = f" (+{h.burn_per_turn // 1000}k/turn · ~{h.est_turns_left}t left)" if h.est_turns_left is not None else ""
        ca_s = f"\nKV Cache: [bold]{h.cache_hit_pct}%[/bold] cached on last turn" if h.cache_hit_pct > 0 else ""
        thr_s = f" · thrashing [red]{h.thrash_file} ×{h.thrash_count}[/red]" if h.thrash_count >= 3 else ""
        rx_s = f"\nPrescription: [bold]{h.prescription}[/bold]" if h.prescription else ""
        body = (
            f"[bold {col}]Vitality: ♥ {h.score}% ({h.syndrome.upper()})[/bold {col}]  [dim]({h.reason})[/dim]\n"
            f"Window: [bold]{pfx}{h.last_tokens:,}[/bold] / {h.token_cap:,} ({used_pct}%){rw_s}\n"
            f"Signal vs Noise: [bold]{h.signal_pct}%[/bold] dialogue/code"
            f"{ca_s}\n"
            f"Stability: [bold]{h.corrections}[/bold] corrections · [bold]{h.verifier_flags}[/bold] flags{thr_s}"
            f"{rx_s}"
        )
        ctx.console.print(Panel(body, title="Chat Health (5-Signal)", border_style=col, expand=False))
        return CommandResult()

    if line == "/log" or line.startswith("/log "):
        arg = line[4:].strip().lower()
        all_turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
        if not all_turns:
            print("\033[2m  this chat has no turns yet (/switch to open another)\033[0m")
            return CommandResult()
        count = len(all_turns) if arg == "all" else (int(arg) if arg.isdigit() and int(arg) > 0 else 5)
        first = max(0, len(all_turns) - count) + 1
        for n, t in enumerate(all_turns[first - 1 :], start=first):
            print(f"\n\033[90m── turn {n}/{len(all_turns)} · {t.agent} · {t.verdict} ──\033[0m")
            print(f"\033[1;36m>\033[0m \033[1m{t.prompt.strip()}\033[0m")
            print(render_markdown_ansi(t.response.strip() or "_(no response)_"))
        return CommandResult()

    if line in ("/h", "/history"):
        for e in read_entries(ctx.engine.cfg.runlog_file)[-10:]:
            ic = "\033[32m✓\033[0m" if e.verdict == "verified" else ("\033[33m◐\033[0m" if e.verdict == "low" else "\033[31m✕\033[0m")
            print(f"  {ic} {e.task_id:<24} {e.agent:<11} {e.seconds:>5.1f}s  \033[2m{e.timestamp}\033[0m")
        return CommandResult()

    if line.startswith("/quota "):
        parts = line.split()
        if len(parts) >= 3 and parts[1] == "credits":
            try:
                c_val = int(parts[2])
                store.write_credits(c_val)
                print(f"\033[36m  saved AI credits: {c_val}\033[0m")
            except ValueError:
                print("\033[31m  invalid credit number\033[0m")
        elif len(parts) >= 3 and parts[1] in ("agy-claude", "agy-gemini", "agy-orch"):
            lane = "agy-gemini" if parts[1] == "agy-orch" else parts[1]
            try:
                d7 = int(parts[2].rstrip("%"))
                h5 = int(parts[3].rstrip("%")) if len(parts) >= 4 else None
                store.write_agy_limit(lane, d7, h5)
                print(f"\033[36m  saved {lane}: 7d {d7}%" + (f" · 5h {h5}%" if h5 is not None else "") + "\033[0m")
            except ValueError:
                print("\033[31m  invalid percentage\033[0m")
        else:
            print("\033[33m  usage: /quota <agy-claude|agy-gemini|agy-orch> <7d%> [5h%]  or  /quota credits <amount>\033[0m")
        return CommandResult()

    if line == "/status":
        for r in ctx.engine.probe_runtimes():
            dot = "\033[32m●\033[0m" if (r.available and r.healthy) else ("\033[33m◐\033[0m" if r.available else "\033[2m○\033[0m")
            print(f"  {dot} {r.name:<11} \033[2m{r.note}\033[0m")
        wc = ctx.runtime.working_count()
        uc = ctx.sessions.unread_count()
        qc = len(ctx.sessions.list_queue(ctx.cwd, ctx.chat_id))
        if wc or uc or qc:
            print(f"  \033[2msessions: {wc} working · {uc} unread · {qc} queued here\033[0m")
        return CommandResult()

    if line in ("/retry", "/r"):
        turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
        if not turns:
            print("\033[2m  nothing to retry yet\033[0m")
            return CommandResult()
        return CommandResult(handled=True, inline_prompt=turns[-1].prompt)

    if line.startswith("/race "):
        parts = line.split(maxsplit=2)
        if len(parts) < 3:
            print("\033[33m  usage: /race <agent1,agent2> <prompt>\033[0m")
            return CommandResult()
        agents = [a.strip() for a in parts[1].split(",") if a.strip()]
        race_prompt = parts[2].strip()
        if len(agents) < 2 or not race_prompt:
            print("\033[33m  /race requires at least 2 agents, e.g. /race agy-claude,agy-orch <prompt>\033[0m")
            return CommandResult()
        print(f"\033[2m  · racing {', '.join(agents)} on isolated worktrees...\033[0m")
        ctx.runtime.submit_race(ctx.cwd, ctx.chat_id, agents, race_prompt)
        return CommandResult()

    if line == "/steps":
        skey = session_key(ctx.cwd, ctx.chat_id)
        entry = ctx.view.last_steps.get(skey)
        if not entry:
            print("\033[2m  no recorded steps for this session yet\033[0m")
            return CommandResult()
        el_tot, steps = entry
        print(f"\n  \033[1m▾ Worked for {el_tot:.1f}s · {len(steps)} step(s)\033[0m")
        for st in steps:
            phrase = format_step_phrase(st.verb, st.summary, False)
            print(f"    \033[36m{phrase}\033[0m  \033[2m({st.elapsed:.1f}s)\033[0m")
            if st.raw_detail and st.raw_detail != st.summary:
                print(f"      \033[2m{st.raw_detail}\033[0m")
        return CommandResult()

    if line == "/apply":
        wt_info = ctx.sessions.get_last_worktree(ctx.cwd, ctx.chat_id)
        if wt_info is None:
            print("\033[2m  no pending worktree diff to apply for this session\033[0m")
            return CommandResult()
        wt_path, wt_branch, wt_diff = wt_info
        nf, ins, dels = diff_stats(wt_diff)
        print(f"  \033[36mworktree {wt_branch}:\033[0m {nf} file(s) \033[32m+{ins}\033[0m \033[31m-{dels}\033[0m")
        _print_color_diff(wt_diff[:4000])
        if input("  Apply this patch to working tree? [y/N] ").strip().lower() == "y":
            proc = subprocess.run(
                ["git", "apply", "--whitespace=nowarn", "-"],
                cwd=str(ctx.cwd),
                input=wt_diff,
                capture_output=True,
                text=True,
                check=False,
            )
            if proc.returncode == 0:
                ctx.sessions.clear_last_worktree(ctx.cwd, ctx.chat_id)
                print("\033[32m  ✓ applied worktree changes\033[0m")
            else:
                print(f"\033[31m  apply failed: {proc.stderr.strip()}\033[0m")
        else:
            print("\033[2m  apply cancelled\033[0m")
        return CommandResult()

    if line == "/assist" or line.startswith("/assist "):
        arg = line[7:].strip().lower()
        if arg in ("on", "1", "true"):
            ctx.sessions.state.assist_mode = True
        elif arg in ("off", "0", "false"):
            ctx.sessions.state.assist_mode = False
        else:
            ctx.sessions.state.assist_mode = not ctx.sessions.state.assist_mode
        store.save_state(ctx.sessions.state)
        print(f"\033[36m  assist ▸ {'on' if ctx.sessions.state.assist_mode else 'off'}\033[0m")
        return CommandResult()

    if line == "/lean" or line.startswith("/lean "):
        arg = line[5:].strip().lower()
        if arg in ("on", "1", "true"):
            ctx.sessions.state.lean_mode = True
        elif arg in ("off", "0", "false"):
            ctx.sessions.state.lean_mode = False
        else:
            ctx.sessions.state.lean_mode = not ctx.sessions.state.lean_mode
        store.save_state(ctx.sessions.state)
        print(f"\033[36m  lean ▸ {'on' if ctx.sessions.state.lean_mode else 'off'} (--disable-slash-commands)\033[0m")
        return CommandResult()

    if line == "/diet":
        print(format_diet_report(ctx.sessions.state.diet_stats))
        return CommandResult()

    if line == "/agent" or line.startswith("/agent ") or line.startswith("/a "):
        parts = line.split(maxsplit=1)
        if len(parts) < 2:
            pick_agent_or_setting(ctx)
            return CommandResult()
        choice = parts[1].strip().lower()
        if choice == "auto":
            new_ag = None
        else:
            try:
                new_ag = ctx.engine.choose_agent(preferred=choice).agent
            except Exception as exc:
                print(f"\033[31m  {exc}\033[0m")
                return CommandResult()
        ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(new_ag, cfg.model, cfg.mode, cfg.effort))
        _invalidate_toolbar_cache()
        print(f"\033[36m  route ▸ {new_ag or 'auto (triage: on)'}\033[0m")
        return CommandResult()

    if line == "/model" or line.startswith("/model "):
        parts = line.split(maxsplit=1)
        if len(parts) < 2:
            picked_m = _pick_model(cfg.agent, cfg.model, ctx.sessions)
            if picked_m is None:
                return CommandResult()
            new_m = None if picked_m in ("default", "none", "auto") else picked_m
        else:
            val = parts[1].strip()
            new_m = None if val in ("default", "none", "auto") else val
            _remember_model(ctx.sessions, cfg.agent, new_m)
        ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, new_m, cfg.mode, cfg.effort))
        _invalidate_toolbar_cache()
        print(f"\033[36m  model ▸ {new_m or 'default'}\033[0m")
        return CommandResult()

    if line == "/mode" or line.startswith("/mode "):
        parts = line.split(maxsplit=1)
        valid_modes = {m for m, _ in AGENT_MODES}
        if len(parts) < 2:
            picked_md = _pick_mode(cfg.mode)
            if not picked_md:
                return CommandResult()
            new_md = picked_md
        else:
            val = parts[1].strip().lower()
            if val not in valid_modes:
                print(f"\033[33m  unknown mode `{val}` (choose: {', '.join(MODE_ORDER)})\033[0m")
                return CommandResult()
            new_md = val
        ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, cfg.model, new_md, cfg.effort))
        _invalidate_toolbar_cache()
        ro = " (read-only enforced)" if new_md != "build" else " (read/write)"
        print(f"\033[36m  mode ▸ {new_md}\033[0m\033[2m{ro}\033[0m")
        return CommandResult()

    for m_cand in MODE_ORDER:
        if line == f"/{m_cand}" or line.startswith(f"/{m_cand} "):
            inline_rest = line[len(m_cand) + 1 :].strip()
            ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, cfg.model, m_cand, cfg.effort))
            _invalidate_toolbar_cache()
            ro = " (read-only enforced)" if m_cand != "build" else " (read/write)"
            print(f"\033[36m  mode ▸ {m_cand}\033[0m\033[2m{ro}\033[0m")
            return CommandResult(handled=True, inline_prompt=inline_rest or None)

    if line == "/effort" or line.startswith("/effort "):
        parts = line.split(maxsplit=1)
        if len(parts) < 2:
            picked_ef = _pick_effort(cfg.effort)
            if not picked_ef:
                return CommandResult()
            new_ef = picked_ef
        else:
            val = parts[1].strip().lower()
            if val not in EFFORT_LEVELS:
                print(f"\033[33m  unknown effort `{val}` (choose: {', '.join(EFFORT_LEVELS)})\033[0m")
                return CommandResult()
            new_ef = val
        ctx.sessions.set_config(ctx.cwd, ctx.chat_id, SessionConfig(cfg.agent, cfg.model, cfg.mode, new_ef))
        _invalidate_toolbar_cache()
        print(f"\033[36m  effort ▸ {new_ef}\033[0m")
        return CommandResult()

    if line in ("/help", "/?"):
        print("\033[1mQuotas & Runtimes\033[0m  \033[2m(no ~ = exact API · ~ = estimated from calibration + live tokens)\033[0m")
        print("\033[2m" + ("─" * 78) + "\033[0m")
        agy_raw = store.read_agy_limits()
        for r in ctx.engine.probe_runtimes():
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

        turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
        h = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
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
        print("\033[2m  Hotkeys:     ⇧Tab/^T mode · ^A agent · ^G pin · ^P proj · ^O switch · ^N new · ^X archive · ^R history · ^Z suspend · Alt+Enter newline\033[0m")
        return CommandResult()

    if line == "/doctor":
        turns = store.load_turns(ctx.cwd, chat_id=ctx.chat_id)
        h = ctx.engine.assess_chat_health(turns, lane=cfg.agent)
        if not turns or h.level == "ok":
            print(f"\033[32m  ♥ {h.score}% ({h.syndrome}) · {h.reason}\033[0m")
        else:
            print(f"\033[33m  ♥ {h.score}% ({h.syndrome}) · {h.reason}\033[0m")
            print(f"\033[2m  prescription: {h.prescription}\033[0m")
        return CommandResult()

    if line == "/pin" or line.startswith("/pin "):
        raw_p = line[4:].strip()
        if not raw_p:
            print("\033[2m  usage: /pin <prompt>  (or type @file#Symbol / @file:start-end inline; Tab completes both)\033[0m")
            return CommandResult()
        hits = scout_candidate_targets(raw_p, ctx.cwd)
        if hits:
            top_refs = " ".join(f"@{h.rel_path}:{h.start_line}-{h.end_line}" for h in hits[:3])
            return CommandResult(handled=True, inline_prompt=f"{raw_p} {top_refs}")
        return CommandResult(handled=True, inline_prompt=raw_p)

    return CommandResult(handled=False)
