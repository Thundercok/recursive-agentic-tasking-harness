"""`rat --help`: the usage line names every command rat has."""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

from rat.cli import _COMMANDS

ROOT = Path(__file__).resolve().parent.parent


def test_the_usage_line_lists_every_command() -> None:
    """The usage line was a hand-written list of 10 commands; eval, tree, slim-chats and clean were missing. It now
    comes from the commands the parser really has, and those are the ones rat dispatches (_COMMANDS)."""
    out = subprocess.run([sys.executable, "-m", "rat", "--help"], cwd=ROOT, capture_output=True, text=True,
                         timeout=60, check=True).stdout
    usage = out.split("\n\n", 1)[0]
    braces = re.search(r"\{([^}]*)\}", usage)
    assert braces, usage
    listed = braces.group(1).split(",")
    assert sorted(listed) == sorted(_COMMANDS) and len(set(listed)) == len(listed)
