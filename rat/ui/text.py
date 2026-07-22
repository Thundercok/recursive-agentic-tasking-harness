"""Pure text helpers: markdown to ANSI, tag stripping, model/mode labels, diffs."""
from __future__ import annotations

import io
import os
import re
import shutil
import sys
from pathlib import Path
from urllib.parse import unquote, urlparse

from rich.console import Console
from rich.markdown import Markdown

from rat.ui.theme import C_ACCENT, MODE_ORDER, MODE_STYLES, paint, _INLINE_LEDGER_TAG_RE, _INTERNAL_TAG_LINE_RE, _MD_THEME
from rat.style import BOLD, C_ERROR, C_MUTED, C_OK, RESET

_FILE_LINK_RE = re.compile(r"(?<!!)\[([^\]]+)\]\(file://[^)]+\)")
_MD_IMAGE_RE = re.compile(r"!\[([^\]]*)\]\(([^)\n]+)\)")
_CODE_OR_IMAGE_RE = re.compile(r"(`+)[^\n]*?\1|!\[([^\]]*)\]\(([^)\n]+)\)")
_FENCE_RE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")
_TITLE_TAIL_RE = re.compile(r"""\s+(?:"[^"]*"|'[^']*')\s*$""")
_SCHEME_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]+:")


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


