"""Slash command catalogue shown in help and the completer."""
from __future__ import annotations


SLASH_COMMANDS: tuple[tuple[str, str], ...] = (
    # Turn (12)
    ("/run", "do a task now: one build turn (/run <task>), the same as /build <task>"),
    ("/plan", "plan mode: read-only, the agent proposes steps (/plan <prompt>)"),
    ("/ask", "ask mode: read-only questions (/ask <prompt>)"),
    ("/retry", "send the last prompt again (/r)"),
    ("/cancel", "stop the running turn in this chat (^C on an empty prompt)"),
    ("/queue", "queued messages: /queue · add · steer · run · rm N · clear"),
    ("/diff", "the last turn's diff, or the working tree's"),
    ("/undo", "revert the files the last turn changed"),
    ("/apply", "review and merge a worktree's changes"),
    ("/why", "the last turn's claims RAT could not back up"),
    ("/check", "command rat runs after build turns (/check yes · <cmd> · run · last · off · all)"),
    ("/tree", "try a task directly; if its check fails, plan once and run the leaves (/tree [--split] <task> | resume <id> | list)"),
    # Verification & rules (2)
    ("/graph", "how the last turn went, step by step (/graph map: the whole turn graph)"),
    ("/correct", "turn a correction into a rule checked on every later turn (/correct <text> · list · rm N)"),
    # Chats (9)
    ("/switch", "jump to another chat: running, unread or ready (^O)"),
    ("/new", "new chat in this project"),
    ("/archive", "archive this chat (it can be restored)"),
    ("/unarchive", "restore the last archived chat"),
    ("/rename", "rename this chat"),
    ("/log", "read earlier turns in full (/log N, default 10)"),
    ("/search", "find words in this project's chats and notes, Claude Code and Antigravity (/search [--all] <words>)"),
    ("/handoff", "summarize this chat with Ollama and continue in a fresh one"),
    ("/rewind", "remove the last N turns from the chat and the model's memory (/rewind [N])"),
    # Model & quota (8)
    ("/agent", "pick agent, model, mode or effort"),
    ("/model", "pick the model for this agent"),
    ("/effort", "pick reasoning effort: low · medium · high · xhigh · max"),
    ("/ladder", "model ladder: starts cheap, climbs on its own up to the ceiling (/ladder big · small · off · top · cap)"),
    ("/quota", "quota screen: left, reset and recovery time (sync or set by hand)"),
    ("/cost", "dollars per day and model from the run log (/cost [days · backfill · resets], default 7)"),
    ("/budget", "this chat's token cap: /budget 200k · off · mode ask|downgrade|block"),
    ("/allow", "allow what agy blocked in the last turn"),
    # Project (3)
    ("/p", "switch project or browse folders"),
    ("/env", "project .env: list keys · set KEY (hidden) · rm KEY · edit"),
    ("/open", "open a changed file in $EDITOR (/open N, or path[:line])"),
    # Shell (8)
    ("/ps", "working chats and the agent processes behind them"),
    ("/settings", "this chat's settings, and the command that changes each"),
    ("/status", "agents, quota and chats at a glance"),
    ("/notify", "desktop banner when a background chat finishes, fails or needs you (/notify status)"),
    ("/reload", "restart RAT in this chat; running turns keep going"),
    ("/clear", "clear the screen"),
    ("/help", "keys, quota details and commands"),
    ("/quit", "quit RAT"),
)

