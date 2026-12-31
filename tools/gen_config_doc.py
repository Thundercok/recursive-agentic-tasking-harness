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
    "RAT_CHAT_CAP": "Token cap of one chat before rat asks to trim or hand off. Default `180000` (`180k` works). "
                    "Claude chats stay at most `180000` and Ollama chats at `32000` whatever it says.",
    "RAT_AUTO_CONTINUE": "Extra rounds rat runs by itself, on the same conversation, when a turn stops at its cap. Default `1`; `0` turns it off.",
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
    "RAT_ALLOW_ROUTINE_OPUS": "`1` lets unpinned `opus` run on `light`/`routine` Claude turns instead of downgrading to `sonnet`.",
    "RAT_CLAUDE_DEFAULT_EFFORT": "Effort for Claude turns nobody set. Default `low` on `light`, `medium` otherwise; `cli` leaves it to the CLI.",
    "RAT_FAIL_STREAK": "Failed turns in a row before a lane's conversation is restarted. Default `3`; `0` is off.",
    "RAT_EXPLORE_HINT": "`0` drops the hint that asks Claude to send its look-ups together.",
    "RAT_GITHUB": "`0` stops adding GitHub context (via `gh`) to prompts.",
    "RAT_IMG_PREVIEW": "Inline image preview in the terminal; `0` turns it off.",
    "RAT_LADDER": "`big` (default) or `small` selects the model ladder profile; `0`/`off` turns it off.",
    "RAT_MAX_RUN_COST_USD": "Cost of one run above which a backfilled cost is treated as wrong; `0` disables.",
    "RAT_CLAUDE_LOOP_LIMIT": "Claude turn stops after this many identical tool calls in a row (a stuck loop). "
                             "Default `4`; `0` never stops it.",
    "RAT_OLLAMA_COMMANDS": "Programs the Ollama tool loop's `run_command` may start besides its built-in allow-list, "
                           "comma-separated (`deno test,just`); `*` lets it run any shell command.",
    "RAT_PREWARM": "`1` loads the local Ollama model and the radar index in the background when the shell starts.",
    "RAT_PROJECTS_ROOT": "Web Desk: one more folder whose files preview, download and reveal may open (not the projects "
                         "folder; that is `RAT_PROJECTS_DIR`).",
    "RAT_LOOP_LIMIT": "Used when `RAT_CLAUDE_LOOP_LIMIT` is not set.",
    "RAT_LINKS": "`0` prints file paths as plain text instead of terminal links.",
    "RAT_DESK_PORT": "Desktop app build (`tools/build_desktop_app.sh`): the port its Web Desk listens on. Default `3000`.",
    "RAT_APP_DIR": "Desktop app build (`tools/build_desktop_app.sh`): where the app is written. Default `/Applications/RAT Desk.app`.",
    "RAT_API_TOKEN": "Web Desk: when set, every `/api` request needs it (`Authorization: Bearer ...`); open the "
                     "desk once as `http://host:port/#token=<token>`. Set it before `HOST` leaves loopback.",
    "RAT_ALLOW_NO_TOKEN": "Web Desk: `1` starts the server off loopback with no `RAT_API_TOKEN` (it refuses otherwise).",
    "RAT_STUB_MODE": "Web Desk: `1` answers with simulated replies, no agent CLI or API key needed.",
    "RAT_PYTHON_BIN": "Web Desk: Python that runs `-m rat`. Default: the checkout's `.venv`, else `python3`.",
    "RAT_DESK_WORKER": "Web Desk: `0` runs every short route in a new Python process instead of the long-lived `python -m rat.desk --serve` workers.",
    "RAT_DESK_WORKERS": "Web Desk: how many long-lived route workers run at once. Default `2` (at most 8).",
    "RAT_CLI_ENTRY": "Web Desk: a different rat entry point to run instead of `-m rat`.",
    "RAT_ALLOWED_HOSTS": "Web Desk: extra host names it answers to (comma-separated), besides loopback and `HOST`.",
    "RAT_FIX_CHECK": "`0`: when the project check (`/check`) fails after a turn, do not give the agent one more turn "
                     "to fix it.",
    "RAT_ESCALATE_CHECK": "`0`: when the fix turn fails the check too, do not try once more on another lane.",
    "RAT_LOOP_TOKEN_BUDGET": "No escalation to another lane once a turn's attempts spent this many tokens. "
                             "Default `400000`.",
    "RAT_CLAUDE_HELPERS": "`1` adds the Haiku `scout` and `runner` subagents on non-Haiku Claude turns. Default off.",
    "RAT_CLAUDE_MCP": "`1` lets Claude turns load all your MCP servers, not only the project's `.mcp.json`.",
    "RAT_CLAUDE_USER": "`1` lets Claude turns load your user-level Claude settings too (your CLAUDE.md is always kept).",
    "RAT_CLAUDE_STREAM_INPUT": "`0` stops sending a message you type during a Claude turn into that running turn.",
    "RAT_TURN_TOKEN_CAP": "Safety stop: tokens one turn may use (default 100k/400k/400k for a light/routine/complex task, 80k/300k/300k on the ladder; `0` disables). "
                          "Enforced on agy turns.",
    "RAT_MAX_MODEL_CALLS": "Safety stop: model calls one turn may make (default 15/40/40 for a light/routine/complex build task, 20 for ask/plan/architect; `0` disables). "
                           "Enforced on agy turns.",
    "RAT_CONTEXT_POLICY": "`0` stops rat from starting a fresh agent conversation when resuming the old one would "
                          "cost more (idle cache, bloated thread).",
    "RAT_CACHE_TTL_SECONDS": "How long an idle agent conversation counts as cached. Default `3600` for Claude, "
                             "`300` for other lanes.",
    "RAT_ROTATE_TOKENS": "Context size at which a resumed Claude conversation of a chat starts fresh. Default `160000`; `0` never.",
    "RAT_SUB_ROTATE_TOKENS": "The same for a sub-chat. Default `80000`.",
    "RAT_BRAINSTORM_ROTATE_TOKENS": "The same for a home or brainstorm chat. Default `120000`.",
    "RAT_BANDIT_COST": "Learned router: how much a lane's token cost counts against its success rate. Default `0.3`.",
    "RAT_BANDIT_DECAY": "Learned router: how fast old outcomes are forgotten (0.5-1). Default `0.98`.",
    "RAT_NO_SKILLS": "`1` disables injecting matched learned verified skills into turn prompts.",
    "RAT_SCOPED_CHECK": "`0` disables narrowing unfiltered test suites to files touched in the turn's diff (default `1`).",
    "RAT_AUTO_ARCHITECT": "`0` disables the automatic Top-Brain Architect -> Workhorse Builder pass on complex unpinned build tasks (default `1`).",
    "RAT_REPO_DIGEST": "`0` disables injecting the cache-stable Zone-A repository architecture digest (default `1`).",
    "RAT_AUTO_LESSONS": "`0` disables recording and injecting concise lessons from user corrections per project (default `1`).",
    "RAT_OLLAMA_TOOLS": "`0` runs Ollama via the CLI (`ollama run`) instead of the `/api/chat` tool loop.",
    "RAT_ANTIGRAVITY_BRAIN_DIRS": "Folders with Antigravity transcripts for the quota estimate (`:`-separated), "
                                  "when they are not in the usual places.",
    "RAT_REPLY_STYLE": "Text put before every agent prompt (answer-first, short replies by default); "
                          "set it empty to send none.",
    "RAT_NO_DIET": "`1` turns the token diet (slicing, radar, log compression) off.",
    "RAT_NO_ASSIST": "`1` stops the shell from offering to answer a prompt locally.",
    "RAT_LIVE_STEPS": "`1` prints every tool call in the scrollback as it happens.",
    "RAT_NO_TITLE": "`1` stops rat from setting the terminal title.",
    "RAT_NO_QUOTA_SYNC": "`1` stops the background Antigravity quota sync.",
}
# Not settings: rat sets these for the commands it starts (hooks, jobs, the Web Desk's Python).
SET_BY_RAT = {
    "RAT_AGENT": "Hooks: the lane that ran the turn.",
    "RAT_VERDICT": "Hooks: the turn's verdict (`verified`, `low` or `rejected`).",
    "RAT_HOOK_EVENT": "Hooks: the event that ran the hook (`on_turn_complete`, `before_apply`, `on_verify_fail`).",
    "RAT_JOBS_DIR": "Jobs: where `rat job` keeps its records (an agent's turn gets the chat's; default `<state dir>/jobs`).",
    "RAT_JOB_PROJECT": "Jobs: the project of the chat that started the job.",
    "RAT_JOB_CHAT": "Jobs: the chat the result is sent back to.",
    "RAT_JOB_OWNER": "Jobs: the rat process that started the job.",
    "RAT_EMIT_EVENTS": "Web Desk: makes `python -m rat` stream its progress as events.",
    "RAT_SUBSHELL": "`/sh`: `1` in the shell rat opens (and `WAKEUP_SUBSHELL`), so a prompt can show it is rat's.",
}
HEAD = "| Variable | What it does | Read in |\n|:---|:---|:---|\n"


