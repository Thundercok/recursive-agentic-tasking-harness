"""Open the real `rat` shell in a pseudo-terminal of the given size and print what the screen shows.
Usage: /usr/bin/python3 tools/screencap/cap.py <cols> <rows> [label] [keys...]
State: a copy of the quota files in a temp folder (CAP_STATE to reuse one); no model call. Keys take \\x escapes."""
from __future__ import annotations

import os
import shutil
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from vt import Term  # noqa: E402

REPO = str(Path(__file__).resolve().parents[2])
SRC = Path.home() / ".local/state/rat"


def main() -> None:
    cols, rows = int(sys.argv[1]), int(sys.argv[2])
    label = sys.argv[3] if len(sys.argv) > 3 else ""
    keys = sys.argv[4:]
    state = Path(os.environ.get("CAP_STATE") or tempfile.mkdtemp(prefix="ratcap-"))
    for f in ("claude_limits.json", "agy_limits.json", "quota_samples.json", "agy_models_cache.json"):
        if (SRC / f).exists() and not (state / f).exists():
            shutil.copy(SRC / f, state / f)
    env = dict(os.environ, RAT_STATE_DIR=str(state), TERM=os.environ.get("CAP_TERM", "xterm-256color"),
               COLUMNS=str(cols), LINES=str(rows), RAT_NO_UPDATE_CHECK="1", PYTHONPATH=REPO,  # CAP_CWD may be outside the repo
               WAKEUP_NO_QUOTA_SYNC="1")  # no quota probe: a capture must never send a model call
    env.pop("NO_COLOR", None)
    t = Term([f"{REPO}/.venv/bin/python", "-m", "rat"], cols, rows, env, os.environ.get("CAP_CWD", REPO))
    t.pump(float(os.environ.get("CAP_WAIT", "6")))
    for k in keys:
        t.send(k.encode().decode("unicode_escape"), 1.5)
    t.pump(1.0)
    text = t.scr.text().splitlines()
    while text and not text[-1].strip():
        text.pop()
    while len(text) < rows:
        text.append("")
    w = max(cols, 10)
    print(f"=== {label} {cols}x{rows} · title: {t.scr.title!r} ===")
    print("+" + "-" * w + "+")
    for ln in text[:rows]:
        print("|" + ln + " " * max(0, w - len(ln)) + "|")
    print("+" + "-" * w + "+")
    t.close()


if __name__ == "__main__":
    main()
