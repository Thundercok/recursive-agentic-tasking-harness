"""The shell's colors come only from agent_p_core/style.py."""
from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# A color (SGR) escape written in source: \033[...m, \x1b[...m or \u001b[...m, including \033[{var}m.
_RAW_COLOR = re.compile(r"\\(?:033|x1b|u001b)\[(?:[0-9;]*|\{[^}]*\})m")


def test_no_raw_color_codes_outside_style_module() -> None:
    offenders = []
    for path in sorted((ROOT / "agent_p_core").rglob("*.py")):
        if path.name == "style.py":
            continue
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if _RAW_COLOR.search(line):
                offenders.append(f"{path.relative_to(ROOT)}:{n}: {line.strip()[:90]}")
    assert offenders == [], "use a named style from agent_p_core.style instead:\n" + "\n".join(offenders)


def test_no_color_env_turns_every_style_off() -> None:
    probe = (
        "import agent_p_core.style as s; "
        "from agent_p_core.ui.blocks import format_live_tool_line; "
        "from agent_p_core.runtime import ToolEvent; "
        "names = [n for n in dir(s) if n.isupper() and isinstance(getattr(s, n), str)]; "
        "assert all(getattr(s, n) == '' for n in names), names; "
        "assert '\\x1b' not in format_live_tool_line(ToolEvent('k', 1, 'run', 'ls', 10, True, 0.1), 80); "
        "print('ok')"
    )
    env = dict(os.environ, NO_COLOR="1")
    out = subprocess.run([sys.executable, "-c", probe], cwd=ROOT, env=env, capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    assert out.stdout.strip() == "ok"