# Prefixes the code matches (`startswith("RAT_JOB")`), not variables of their own.
PREFIXES = {"RAT_JOB"}


def _scan() -> dict[str, set[str]]:
    where: dict[str, set[str]] = defaultdict(set)
    for p in sorted(SRC):
        if p.is_file():
            for v in VAR.findall(p.read_text(encoding="utf-8", errors="replace")):
                if v not in PREFIXES:
                    where[v].add(p.relative_to(ROOT).as_posix())
    return where


def _row(v: str, files: set[str]) -> str:
    shown = ", ".join(f"`{f}`" for f in sorted(files)[:3]) + (" …" if len(files) > 3 else "")
    return f"| `{v}` | {WHAT.get(v) or SET_BY_RAT.get(v, '')} | {shown} |"


def render() -> str:
    where = _scan()
    current = [_row(v, fs) for v, fs in sorted(where.items()) if v.startswith("RAT_") and v not in SET_BY_RAT]
    set_by_rat = [_row(v, fs) for v, fs in sorted(where.items()) if v in SET_BY_RAT]
    # A WAKEUP_X with a RAT_X twin is an alias: the RAT_ row covers it.
    older = [_row(v, fs) for v, fs in sorted(where.items())
             if v.startswith("WAKEUP_") and "RAT_" + v[len("WAKEUP_"):] not in where]
    text = ("# Configuration\n\nGenerated by `tools/gen_config_doc.py`; do not edit by hand.\n"
            "Environment variables the code reads. For an on/off setting, `0` turns it off (some also take `false`, "
            "`no` or `off`, but only `0` works for every one).\n"
            "Where a `WAKEUP_*` name has a `RAT_*` twin (`RAT_STATE_DIR`, `RAT_ORDER`, ...), the old name is read "
            "only when the new one is unset.\n\n" + HEAD + "\n".join(current) + "\n")
    if older:
        text += "\n## Older names\n\nSettings that still have only their `WAKEUP_*` name.\n\n" + HEAD + "\n".join(older) + "\n"
    if set_by_rat:
        text += ("\n## Set by rat\n\nNot settings: rat puts these in the environment of the hooks, jobs and processes "
                 "it starts, so they can read them.\n\n" + HEAD + "\n".join(set_by_rat) + "\n")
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
