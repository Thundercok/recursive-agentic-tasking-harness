"""/open: jump from a wakeup turn into your editor and back."""
from __future__ import annotations

import os
import re
import shlex
import subprocess
from pathlib import Path
from rat.style import C_ACCENT, C_ERROR, C_MUTED, RESET
from rat.commands.inline_view import show_inline
from rat.ui.text import diff_git_path, file_kind, file_link

_LINE_SUFFIX = re.compile(r"^(?P<path>.+?):(?P<line>\d+)(?::\d+)?$")
_HUNK_LINE = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")


def diff_first_lines(diff_text: str) -> dict[str, int]:
    """Map each file in a unified diff to the start line of its first changed hunk."""
    out: dict[str, int] = {}
    cur_file = ""
    for ln in diff_text.splitlines():
        if ln.startswith("diff --git "):
            cur_file = diff_git_path(ln)
        elif cur_file and cur_file not in out:
            m = _HUNK_LINE.match(ln)
            if m:
                out[cur_file] = max(1, int(m.group(1)))
    return out


def changed_files(last_diff: str, cwd: Path) -> list[str]:
    """Files the last turn touched; if it touched none, the working tree's changed files."""
    from rat.ui import _diff_changed_files

    from rat.worktree import git_toplevel

    files = _diff_changed_files(last_diff) if last_diff.strip() else []
    root = git_toplevel(cwd) if not files else None
    if root is not None:
        try:
            out = subprocess.run(["git", "status", "--porcelain", "-z"], cwd=cwd, capture_output=True,
                                 check=False, timeout=10).stdout.decode("utf-8", "surrogateescape")
        except (OSError, subprocess.SubprocessError):
            out = ""
        entries = iter(out.split("\0"))
        for ent in entries:
            if len(ent) < 4:
                continue
            if ent[0] in "RC":
                next(entries, None)  # -z puts a rename's old name in the next entry
            path = ent[3:]  # relative to the repo's top folder, which may sit above cwd
            if not path.endswith("/"):
                files.append(os.path.relpath(root / path, cwd.resolve()))
    return [f for f in files if (cwd / f).is_file()]


def _system_opener() -> str:
    """The desktop's own "open this file" program: `open` on macOS; on Linux `open` is often openvt, a console tool."""
    import sys

    return "open" if sys.platform == "darwin" else "xdg-open"


def opens_in_viewer(path: str, cwd: Path) -> bool:
    """Documents, images and other binaries go to the system viewer: a text editor would show raw bytes."""
    if file_kind(path):
        return True
    try:
        with open(cwd / path, "rb") as fh:
            return b"\0" in fh.read(8000)
    except OSError:
        return False


def editor_command(target: str, cwd: Path) -> list[str]:
    """`$VISUAL`/`$EDITOR` (with +LINE for vi-family editors), else the system opener."""
    m = _LINE_SUFFIX.match(target)
    path, line = (m.group("path"), m.group("line")) if m and not (cwd / target).exists() else (target, None)
    editor = os.environ.get("VISUAL") or os.environ.get("EDITOR") or ""
    if not editor or opens_in_viewer(path, cwd):
        return [_system_opener(), path]
    cmd = shlex.split(editor)
    if line and Path(cmd[0]).name in {"vi", "vim", "nvim", "nano", "emacs", "hx", "micro", "kak"}:
        cmd.append(f"+{line}")
    return cmd + [path]


def editor_command_many(targets: list[str], cwd: Path, first_line: int | None = None) -> list[str]:
    """Open multiple files in `$VISUAL`/`$EDITOR` (jumps to `first_line` on the first file)."""
    editor = os.environ.get("VISUAL") or os.environ.get("EDITOR") or ""
    if not editor:
        return [_system_opener(), *targets]
    cmd = shlex.split(editor)
    if first_line and Path(cmd[0]).name in {"vi", "vim", "nvim", "nano", "emacs", "hx", "micro", "kak"}:
        cmd.append(f"+{first_line}")
    return cmd + targets


