"""/f: fuzzy-find any file in the project and open it in $EDITOR, then come back to RAT."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

from rat.commands.open_file import run_open
from rat.commands.registry import command
from rat.commands.types import CommandContext, CommandResult
from rat.project_files import MAX_FILES, SKIP_DIRS, project_files
from rat.style import C_ACCENT, C_MUTED, RESET


def pick_file(files: list[str], query: str, cwd: Path) -> str | None:
    """fzf with a preview when installed (one match opens at once); else substring matches by number."""
    if not files:
        return None
    if shutil.which("fzf"):
        viewer = "bat --color=always --style=numbers --line-range=:300" if shutil.which("bat") else "head -n 300"
        cmd = ["fzf", "--height=60%", "--reverse", "--border=rounded", "--prompt=file ▸ ",
               f"--query={query}", "--select-1", "--exit-0",
               "--preview", f"{viewer} -- {{}}", "--preview-window=right:55%"]
        proc = subprocess.run(cmd, input="\n".join(files), stdout=subprocess.PIPE, text=True, cwd=cwd, check=False)
        pick = proc.stdout.strip().splitlines()
        return pick[-1] if proc.returncode == 0 and pick else None
    words = query.lower().split()  # "/f auth login": every word, as fzf matches; the whole phrase found nothing
    hits = [f for f in files if all(w in f.lower() for w in words)] if words else files
    if len(hits) == 1:
        return hits[0]
    if not hits:
        print(f"{C_MUTED}  no file matches {query!r}{RESET}")
        return None
    for i, f in enumerate(hits[:20], start=1):
        print(f"  {C_ACCENT}{i:>2}{RESET}  {f}")
    if len(hits) > 20:
        print(f"{C_MUTED}  +{len(hits) - 20} more · narrow it: /f <words>{RESET}")
    try:
        ans = input("  open which? [number, Enter to cancel] ").strip()
    except (EOFError, KeyboardInterrupt):
        return None
    return hits[int(ans) - 1] if ans.isdigit() and 1 <= int(ans) <= min(20, len(hits)) else None


@command("/f", args=("/f",))
def _cmd_find(line: str, ctx: CommandContext) -> CommandResult | None:
    query = line[2:].strip()
    pick = pick_file(project_files(ctx.cwd), query, ctx.cwd)
    if pick:
        run_open(pick, "", ctx.cwd)
    return CommandResult()

