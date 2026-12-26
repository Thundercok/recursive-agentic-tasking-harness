"""fzf pickers, folder browsing, completion, and model-list helpers."""
from __future__ import annotations

import ast
import re
import shutil
import sys
import subprocess
from pathlib import Path

from rat.commands.table import ALL_COMMANDS, SLASH_COMMANDS
from rat.session import SessionManager
from rat.ui import AGENT_MODES, EFFORT_LEVELS, RUNTIME_MODELS
from rat.style import C_ACCENT, C_MUTED, C_WARN, RESET


def typed_path(raw: str) -> str:
    """A path as typed or dragged into the terminal: 'quoted', "quoted" or with backslash-escaped spaces
    (my\\ project). A name that exists as typed is kept as it is."""
    s = raw.strip()
    if not s or Path(s).expanduser().exists():
        return s
    if len(s) >= 2 and s[0] == s[-1] and s[0] in "'\"":
        return s[1:-1]
    return re.sub(r"\\(.)", r"\1", s) if "\\" in s else s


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
    hint: str = "",
) -> tuple[str | None, str]:
    """Use native `fzf --height 40% --reverse`; returns (selected_key, pressed_key).
    With no terminal (prompts piped in) nothing is drawn or read: the picker read the next piped line or drew
    a prompt into the pipe, so it says how to type the choice instead (`hint`, e.g. "/mode plan")."""
    if not items:
        return None, ""
    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        how = f" · type it instead, e.g. {hint}" if hint else " · give the choice as an argument (/help)"
        print(f"{C_MUTED}  {prompt_label.split(' (')[0]}: this picker needs a terminal{how}{RESET}")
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
        ans = pt_prompt(ANSI(f"{C_ACCENT}{prompt_label} ▸{RESET} "), completer=comp).strip()
        return label_to_key.get(ans), ""
    except (EOFError, KeyboardInterrupt):
        return None, ""


def _browse_items(cur: Path) -> list[tuple[str, str]]:
    """Rows of the folder browser at `cur`: open here, parent, then subfolders (git repos first)."""
    items: list[tuple[str, str]] = [("__SELECT__", f"✓ Open here: {cur.name} ({_short_cwd_for(cur)})")]
    if cur.parent != cur:
        items.append(("__UP__", "  .. (parent folder)"))
    try:
        subdirs = sorted(
            (p for p in cur.iterdir() if p.is_dir() and not p.name.startswith(".")),
            key=lambda p: (0 if (p / ".git").exists() else 1, p.name.lower()),
        )
    except OSError:  # no access, or the folder was removed while browsing
        subdirs = []
    for d in subdirs:
        tag = "● " if (d / ".git").exists() else "  "
        items.append((str(d), f"{tag}{d.name}/"))
    return items


def _browse_step(cur: Path, picked: str | None) -> tuple[Path | None, bool]:
    """One pick in the folder browser: (folder, done). done with None: cancelled."""
    if picked is None:
        return None, True
    if picked == "__SELECT__":
        return cur, True
    if picked == "__UP__":
        return cur.parent, False
    nxt = Path(picked)
    return (nxt if nxt.is_dir() else cur), False


def _browse_folders(start_dir: Path) -> Path | None:
    """Folder browser for code that runs outside the shell's event loop (startup, plain commands)."""
    cur = start_dir.expanduser().resolve()
    while True:
        picked, _ = _fzf_pick(f"browse · {_short_cwd_for(cur)}", _browse_items(cur))
        nxt, done = _browse_step(cur, picked)
        if done:
            return nxt
        cur = nxt  # type: ignore[assignment]


_QUICK_ROOTS = ("Downloads", "Desktop", "Documents", "github")


def _browse_pick_path(start_dir: Path | None = None) -> Path | None:
    """Browse from `~` (or `start_dir`) with fuzzy search at every level; pick a file or a folder.

    Folders open on Enter. `✓ use this folder` picks the folder you are in. Returns None on cancel.
    """
    home = Path.home().resolve()
    cur = (start_dir or home).expanduser().resolve()
    while True:
        items: list[tuple[str, str]] = [("__SELECT__", f"✓ use this folder: {_short_cwd_for(cur)}")]
        if cur.parent != cur:
            items.append(("__UP__", "  .. (parent folder)"))
        try:
            entries = [p for p in cur.iterdir() if not p.name.startswith((".", "$"))]
        except OSError:
            entries = []
        quick = {home / n for n in _QUICK_ROOTS} if cur == home else set()
        entries.sort(key=lambda p: (0 if p in quick else 1, 0 if p.is_dir() else 1, p.name.lower()))
        for p in entries[:800]:
            items.append((str(p), f"  {p.name}/" if p.is_dir() else f"  {p.name}"))
        picked, _ = _fzf_pick(f"point to · {_short_cwd_for(cur)}", items)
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
            continue
        return nxt


