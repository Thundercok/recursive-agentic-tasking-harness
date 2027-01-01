"""Resolve agent binaries consistently for capability probes and execution."""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path


def resolve_binary(binary: str) -> str | None:
    found = shutil.which(binary)
    if found or binary != "codex":
        return found
    # A desktop install ships its CLI but does not necessarily put it on PATH
    # (for example when Desk is launched as a macOS background process).
    if sys.platform == "darwin":
        for base in (Path("/Applications"), Path.home() / "Applications"):
            launcher = base / "ChatGPT.app/Contents/Resources/codex-cli/bin/codex"
            if launcher.is_file() and os.access(launcher, os.X_OK):
                return str(launcher)
    return None