def resolve_numbered_target(target: str, last_diff: str, cwd: Path) -> tuple[str | None, str | None]:
    """`/open N` picks row N of the last turn card (diff order). Returns (target, error); non-numbers pass through."""
    if not target.isdigit() or (cwd / target).exists():
        return target, None
    from rat.ui.text import diff_file_stats

    files = [p for p, _, _ in diff_file_stats(last_diff)] if last_diff.strip() else []
    n = int(target)
    if not 1 <= n <= len(files):
        span = f" (1-{len(files)})" if files else ""
        return None, f"no file {n} in the last turn{span}"
    path = files[n - 1]
    if not (cwd / path).is_file():
        return None, f"{path} was deleted or moved"
    line = diff_first_lines(last_diff).get(path)
    return (f"{path}:{line}" if line else path), None


_TERMINAL_EDITORS = frozenset({"vi", "vim", "nvim", "nano", "emacs", "hx", "micro", "kak"})


def _launch_editor(cmd: list[str], cwd: Path) -> None:
    """Terminal editors own the screen until they exit; GUI editors and the system opener return at once."""
    if Path(cmd[0]).name in _TERMINAL_EDITORS:
        subprocess.run(cmd, cwd=str(cwd), check=False)
    else:
        subprocess.Popen(cmd, cwd=str(cwd), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, start_new_session=True)


def run_open(arg: str, last_diff: str, cwd: Path) -> None:
    target, err = resolve_numbered_target(arg.strip(), last_diff, cwd)
    if err:
        print(f"{C_MUTED}  {err}{RESET}")
        return
    hunk_lines = diff_first_lines(last_diff) if last_diff.strip() else {}
    if not target:
        files = changed_files(last_diff, cwd)
        if not files:
            print(f"{C_MUTED}  no changed files; try /open <path>{RESET}")
            return
        if len(files) == 1:
            f0 = files[0]
            target = f"{f0}:{hunk_lines[f0]}" if f0 in hunk_lines else f0
        else:
            for i, f in enumerate(files[:20], start=1):
                ln_tag = f":{hunk_lines[f]}" if f in hunk_lines else ""
                print(f"  {C_ACCENT}{i:>2}{RESET}  {file_link(f, cwd / f)}{ln_tag}")
            pick = input(f"  open which? [1-{min(20, len(files))}, a = all, Enter = cancel] ").strip().lower()
            if pick in ("a", "all"):
                text_files = [f for f in files[:20] if not opens_in_viewer(f, cwd)]
                viewer_files = [f for f in files[:20] if opens_in_viewer(f, cwd)]
                try:
                    if text_files:
                        cmd = editor_command_many(text_files, cwd, first_line=hunk_lines.get(text_files[0]))
                        _launch_editor(cmd, cwd)
                    for f in viewer_files:
                        _launch_editor([_system_opener(), f], cwd)
                except FileNotFoundError as exc:
                    print(f"{C_ERROR}  editor not found: {exc.filename} (set $EDITOR){RESET}")
                    return
                print(f"{C_MUTED}  back in RAT · {len(files[:20])} files{RESET}")
                return
            if not pick.isdigit() or not 1 <= int(pick) <= min(20, len(files)):
                return
            f_pick = files[int(pick) - 1]
            target = f"{f_pick}:{hunk_lines[f_pick]}" if f_pick in hunk_lines else f_pick
    path_only = target if (cwd / target).exists() else target.rsplit(":", 1)[0]
    if (cwd / path_only).is_file() and show_inline(cwd / path_only):  # docx text, or an image in iTerm2/WezTerm
        return
    cmd = editor_command(target, cwd)
    try:
        _launch_editor(cmd, cwd)
    except FileNotFoundError:
        print(f"{C_ERROR}  editor not found: {cmd[0]} (set $EDITOR){RESET}")
        return
    print(f"{C_MUTED}  back in RAT · {target}{RESET}")
