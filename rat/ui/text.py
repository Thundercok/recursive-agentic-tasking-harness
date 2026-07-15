"""Pure text helpers: markdown to ANSI, tag stripping, model/mode labels, diffs."""
from __future__ import annotations

import io
import os
import re
import shutil
from pathlib import Path

from rich.console import Console
from rich.markdown import Markdown

from rat.ui.theme import C_ACCENT, MODE_ORDER, MODE_STYLES, paint, _INLINE_LEDGER_TAG_RE, _INTERNAL_TAG_LINE_RE, _MD_THEME
from rat.style import BOLD, C_ERROR, C_MUTED, C_OK, RESET

_FILE_LINK_RE = re.compile(r"\[([^\]]+)\]\(file://[^)]+\)")


def _read_git_branch(cwd: Path) -> str:
    try:
        p = cwd.resolve()
        home = Path.home().resolve()
        while True:
            dot_git = p / ".git"
            if dot_git.exists():
                git_dir = dot_git
                if dot_git.is_file():
                    raw = dot_git.read_text(encoding="utf-8", errors="ignore").strip()
                    if raw.startswith("gitdir:"):
                        gd = Path(raw[7:].strip())
                        git_dir = gd if gd.is_absolute() else (p / gd).resolve()
                head_f = git_dir / "HEAD"
                if head_f.is_file():
                    head = head_f.read_text(encoding="utf-8", errors="ignore").strip()
                    if head.startswith("ref: refs/heads/"):
                        return head[len("ref: refs/heads/") :][:22]
                    if head:
                        return head[:7]
                return ""
            if p == p.parent or p == home:
                break
            p = p.parent
    except Exception:
        pass
    return ""


def strip_internal_tags(text: str) -> str:
    cleaned = _INTERNAL_TAG_LINE_RE.sub("", text)
    cleaned = _INLINE_LEDGER_TAG_RE.sub(" ", cleaned)
    return re.sub(r"\n{3,}", "\n\n", cleaned).strip()


def _clean_markdown(text: str) -> str:
    return _FILE_LINK_RE.sub(r"`\1`", strip_internal_tags(text))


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
    return paint(f"[{m}]", MODE_STYLES.get(m, C_ACCENT))


def _cycle_mode(cur_mode: str | None) -> str:
    cur = (cur_mode or "build").strip().lower()
    if cur not in MODE_ORDER:
        return "build"
    return MODE_ORDER[(MODE_ORDER.index(cur) + 1) % len(MODE_ORDER)]


def diff_git_path(header: str) -> str:
    """The new path in a `diff --git a/X b/Y` line. X and Y may hold spaces, so split where both halves match
    (one file) or, for a rename, at the first " b/"."""
    rest = header[len("diff --git "):]
    half = len(rest) // 2
    if len(rest) % 2 and rest[half] == " " and rest.startswith("a/") and rest[half + 1:].startswith("b/") \
            and rest[2:half] == rest[half + 3:]:
        return rest[half + 3:]
    i = rest.find(" b/")
    return rest[i + 3:] if i >= 0 else rest.rsplit(" ", 1)[-1]


def _diff_changed_files(diff_text: str) -> list[str]:
    files: list[str] = []
    seen: set[str] = set()
    for ln in diff_text.splitlines():
        if ln.startswith("diff --git "):
            b_path = diff_git_path(ln)
            if b_path and b_path != "/dev/null" and b_path not in seen:
                seen.add(b_path)
                files.append(b_path)
    return files


