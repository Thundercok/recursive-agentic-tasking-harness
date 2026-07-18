"""Write docs/CONFIG.md: every RAT_* (and legacy WAKEUP_*) environment variable the code reads, and where.

    python tools/gen_config_doc.py          # rewrite docs/CONFIG.md
    python tools/gen_config_doc.py --check  # exit 1 if it is out of date (CI)

A name counts only where the code can read it from the environment: inside a string ("RAT_X", 'RAT_X', `RAT_X`),
after `env.` (process.env.RAT_X) or as a shell `$RAT_X` / `${RAT_X}`. That leaves out code constants that happen to
start with RAT_ (RAT_CORE_LANES in the web client) and prose such as "RAT_JOB_* variables".
"""
from __future__ import annotations

import re
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "CONFIG.md"
VAR = re.compile(r"""(?:['"`]|\benv\.|\$\{?)((?:RAT|WAKEUP)_[A-Z0-9_]*[A-Z0-9])\b(?!\()""")
# Code that reads settings; tests and this generator (whose table below names them all) are not.
SRC = [p for p in (*ROOT.glob("rat/**/*.py"), *ROOT.glob("server/**/*.ts"), ROOT / "server.ts",
                   *ROOT.glob("src/**/*.ts*"), *ROOT.glob("tools/*.py"), *ROOT.glob("tools/*.sh"))
       if not p.name.endswith((".test.ts", ".test.tsx")) and p.resolve() != Path(__file__).resolve()]

# What a setting does, for the ones a user is likely to change. Everything else is listed without a description.
WHAT = {
    "RAT_STATE_DIR": "Folder for rat's state (chats, run log, quota, router). Default `~/.local/state/rat`.",
    "RAT_ORDER": "Lanes to route to, in order of preference, comma-separated. "
                 "Default `agy-claude,agy-gemini,agy-orch,claude,ollama`.",
    "RAT_CHAT_CAP": "Token cap of one chat before rat asks to trim or hand off. Default `180000` (`180k` works).",
    "RAT_AUTO_TRIAGE": "`0` stops sending short general questions to the local model. Default on.",
    "RAT_LOCAL_MODEL": "Ollama model for the local lane and summaries. Default `qwen3:4b-instruct`.",
    "RAT_PROJECTS_DIR": "Folders that hold your git projects (`:`-separated). "
                        "Default `~/Documents/Github` and `~/Projects`.",
    "RAT_BIN_DIR": "Where `tools/install_rat.sh` puts the `rat` launcher. Default `~/.local/bin`.",
    "RAT_DEBUG": "`1` also prints rat's internal warnings to stderr (they always go to `<state dir>/rat.log`).",
    "RAT_ROUTER": "Learned router mode: `order`, `shadow` (default, logs only) or `learned`.",
    "RAT_RESOURCE_POLICY": "`0` stops passing over lanes whose quota reading is stale.",
    "RAT_STICKY_ROUTING": "`0` lets an unpinned turn leave the lane that holds the chat's conversation.",
    "RAT_CHEAP_LIGHT": "`0` stops sending light questions to `agy-cheap` when there is no local model.",
    "RAT_CLAUDE_DEFAULT_MODEL": "Model for unpinned Claude turns. Default `sonnet`; `cli` leaves it to the CLI.",
    "RAT_CLAUDE_DEFAULT_EFFORT": "Effort for Claude turns nobody set. Default `medium`; `cli` leaves it to the CLI.",
    "RAT_FAIL_STREAK": "Failed turns in a row before a lane's conversation is restarted. Default `3`; `0` is off.",
    "RAT_CAP_RESET": "`0` keeps the conversation after a turn stopped on its token cap.",
    "RAT_EXPLORE_HINT": "`0` drops the hint that asks Claude to prefer Grep/Glob/Read over shell commands.",
    "RAT_GITHUB": "`0` stops adding GitHub context (via `gh`) to prompts.",
    "RAT_IMG_PREVIEW": "Inline image preview in the terminal; `0` turns it off.",
    "RAT_LADDER": "`big` or `small` turns on the model ladder without `/ladder`.",
    "RAT_MAX_RUN_COST_USD": "Cost of one run above which a backfilled cost is treated as wrong; `0` disables.",
    "RAT_STUB_MODE": "Web Desk: `1` answers with simulated replies, no agent CLI or API key needed.",
    "RAT_PYTHON_BIN": "Web Desk: Python that runs `-m rat`. Default: the checkout's `.venv`, else `python3`.",
    "RAT_CLI_ENTRY": "Web Desk: a different rat entry point to run instead of `-m rat`.",
    "RAT_ALLOWED_HOSTS": "Web Desk: extra host names it answers to (comma-separated), besides loopback and `HOST`.",
    "RAT_AGENTP_PYTHON_BIN": "Web Desk: Python with Agent-P installed, for `/api/ask` and `/api/translate`.",
    "RAT_AGENTP_HOME": "Web Desk: Agent-P checkout used as the working directory for those routes.",
    "WAKEUP_REPLY_STYLE": "Text put before every agent prompt (answer-first, short replies by default); "
                          "set it empty to send none.",
    "WAKEUP_NO_DIET": "`1` turns the token diet (slicing, radar, log compression) off.",
    "WAKEUP_NO_ASSIST": "`1` stops the shell from offering to answer a prompt locally.",
    "WAKEUP_LIVE_STEPS": "`1` prints every tool call in the scrollback as it happens.",
    "WAKEUP_NO_TITLE": "`1` stops rat from setting the terminal title.",
    "WAKEUP_NO_QUOTA_SYNC": "`1` stops the background Antigravity quota sync.",
}
HEAD = "| Variable | What it does | Read in |\n|:---|:---|:---|\n"