_IMAGE_EXTS = frozenset({".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".tif", ".tiff", ".bmp", ".ico"})
_DOC_EXTS = frozenset({".docx", ".doc", ".xlsx", ".xls", ".pptx", ".ppt", ".pdf", ".odt", ".ods", ".odp", ".pages",
                       ".numbers", ".key", ".rtf"})


def file_kind(path: str) -> str:
    """'image' or 'document' for files a text editor should never open; '' for everything else."""
    ext = Path(path).suffix.lower()
    return "image" if ext in _IMAGE_EXTS else "document" if ext in _DOC_EXTS else ""


def diff_binary_paths(diff_text: str) -> set[str]:
    """Paths git reports as binary (no line-level diff: 'Binary files ... differ' or 'GIT binary patch')."""
    out: set[str] = set()
    cur: str | None = None
    for ln in diff_text.splitlines():
        if ln.startswith("diff --git "):
            cur = diff_git_path(ln)
        elif cur and (ln.startswith("Binary files ") or ln.startswith("GIT binary patch")):
            out.add(cur)
    return out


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
    in_header = True  # "--- a/x" / "+++ b/x" are headers only before a file's first @@; later a removed
    for ln in diff_text.splitlines():  # "-- comment" reads "--- comment" and must stay red
        if ln.startswith("diff --git "):
            in_header = True
            print(f"{BOLD}{ln}{RESET}")
        elif ln.startswith("@@"):
            in_header = False
            print(f"{C_ACCENT}{ln}{RESET}")
        elif ln.startswith("+") and not (in_header and ln.startswith("+++")):
            print(f"{C_OK}{ln}{RESET}")
        elif ln.startswith("-") and not (in_header and ln.startswith("---")):
            print(f"{C_ERROR}{ln}{RESET}")
        else:
            print(f"{C_MUTED}{ln}{RESET}")


def _resolve_local_image(target: str, cwd: Path | None = None) -> Path | None:
    """Resolve a markdown image target to an existing local image file, or None."""
    from rat.image_info import image_size

    raw = _TITLE_TAIL_RE.sub("", target.strip()).strip()
    if raw.startswith("<") and raw.endswith(">"):
        raw = raw[1:-1].strip()
    if not raw:
        return None
    if raw.lower().startswith("file://"):
        raw = unquote(urlparse(raw).path)
    elif _SCHEME_RE.match(raw):
        return None
    fp = Path(raw).expanduser()
    if not fp.is_absolute():
        fp = (cwd or Path.cwd()) / fp
    try:
        if not fp.is_file() or image_size(fp) is None:
            return None
    except OSError:
        return None
    return fp


def _render_md_image(fp: Path, pmode: str, cols: int) -> str:
    from rat.image_info import best_preview

    mode = pmode if pmode in ("mono", "half", "block") else "auto"
    lines = shutil.get_terminal_size((100, 24)).lines
    return best_preview(fp, mode, max_cols=min(80, max(16, cols - 4)), max_rows=min(24, max(12, lines - 8)))


def _split_markdown_images(text: str, cols: int, cwd: Path | None) -> list[tuple[str, str]]:
    """Split cleaned markdown into ('md', chunk) and ('img', preview) segments, skipping code fences and inline code."""
    pmode = os.environ.get("RAT_IMG_PREVIEW", "1").strip().lower()
    if pmode == "0" or "![" not in text:
        return [("md", text)]

    parts: list[tuple[str, str]] = []
    md_lines: list[str] = []
    pending_imgs: list[str] = []
    fence_char = ""
    fence_len = 0

    def flush() -> None:
        if md_lines:
            chunk = "\n".join(md_lines).strip("\n")
            if chunk.strip():
                parts.append(("md", chunk))
            md_lines.clear()
        for pv in pending_imgs:
            parts.append(("img", pv))
        pending_imgs.clear()

    for line in text.splitlines():
        fm = _FENCE_RE.match(line)
        if fm:
            marker = fm.group(1)
            if not fence_char:
                fence_char, fence_len = marker[0], len(marker)
            elif marker[0] == fence_char and len(marker) >= fence_len and not line[fm.end() :].strip():
                fence_char, fence_len = "", 0
            md_lines.append(line)
            continue
        if fence_char:
            md_lines.append(line)
            continue

        stripped = line.strip()
        if not stripped:
            if pending_imgs:
                flush()
            else:
                md_lines.append(line)
            continue

        if "![" not in line:
            md_lines.append(line)
            continue

        standalone = _MD_IMAGE_RE.fullmatch(stripped)
        if standalone:
            fp = _resolve_local_image(standalone.group(2), cwd)
            pv = _render_md_image(fp, pmode, cols) if fp is not None else ""
            if pv.strip():
                flush()
                parts.append(("img", pv))
                continue

        def _replace(m: re.Match[str]) -> str:
            if m.group(1) is not None:
                return m.group(0)
            fp = _resolve_local_image(m.group(3), cwd)
            pv = _render_md_image(fp, pmode, cols) if fp is not None else ""
            if not pv.strip():
                return m.group(0)
            pending_imgs.append(pv)
            label = m.group(2).strip() or fp.name
            return f"`{label}`"

        md_lines.append(_CODE_OR_IMAGE_RE.sub(_replace, line))

    flush()
    return parts


def _render_md_chunk(chunk: str, cols: int) -> str:
    buf = io.StringIO()
    c = Console(file=buf, force_terminal=True, color_system="truecolor", width=max(40, cols - 2), theme=_MD_THEME)
    c.print(Markdown(_FILE_LINK_RE.sub(r"`\1`", chunk), code_theme="monokai"))
    return buf.getvalue().rstrip()


def file_link(label: str, path: Path) -> str:
    """OSC 8 hyperlink: clicking `label` opens `path`. Terminals without OSC 8 show the plain label.
    Off when RAT_LINKS=0 or stdout is not a terminal."""
    if os.environ.get("RAT_LINKS", "1").strip() == "0" or not sys.stdout.isatty():
        return label
    return f"\x1b]8;;{path.resolve().as_uri()}\x1b\\{label}\x1b]8;;\x1b\\"


_IMG_SPAN_RE = re.compile(r"`([^`\n]+\.(?:png|jpe?g|gif|webp))`", re.IGNORECASE)


def _image_spans_to_previews(text: str, cwd: Path | None) -> str:
    """A reply's `path/to/shot.png` (a code span naming an existing image) becomes an inline preview."""
    out: list[str] = []
    fence = ""
    for line in text.split("\n"):
        fm = _FENCE_RE.match(line)
        if fm:
            marker = fm.group(1)
            if not fence:
                fence = marker[0] * 3
            elif marker.startswith(fence[0]) and not line[fm.end():].strip():
                fence = ""
            out.append(line)
            continue
        if fence:
            out.append(line)
            continue

        def _to_image(m: re.Match[str]) -> str:
            ref = m.group(1)
            if _resolve_local_image(ref, cwd) is None:
                return m.group(0)
            return f"![{ref}]({ref})"

        out.append(_IMG_SPAN_RE.sub(_to_image, line))
    return "\n".join(out)


def render_markdown_ansi(text: str, width: int | None = None, cwd: Path | None = None) -> str:
    """Render Markdown to ANSI string once for append-only scrollback."""
    cols = width or shutil.get_terminal_size((100, 24)).columns
    # A reply can echo a file's escape codes (clear screen, OSC 52 clipboard): show them, never send them
    cleaned = visible_controls(strip_internal_tags(text))
    if not cleaned:
        return ""
    cleaned = _image_spans_to_previews(cleaned, cwd)
    blocks: list[str] = []
    for kind, content in _split_markdown_images(cleaned, cols, cwd):
        rendered = content if kind == "img" else _render_md_chunk(content, cols)
        if rendered:
            blocks.append(rendered)
    return "\n\n".join(blocks)


def render_reply_ansi(text: str, width: int | None = None, cwd: Path | None = None) -> str:
    """A stored agent reply: Markdown body, then the "you decide" box if it asked something."""
    from rat.ask import format_ask_box, parse_ask

    body, ask = parse_ask(text)
    parts = [render_markdown_ansi(body, width, cwd=cwd)] if body else []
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
    return not t.startswith(("#", "-", "*", "|", "```", ">", "1.", "!")) and "![" not in t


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


_CONTROL_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")


def visible_controls(text: str) -> str:
    """Control characters as caret text (ESC → ^[), so a file's or a command's bytes cannot move the cursor,
    clear the screen or set the clipboard (OSC 52) when printed. Tabs stay."""
    text = text.replace("\r\n", "\n")
    return _CONTROL_RE.sub(lambda m: "^" + chr((ord(m.group(0)) + 64) % 128) if ord(m.group(0)) < 0x80 else "?", text)