# Commands that still work when typed and are found by `/help <word>`, but are omitted from `/help all` and bare `/`.
UNLISTED: tuple[tuple[str, str], ...] = (
    ("/-", "back to the previous chat, like `cd -` (Ctrl-^)"),
    ("/build", "build mode: the agent may edit (/build <prompt> to send one)"),
    ("/architect", "architect mode: read-only design talk (/architect <prompt>)"),
    ("/mode", "pick a mode (⇧Tab cycles)"),
    ("/steer", "steer the active run (live for Claude stream-json, or stop & resume)"),
    ("/race", "run 2+ agents on the same prompt, each in its own worktree (/race a,b <prompt>)"),
    ("/steps", "show every step of the last turn"),
    ("/replay", "inspect a turn: prompt sent, tool calls, diff (/replay [N] [prompt · tools · diff])"),
    ("/assist", "check a prompt locally before sending it (on/off)"),
    ("/pin", "pick files and notes to send with the next prompt"),
    ("/lean", "start agents without their slash commands, to save tokens (on/off)"),
    ("/diet", "tokens saved so far (/diet on · off · reset)"),
    ("/raw", "bypass automatic token diet for one turn (/raw <prompt>)"),
    ("/branch", "show current and local git branches, or switch (/branch [name])"),
    ("/do", "act on the last reply: set a key, run a command, edit a file, open a link (/do N)"),
    ("/f", "find any project file and open it (/f [words])"),
    ("/skills", "learned verified skills: /skills [list · show N · rm N · clear]"),
    ("/state", "this chat's notes: rules, decisions, tasks (+rule · +dec · +task · done)"),
    ("/health", "how healthy this chat's context is, and what to do about it"),
    ("/trim", "drop old tool output from this chat (no quota)"),
    ("/doctor", "fix a long, stuck or looping chat in one key"),
    ("/fix-chat", "health & repair hub: /fix-chat [health · trim · rewind · handoff · plan]"),
    ("/bg", "run a prompt in a background worktree (/bg <prompt>), or list jobs"),
    ("/sub", "hand one job to a small subchat; its result lands here (/sub <task>)"),
    ("/projects", "read-only cross-repo file browser (/projects [id] [path], blocks secrets)"),
    ("/gh", "this project's GitHub repo, latest CI runs and open PRs (in ~/github: every project's repo)"),
    ("/router", "learned routing: /router [stats · order · shadow · learned · fit · reset]"),
    ("/route", "show or set lane, model and effort in one line (/route auto · /route claude sonnet-5-5 high)"),
    ("/p add", "add this folder (or a path) to the projects"),
    ("/p rm", "remove a project from the list"),
    ("/sh", "open your $SHELL here; `exit` comes back (or bare `!`)"),
    ("/cd", "change folder and remember it as a project"),
    ("/inbox", "open a chat with no project (~/github/_inbox)"),
    ("/dock", "bottom status bar density: /dock [compact · full]"),
    ("/ref", "browse any file or folder and add it to your prompt (@ + Tab for repo files)"),
    ("/c", "switch or archive chats in this project"),
    ("/chats", "chats hub: /chats [query · archived · recall · unarchive · list · new]"),
    ("/archived", "browse, restore or reuse archived chats"),
    ("/recall", "bring an archived, Claude Code or Antigravity chat into this one (/recall [words])"),
    ("/history", "the last 10 runs in every project: verdict, agent, time"),
    ("/help all", "show all listed commands and hotkeys"),
    ("/tasks", "list active /tree tasks"),
    ("/sleep", "drain active turns, park all chats & exit (/sleep [seconds], alias /park)"),
)

ALL_COMMANDS: tuple[tuple[str, str], ...] = (*SLASH_COMMANDS, *UNLISTED)

# Commands that are gone, with what to use instead. Typing one says so and sends nothing.
REMOVED: dict[str, str] = {
    "/turbo": "press 0 at a question: RAT goes on by itself, inside limits you see first",
    "/bench": "use /race",
    "/brainstorm": "use /ask",
    "/observe": "use /switch",
    "/send": "use /switch, then type it there",
    "/split": "use /tree",
    "/verify": "use /check",
    "/prdraft": "ask for it in a prompt",
    "/commit": "ask for it in a prompt",
    "/review": "ask for it in a prompt",
    "/img": "use /open",
}

# What plain /help shows: the ten commands for every day. `/help all` prints SLASH_COMMANDS, and typing `/` at the
# prompt searches all of them (these ten first).
DEFAULT_HELP: tuple[tuple[str, str], ...] = (
    ("/run", "do a task now: one build turn (/run <task>)"),
    ("/tree", "try a task; if its check fails, plan it and run the steps live"),
    ("/diff", "see what changed"),
    ("/undo", "revert the last turn's edits"),
    ("/retry", "run the last prompt again"),
    ("/budget", "this chat's token cap (/budget 200k · off)"),
    ("/model", "pick the model"),
    ("/switch", "switch chats (^O)"),
    ("/settings", "this chat's settings, and the command that changes each"),
    ("/help", "this list · /help all · /help <word>"),
)
HELP_KEYS: tuple[tuple[str, str], ...] = (
    ("⇧Tab", "mode"),
    ("^O", "chats"),
    ("/", "search"),
    ("^X^E", "editor"),
    ("!cmd", "shell"),
    ("@file", "attach"),
)
EDIT_KEYS = "^A ^E ^P ^N ^F ^G ^X ^T edit as in your shell"