def diff_file_stats(diff_text: str) -> list[tuple[str, int, int]]:
    """(path, inserted, deleted) per file, in diff order: the order the turn card numbers them."""
    stats: dict[str, list[int]] = {}
    cur: list[int] | None = None
    in_header = True  # "--- a/x" / "+++ b/x" are headers only before a file's first @@
    for ln in diff_text.splitlines():
        if ln.startswith("diff --git "):
            path = diff_git_path(ln)
            cur = stats.setdefault(path, [0, 0]) if path and path != "/dev/null" else None
            in_header = True
        elif ln.startswith("@@"):
            in_header = False
        elif cur is not None and not in_header and ln.startswith("+"):
            cur[0] += 1
        elif cur is not None and not in_header and ln.startswith("-"):
            cur[1] += 1
    return [(p, a, d) for p, (a, d) in stats.items()]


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
            print(f"{BOLD}{ln}{RESET}")
        elif ln.startswith("@@"):
            print(f"{C_ACCENT}{ln}{RESET}")
        elif ln.startswith("+") and not ln.startswith("+++"):
            print(f"{C_OK}{ln}{RESET}")
        elif ln.startswith("-") and not ln.startswith("---"):
            print(f"{C_ERROR}{ln}{RESET}")
        else:
            print(f"{C_MUTED}{ln}{RESET}")


def render_markdown_ansi(text: str, width: int | None = None) -> str:
    """Render Markdown to ANSI string once for append-only scrollback."""
    cols = width or shutil.get_terminal_size((100, 24)).columns
    buf = io.StringIO()
    c = Console(file=buf, force_terminal=True, color_system="truecolor", width=max(40, cols - 2), theme=_MD_THEME)
    c.print(Markdown(_clean_markdown(text), code_theme="monokai"))
    return buf.getvalue().rstrip()


def render_reply_ansi(text: str, width: int | None = None) -> str:
    """A stored agent reply: Markdown body, then the "you decide" box if it asked something."""
    from rat.ask import format_ask_box, parse_ask

    body, ask = parse_ask(text)
    parts = [render_markdown_ansi(body, width)] if body else []
    if ask is not None:
        parts.append(format_ask_box(ask, width))
    return "\n\n".join(parts)


def _short_unverified(u: str, max_len: int = 60) -> str:
    """'reason(arg): long claim' -> 'reason(arg) — "preview…"' for the compact footer."""
    reason, sep, claim = u.partition(": ")
    if not sep:
        reason, claim = "", u
    claim = " ".join(claim.replace("**", "").replace("`", "").split())
    if len(claim) > max_len:
        claim = claim[: max_len - 1].rstrip() + "…"
    return f'{reason} — "{claim}"' if reason else f'"{claim}"'


def _is_narration(markdown_text: str) -> bool:
    """A one-line, short, plain sentence: the kind agents emit between tool calls ("I'll quote them")."""
    t = markdown_text.strip()
    if not t or "\n" in t or len(t) > 180:
        return False
    return not t.startswith(("#", "-", "*", "|", "```", ">", "1.", "!"))


_SUB_BLOCKS = (" ", "▏", "▎", "▍", "▌", "▋", "▊", "▉", "█")


def smooth_bar(remaining_pct: float, width: int = 10) -> str:
    """80-step sub-block progress bar (visibly moves on every ~1.25% change)."""
    clamped = max(0.0, min(100.0, remaining_pct))
    eighths = round((clamped / 100.0) * width * 8)
    full, rem = divmod(eighths, 8)
    if full >= width:
        return "█" * width
    if rem > 0:
        return ("█" * full) + _SUB_BLOCKS[rem] + ("░" * (width - full - 1))
    return ("█" * full) + ("░" * (width - full))


def diff_stats(diff_text: str) -> tuple[int, int, int]:
    """Return (files_changed, insertions, deletions) from a unified git diff."""
    files: set[str] = set()
    adds = dels = 0
    in_header = True  # "--- a/x" / "+++ b/x" are headers only before a file's first @@
    for ln in diff_text.splitlines():
        if ln.startswith("diff --git "):
            files.add(ln)
            in_header = True
        elif ln.startswith("@@"):
            in_header = False
        elif not in_header and ln.startswith("+"):
            adds += 1
        elif not in_header and ln.startswith("-"):
            dels += 1
    return len(files), adds, dels


def short_paths(text: str, cwd: Path) -> str:
    """Absolute paths made short for display: inside `cwd` relative to it, else under home as `~/…`."""
    base = str(cwd.resolve()).rstrip("/") + "/"
    home = os.path.expanduser("~").rstrip("/")
    if base != "/":  # cwd "/" would strip every slash
        text = text.replace(base, "")
    return text.replace(home + "/", "~/") if home else text