def _scan() -> dict[str, set[str]]:
    where: dict[str, set[str]] = defaultdict(set)
    for p in sorted(SRC):
        if p.is_file():
            for v in VAR.findall(p.read_text(encoding="utf-8", errors="replace")):
                where[v].add(p.relative_to(ROOT).as_posix())
    return where


def _row(v: str, files: set[str]) -> str:
    shown = ", ".join(f"`{f}`" for f in sorted(files)[:3]) + (" …" if len(files) > 3 else "")
    return f"| `{v}` | {WHAT.get(v, '')} | {shown} |"


def render() -> str:
    where = _scan()
    current = [_row(v, fs) for v, fs in sorted(where.items()) if v.startswith("RAT_")]
    # A WAKEUP_X with a RAT_X twin is an alias: the RAT_ row covers it.
    older = [_row(v, fs) for v, fs in sorted(where.items())
             if v.startswith("WAKEUP_") and "RAT_" + v[len("WAKEUP_"):] not in where]
    text = ("# Configuration\n\nGenerated by `tools/gen_config_doc.py`; do not edit by hand.\n"
            "Environment variables the code reads. Switches are on unless set to `0`, `false`, `no` or `off`.\n"
            "Where a `WAKEUP_*` name has a `RAT_*` twin (`RAT_STATE_DIR`, `RAT_ORDER`, ...), the old name is read "
            "only when the new one is unset.\n\n" + HEAD + "\n".join(current) + "\n")
    if older:
        text += "\n## Older names\n\nSettings that still have only their `WAKEUP_*` name.\n\n" + HEAD + "\n".join(older) + "\n"
    return text


def main(argv: list[str], out: Path = OUT) -> int:
    text = render()
    if "--check" not in argv:
        out.write_text(text, encoding="utf-8")
        return 0
    current = out.read_text(encoding="utf-8") if out.exists() else ""
    if current == text:
        return 0
    import difflib
    sys.stdout.writelines(difflib.unified_diff(
        current.splitlines(keepends=True), text.splitlines(keepends=True),
        "docs/CONFIG.md (committed)", "docs/CONFIG.md (generated)"))
    print("\ndocs/CONFIG.md is out of date. Run: python tools/gen_config_doc.py", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