def _list_repo_files(cwd: Path, limit: int | None = 200) -> list[str]:
    from rat.project_files import project_files

    files = project_files(cwd)
    return files if limit is None else files[:limit]


_COMPLETION_CAP = 200
_COMPLETION_TTL_S = 3.0
_completion_lists: dict[str, tuple[float, list[str]]] = {}


def _completion_files(cwd: Path) -> list[str]:
    """Every project file, listed once per few seconds: completion runs on each key press."""
    import time

    key = str(cwd)
    hit = _completion_lists.get(key)
    now = time.monotonic()
    if hit and now - hit[0] < _COMPLETION_TTL_S:
        return hit[1]
    files = _list_repo_files(cwd, limit=None)
    _completion_lists[key] = (now, files)
    return files


def _list_python_symbols(py_file: Path) -> list[tuple[str, str]]:
    """Return `(symbol_name, Lstart-end)` pairs for top-level defs/classes and methods."""
    try:
        tree = ast.parse(py_file.read_text(encoding="utf-8", errors="ignore"))
    except (OSError, ValueError, SyntaxError, subprocess.SubprocessError):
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


_ON_OFF = ("on", "off", "status")


def _arg_choices(cmd: str) -> tuple[str, ...]:
    """Words a command takes as its first argument, for completion."""
    from rat.lanes import LANES

    lanes = ("auto", *(ln.name for ln in LANES if ln.pickable))
    return {
        "/mode": tuple(m for m, _ in AGENT_MODES), "/effort": ("auto", *EFFORT_LEVELS), "/agent": lanes, "/a": lanes,
        "/route": lanes, "/race": (), "/dock": ("compact", "full"), "/assist": _ON_OFF,
        "/lean": _ON_OFF, "/diet": ("on", "off", "reset"), "/check": ("run", "last", "off", "yes", "all"),
        "/budget": ("off", "mode", "lane"), "/queue": ("add", "steer", "run", "rm", "clear"),
        "/chats": ("archived", "recall", "unarchive", "list", "new"), "/c": ("archived", "recall", "unarchive", "list", "new"),
        "/fix-chat": ("health", "trim", "rewind", "handoff", "plan"), "/env": ("set", "rm", "edit"),
        "/state": ("+rule", "+dec", "+task", "done"), "/p": ("add", "rm"), "/log": ("all",),
        "/cost": ("backfill", "resets"),
        "/router": ("stats", "order", "shadow", "learned", "fit", "reset"),
        "/ladder": ("big", "small", "off", "top", "ask", "cap", "calls", "forget", "reset"), "/replay": ("prompt", "tools", "diff"),
        "/help": tuple(c[1:] for c, _ in ALL_COMMANDS if " " not in c),
    }.get(cmd, ())


