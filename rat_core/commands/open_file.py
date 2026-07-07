"""/open: jump from a wakeup turn into your editor and back."""
from __future__ import annotations

import os
import re
import shlex
import subprocess
from pathlib import Path

_LINE_SUFFIX = re.compile(r"^(?P<path>.+?):(?P<line>\d+)(?::\d+)?$")


def changed_files(last_diff: str, cwd: Path) -> list[str]:
    """Files the last turn touched; if it touched none, the working tree's changed files."""
    from rat_core.ui import _diff_changed_files

    files = _diff_changed_files(last_diff) if last_diff.strip() else []
    if not files and (cwd / ".git").exists():
        out = subprocess.run(["git", "status", "--porcelain"], cwd=cwd, capture_output=True, text=True, check=False).stdout
        for ln in out.splitlines():
            path = ln[3:].split(" -> ")[-1].strip().strip('"')
            if path and not path.endswith("/"):
                files.append(path)
    return [f for f in files if (cwd / f).is_file()]


def editor_command(target: str, cwd: Path) -> list[str]:
    """`$VISUAL`/`$EDITOR` (with +LINE for vi-family editors), else macOS `open`."""
    m = _LINE_SUFFIX.match(target)
    path, line = (m.group("path"), m.group("line")) if m and not (cwd / target).exists() else (target, None)
    editor = os.environ.get("VISUAL") or os.environ.get("EDITOR") or ""
    if not editor:
        return ["open", path]
    cmd = shlex.split(editor)
    if line and Path(cmd[0]).name in {"vi", "vim", "nvim", "nano", "emacs", "hx", "micro", "kak"}:
        cmd.append(f"+{line}")
    return cmd + [path]


def run_open(arg: str, last_diff: str, cwd: Path) -> None:
    target = arg.strip()
    if not target:
        files = changed_files(last_diff, cwd)
        if not files:
            print("\033[2m  no changed files; try /open <path>\033[0m")
            return
        if len(files) == 1:
            target = files[0]
        else:
            for i, f in enumerate(files[:20], start=1):
                print(f"  \033[36m{i:>2}\033[0m  {f}")
            pick = input("  open which? [number, Enter to cancel] ").strip()
            if not pick.isdigit() or not 1 <= int(pick) <= min(20, len(files)):
                return
            target = files[int(pick) - 1]
    cmd = editor_command(target, cwd)
    try:
        subprocess.run(cmd, cwd=str(cwd), check=False)
    except FileNotFoundError:
        print(f"\033[31m  editor not found: {cmd[0]} (set $EDITOR)\033[0m")
        return
    print(f"\033[2m  back in wakeup · {target}\033[0m")
