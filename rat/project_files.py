"""Project file listing (git ls-files with os.walk fallback). Leaf module."""
from __future__ import annotations

import os
import subprocess
from pathlib import Path

SKIP_DIRS = {
    ".git", "node_modules", ".venv", "venv", "__pycache__", ".mypy_cache", ".pytest_cache", ".ruff_cache",
    "dist", "build", ".build", ".next", ".tox", "target",
}
MAX_FILES = 50_000


def project_files(cwd: Path) -> list[str]:
    """Files under `cwd`, relative to it: git's tracked and new files (ignored ones left out) in a repo,
    else a walk that skips tool folders."""
    try:
        proc = subprocess.run(["git", "ls-files", "-z", "-co", "--exclude-standard"], cwd=cwd,
                              capture_output=True, timeout=10)
        if proc.returncode == 0:
            names = proc.stdout.decode("utf-8", "surrogateescape").split("\0")
            return [ln for ln in names if ln and (cwd / ln).is_file()][:MAX_FILES]
    except (OSError, subprocess.SubprocessError):
        pass
    out: list[str] = []
    for root, dirs, names in os.walk(cwd):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
        rel_root = Path(root).relative_to(cwd)
        out += [str(rel_root / n) if rel_root.parts else n for n in sorted(names)]
        if len(out) >= MAX_FILES:
            break
    return out[:MAX_FILES]