def _build_completer():
    from prompt_toolkit.completion import Completer, Completion

    class _WakeupCompleter(Completer):
        def get_completions(self, document, complete_event):
            text = document.text_before_cursor
            at_ref = document.get_word_before_cursor(WORD=True).startswith("@")
            if text.startswith("/") and " " in text and not at_ref:
                # An argument: offering command names here replaced "/agent cl" with "/agent" on Tab
                head, _, arg = text.partition(" ")
                if " " in arg.strip():
                    return
                for val in _arg_choices(head.lower()):
                    if val.startswith(arg.lower()) and val != arg:
                        yield Completion(val, start_position=-len(arg))
                return
            if text.startswith("/") and not at_ref:  # "/plan fix @lo" still completes the file
                from rat.picker import fuzzy_match_score

                from rat.commands.table import DEFAULT_HELP

                low = text.lower()
                scored: list[tuple[int, int, str, str]] = []
                first = {c: i for i, (c, _) in enumerate(DEFAULT_HELP)}  # the ten everyday commands lead the list
                pool = SLASH_COMMANDS if low == "/" else ALL_COMMANDS
                for idx, (cmd, desc) in enumerate(pool):
                    idx = first.get(cmd, len(first) + idx)
                    if cmd.startswith(low):
                        scored.append((-30_000, idx, cmd, desc))
                    else:
                        sc = fuzzy_match_score(low, f"{cmd} {desc}")
                        if sc is not None and (low[1:] in cmd or len(low) >= 3):
                            scored.append((-sc, idx, cmd, desc))
                scored.sort(key=lambda t: (t[0], t[1]))
                for _, _, cmd, desc in scored:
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
                # Match first, then cap: capping the file list first meant files past the 200th could never be completed.
                files = _completion_files(cwd)
                hits = [rel for rel in files if not query or query in rel.lower()]
                for rel in hits[:_COMPLETION_CAP]:
                    yield Completion(f"@{rel}", start_position=-len(word), display_meta="file")
                dirs = sorted({str(Path(f).parent) + "/" for f in files if "/" in f})
                dir_hits = [d for d in dirs if d != "./" and (not query or query in d.lower())]
                for d in dir_hits[:_COMPLETION_CAP]:
                    yield Completion(f"@{d}", start_position=-len(word), display_meta="folder")
                projects = _catalog_projects()
                for name, root in projects:
                    if not query or query in name.lower():
                        yield Completion(f"@{root}/", start_position=-len(word), display_meta="project")
                # Common personal folders, and their direct subfolders, so `@down` finds ~/Downloads
                if query:
                    for base in _COMMON_FOLDERS:
                        if not base.is_dir():
                            continue
                        try:
                            subs = [p for p in sorted(base.iterdir()) if p.is_dir() and not p.name.startswith((".", "$"))]
                        except OSError:  # macOS keeps ~/Documents and ~/Desktop from a terminal without access
                            subs = []
                        candidates = [base] + subs
                        for folder in candidates:
                            if query in folder.name.lower():
                                yield Completion(f"@{folder}/", start_position=-len(word), display_meta="folder")
                # `@<project-id>/<part>`: files inside another catalogued project, one step away
                head, sep, part = raw_at.partition("/")
                if sep:
                    for name, root in projects:
                        if name.lower() == head.lower():
                            part_q = part.lower()
                            for rel in [r for r in _completion_files(Path(root)) if not part_q or part_q in r.lower()][
                                :_COMPLETION_CAP
                            ]:
                                yield Completion(f"@{root}/{rel}", start_position=-len(word), display_meta=f"{name} file")

    return _WakeupCompleter()


_CATALOG = Path.home() / "github" / "projects.json"
_COMMON_FOLDERS = [Path.home() / n for n in ("Downloads", "Desktop", "Documents")]


def _catalog_projects() -> list[tuple[str, Path]]:
    """Live projects from the catalog: (id, absolute path). Read-only; missing catalog gives none."""
    import json

    try:
        data = json.loads(_CATALOG.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    if not isinstance(data, dict):
        return []
    root = Path(str(data.get("root_directory") or ""))
    out: list[tuple[str, Path]] = []
    entries = data.get("projects")
    for p in entries if isinstance(entries, list) else []:
        if not isinstance(p, dict) or p.get("status") != "live":
            continue
        base = Path(str(p.get("real_path") or p.get("path") or ""))
        target = base if base.is_absolute() else root / base
        if target.is_dir():
            out.append((str(p.get("id") or target.name), target))
    return out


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
    except (OSError, ValueError, SyntaxError, subprocess.SubprocessError):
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
    picked, _ = _fzf_pick("mode (Shift+Tab cycles inline)", mode_items, hint="/mode plan")
    return picked


def _pick_effort(cur_effort: str) -> str | None:
    eff_items = [(e, f"{'▸ ' if cur_effort == e else '  '}{e}") for e in ("auto", *EFFORT_LEVELS)]
    picked, _ = _fzf_pick("reasoning effort", eff_items, hint="/effort high")
    return picked


def _pick_model(agent: str | None, cur_model: str | None, sessions: SessionManager) -> str | None:
    eff_agent = agent or "agy-claude"
    m_list = _list_models_for_agent(eff_agent, sessions)
    cur = cur_model or "default"
    m_items = [(m, f"{'▸ ' if cur == m else '  '}{m}") for m in m_list]
    m_items.append(("__CUSTOM__", "  custom... (type model id)"))
    picked, _ = _fzf_pick(f"model ({eff_agent})", m_items, hint="/model <id>")
    if picked == "__CUSTOM__":
        custom = input("  model id: ").strip()
        val = custom or None
        _remember_model(sessions, eff_agent, val)
        return val or "default"
    return picked


def run_inline_shell(cmd_str: str, cwd: Path) -> None:
    """Run a `!` command (or one picked with /do) in `cwd`, with the project's .env on top of RAT's environment."""
    from rat import envfile

    if not cmd_str:
        return
    print(f"\n  {C_MUTED}$ {cmd_str}{RESET}")
    try:
        proc = subprocess.run(cmd_str, cwd=str(cwd), shell=True, env=envfile.child_env(cwd))
        if proc.returncode != 0:
            print(f"{C_WARN}  exit={proc.returncode}{RESET}")
    except KeyboardInterrupt:
        print(f"\n{C_WARN}  ✕ cancelled shell command{RESET}")
