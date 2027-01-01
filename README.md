# RAT — Recursive Agentic Tasking

**One local-first harness to route, run, verify, and track coding-agent CLIs across all your repos.**

RAT takes a task, picks an agent lane (`agy`, `claude`, `ollama`, or pinned `gemini`), executes it with automatic isolation and token guards, checks the result against real tests and rules, and remembers every chat, cost, and quota reading in one place.

- **Verified by code, not vibes.** Every build turn walks a deterministic turn graph (`rat/flow.py`): rule check → project check → proof on the old code → bounded automatic fix.
- **Built for multi-project chaos.** Detached turn hosts survive `/reload` and crashes; `^O` sorts every chat across repos by *what needs you*; cross-chat search reaches RAT, Claude Code, and Antigravity.
- **Token-frugal by default.** Disk-backed resume deduplication, a Claude `PreToolUse` context-bomb shield, automatic thread rotation, `0`-token next-action Enter, and local Ollama triage.
- **Three front ends, one Python core (`rat`).** Use it in your terminal, in the Web Desk (desktop or phone PWA over Tailscale), or as a native macOS app.

```text
  prompt ──► route ──► do ──► rules ──► check ──► prove ──► proven ✓
                       │        │         │         │
                       ▼        ▼         ▼         ▼
                    continue   fix      fix     add_test
```

---

## Ways to Run RAT

| Front end | Start | Best for |
| :--- | :--- | :--- |
| **Terminal shell** | `uv sync && tools/install_rat.sh && rat` | Daily keyboard-driven work across repos, live streaming, `^O` inbox |
| **Web Desk (local)** | `bun install && bun run dev` → `http://127.0.0.1:3000` | Unified Work Graph & Project Map canvas, vitals, branch merge |
| **macOS Desktop App** | `tools/build_desktop_app.sh` → `/Applications/RAT Desk.app` | One-click launch from Spotlight (`Cmd+Space`) or `rat-desk` |
| **Mobile Web Desk (PWA)** | `tools/start_mobile.sh` (over Tailscale) | Checking runs, answering questions, and starting turns from your phone |

---

## Requirements & Supported Agent CLIs

You need **Python 3.11+**, [uv](https://docs.astral.sh/uv/), and **git**. For the Web Desk / Desktop App, you also need **Bun** (or Node.js).

RAT does **not** bundle any agent. Install at least one CLI below and sign in using its own docs:

| Lane(s) | CLI on `PATH` | Routing | Notes |
| :--- | :--- | :--- | :--- |
| `agy-claude`, `agy-gemini`, `agy-orch`, `agy-cheap` | `agy` (Antigravity) | Auto | Quota-tracked; supports warm sessions |
| `claude` | `claude` (Claude Code) | Auto | Default unpinned model is `haiku`; live steering via `stream-json`; `PreToolUse` context guard |
| `ollama` | `ollama` | Auto | Local, `0` quota; pull first: `ollama pull qwen3:4b-instruct` |
| `gemini` | `gemini` (Gemini CLI) | Manual pin | Needs `GEMINI_API_KEY`; use `rat run --agent gemini ...` |
| `codex` | `codex` | Manual pin or `RAT_ORDER` | Build turns, JSONL progress and session resume; uses the CLI's existing configuration |

Default routing order (`RAT_ORDER`): `agy-claude,agy-gemini,agy-orch,claude,ollama`. A Thompson-sampling bandit (`rat/learned_router.py`) logs outcomes in `shadow` mode by default; turn it on with `rat router learned` (or `RAT_ROUTER=learned`).

To select Codex, use `rat run --agent codex "your task"` or `/agent codex` in the shell. Codex can also be included in `RAT_ORDER`. The adapter currently supports build mode; ask, plan and architect modes return an explicit error. The CLI's own configuration determines whether it can edit the working directory. RAT's `max` effort maps to Codex's `xhigh`.

---

## Install

From this checkout:

```sh
uv sync                    # creates .venv with rat's Python dependencies
tools/install_rat.sh       # installs launcher at ~/.local/bin/rat (override with RAT_BIN_DIR)
rat status                 # verify detected CLIs, quota bars, and default route
```

If `install_rat.sh` prints an `add to PATH` line, add it to your shell rc file. Without the launcher, run `uv run rat ...` (or `uv run python -m rat ...`) from the checkout.

---

## Quick Start (CLI)

```sh
rat                          # interactive shell in current folder (/help lists commands)
rat -p myproject             # open shell in a project folder or known repo name
rat "explain this repo"      # one-shot task (free text runs `rat run ...`)
rat -p myproject "add tests" # one-shot task inside that project
rat run --agent claude "fix the failing test"
git diff | rat run "review this diff"    # piped stdin is appended to the task
rat tree "refactor auth module"          # try directly; if check fails, plan & run leaves in parallel
rat history                  # recent runs and verdicts
rat vitals                   # context health across Claude Code + Antigravity sessions
rat efficiency               # calls, tokens (actual vs estimated), retries, route reasons
rat clean                    # preview old raw logs, backups, and cache_dedup files (--yes deletes)
rat --help                   # full CLI reference
```

### Every CLI Subcommand

| Command | What it does |
| :--- | :--- |
| `rat` / `rat shell` | Open the interactive terminal shell (default) |
| `rat run [opts] "<task>"` | Run a one-shot routed or raced task (isolated worktree in git repos) |
| `rat tree "<goal>"` | Try directly; if the project check fails, split into steps and run leaves in parallel worktrees |
| `rat status` | Show runtimes, weekly/5h quota bars, and default route |
| `rat vitals` | Show Claude Code + Antigravity session context vitals |
| `rat efficiency` | Calls, actual vs estimated tokens, retries, and why each lane was picked |
| `rat router ...` | Learned router stats, order, mode (`order` / `shadow` / `learned`), and fit |
| `rat history` | Show recent runs and verdicts across all projects |
| `rat quota ...` | View or calibrate Antigravity/Claude lane quota |
| `rat evolve` | Analyze `runlog.jsonl` + corrections and propose a regression-gated improvement |
| `rat job run\|list\|cancel` | Long-running commands that outlive a turn and report back to their chat |
| `rat agents …` | Named agents: list, remember, recall, send, workers, stop, redirect, tasks |
| `rat eval ...` | Benchmark bug-fix tasks in `evals/tasks` across variants |
| `rat slim-chats` | Move oversized (>2 MB) diffs from old chat files into `raw/` patches |
| `rat clean [--days N] [--yes]` | Remove old raw logs, backups, `cache_dedup` files, images, and Desk attachments no chat mentions (dry-run by default) |

### Where Tasks Edit Files

- **`rat run` / races** inside a git repo run in a detached throwaway worktree (`.rat_worktrees/`). When edits exist, RAT prints the changed files, the `git ... | git apply` command to apply them, and the `worktree remove` command. Outside a repo or with `--no-worktree`, it edits directly.
- **Shell turns** edit the project folder directly — **one build turn at a time per repo**. A second build turn queues automatically; read-only turns run immediately, and `/bg <prompt>` runs in its own worktree.
- **Cross-chat coupling awareness:** if another chat modified the same file (or one import away) in the last 24 hours, RAT tells the agent in one line.
- **`rat run`** does not run the project check or hooks; **shell turns** do.

---

## Terminal Shell Highlights

### Everyday Commands (`/help`)

| Command | Action |
| :--- | :--- |
| `/run <task>` | Run one build turn (same as `/build <task>`) |
| `/tree <goal>` | Try directly; if check fails, plan once and run steps live (`--split`, `resume <id>`, `list`) |
| `/diff` / `/undo` | Inspect or revert the last turn's changes |
| `/retry` | Re-run the last prompt (`/r`) |
| `/budget <cap>` | Set chat token cap (`/budget 200k · off · mode ask\|downgrade\|block`) |
| `/model` / `/agent` | Pick model, lane, mode, or effort |
| `/switch` (`^O`) | Jump across every project's chats, sorted by *asks → error → unread → working → ready* |
| `/settings` | Inspect this chat's active settings and the command that changes each |
| `/help [all \| <word>]` | Show everyday 10, all 42 listed commands, or search unlisted commands |

### Keys & Power Moves

- **`⇧Tab`** cycles mode (`auto`, `build`, `plan`, `architect`, `ask`).
- **`^O`** opens the needs-you chat switcher across all projects.
- **`0` at a question box (`<ask>`)** starts a **go-on order** (`go on until done, max 300k`) so RAT keeps taking safe steps inside your limits (max 3 go-ons) and comes back once done or when it needs your yes.
- **`Enter` on an empty prompt** triggers the predicted *one next thing* (0 tokens, learned from your habits).
- **`^V` (or drag-and-drop)** pastes a screenshot/image directly into your prompt; pasted tasks are titled by their first line.
- **`@file`** attaches files (with Tab completion and surgical slicing); **`!cmd`** runs a shell command; **`^X^E`** opens `$EDITOR`; **`^C`** stops a running turn.

<details>
<summary><b>All 42 Listed Slash Commands</b></summary>

| Category | Commands |
| :--- | :--- |
| **Turn (12)** | `/run`, `/plan`, `/ask`, `/retry`, `/cancel`, `/queue`, `/diff`, `/undo`, `/apply`, `/why`, `/check`, `/tree` |
| **Verify & rules (2)** | `/graph` (`map` prints the full edge table), `/correct` (`<text>`, `list`, `rm N`) |
| **Chats (9)** | `/switch`, `/new`, `/archive`, `/unarchive`, `/rename`, `/log`, `/search` (also searches Claude Code & Antigravity), `/handoff`, `/rewind` |
| **Model & quota (8)** | `/agent`, `/model`, `/effort`, `/ladder`, `/quota`, `/cost`, `/budget`, `/allow` |
| **Project (3)** | `/p`, `/env`, `/open` |
| **Shell (8)** | `/ps`, `/settings`, `/status`, `/notify`, `/reload` (keeps running turns alive!), `/clear`, `/help`, `/quit` |

Many legacy/niche commands (`/bg`, `/race`, `/sub`, `/trim`, `/doctor`, `/recall`, `/gh`, `/router`, `/skills`, `/state`, `/sleep`, etc.) remain available when typed and searchable via `/help <word>`. Retired commands (`/turbo`, `/bench`, `/split`, `/verify`, `/commit`, `/review`, etc.) print what to use instead and spend zero tokens.

</details>

---

## How Verification, Rules & Token Saving Work

- **Turn Graph (`rat/flow.py`, `rat/turn_flow.py`):** Code—not the model—chooses the next step after every attempt. Possible endings: `proven`, `passed`, `not checked`, `failed`, `stopped`, `cancelled`, or `answered`; with a go-on order also `done` or `needs you`. View the path with `/graph` or summarize history with `uv run python tools/flow_report.py`.
- **Verifier (`rat/verifier.py`):** Checks claims in the reply against stdout and the git diff. `verified` means nothing was contradicted—not that tests ran. Real test gating happens via the project check (`/check`).
- **Auto-Check & Proof:** When a repo has a runnable check (`rat/check_finder.py`), build turns run it (unless `/check off` or consistently >120 s) and ignore pre-existing red tests. For fast checks (<30 s), `rat/proof.py` re-runs changed tests on the old code to prove they fail without your fix.
- **Deterministic Rules (`.rat/rules.json`):** Pattern and import bans checked on every added line of a turn. `/correct <what was wrong>` turns a correction into a rule (verified to match the diff before saving).
- **Token Diet:**
  - **Context-bomb shield (`rat/context_guard.py`):** Claude `PreToolUse` hook blocks unwindowed `Read` or `cat` of files >64 KB (>32 KB for `.jsonl` and lockfiles).
  - **Persistent resume dedup:** `cache_dedup/` remembers sent instructions, ledger state, and radar symbols across detached `turn_host` processes.
  - **Quiet warm threads & rotation:** Skips speculative Repo Radar on short steering turns (`<48` chars) and rotates stale/bloated threads (`RAT_ROTATE_TOKENS`, `RAT_CACHE_TTL_SECONDS`, `RAT_FAIL_STREAK`).
  - **Zero-token helpers:** Local command intercepts, `0`-token next-action prediction, and `ollama` summaries/handoffs.

---

## Web Desk, Desktop App & Mobile

```sh
uv sync        # Web Desk invokes `python -m rat` from .venv
bun install
bun run dev    # http://127.0.0.1:3000
```

For a production build:

```sh
bun run build
NODE_ENV=production bun run start
```

What's inside the Web Desk:
- **Unified Work Graph & Project Map canvas:** See repos, capability dependencies (AST import edges + diff-tied chats), and active work threads on one pannable canvas.
- **`/tree` is terminal-only for now:** the server has routes to list, resume, answer, pause and cancel trees (`/api/rat-core/trees…`), but no Desk page uses them yet. Run and watch `/tree` in the terminal shell or with `rat tree`.
- **Vitals, Health & Energy:** Per-chat health bars, turns left, what the next message will run with, and one-click *Run* for the predicted next action when the prompt box is empty.
- **Deep Archive & Anti-Clutter:** Shelved/binned archive state, ranking, and search across chats.
- **CLI State Diagnostics & Branch Merge panel:** Inspect live `rat` state and resolve branch merges from the UI.
- **Stubs mode:** Try the UI with zero CLIs or API keys via `RAT_STUB_MODE=1 bun run dev`. Stub replies are placeholders: no agent runs, and RAT does not save the chat. The sample workspace is preview-only and also saves nothing.

### macOS Desktop App

```sh
desktop/macos/build.sh
```

Builds the native **RAT Desk** app (Swift, AppKit and WKWebView, so it opens in its own window and never uses Chrome or another browser), signs it ad hoc, and installs it to `/Applications/RAT Desk.app`, where Spotlight (Cmd+Space) finds it. Use `desktop/macos/build.sh --no-install` to only build it into `desktop/macos/build/`. `tools/build_desktop_app.sh` now calls the same script. Needs the Xcode Command Line Tools (`swiftc`).

What the app does:

- **Starting the server.** On launch it checks `http://127.0.0.1:3000/api/health` (any HTTP answer, even a 401, means the server is up). If a server is already running, the app just connects to it. If not, it builds the frontend first when `dist-web/` is missing or older than the sources (`bun run build`, or `npm run build`), then starts `NODE_ENV=production PORT=3000 node_modules/.bin/tsx server.ts` from the repo as its own child process. Output goes to `~/.local/state/rat/desktop-app.log`. While it waits, the window shows a small loading state.
- **Signing in.** It reads `RAT_API_TOKEN` from the repo's `.env.local` and loads `http://127.0.0.1:3000/#token=<token>`, the same as the old launcher.
- **Quitting.** Cmd+Q stops the server only if this app started it. A server that was already running keeps running. Cmd+W only hides the window; clicking the Dock icon brings it back.
- **Documents access.** The repo lives in `~/Documents`, which macOS protects. Because the app is signed with the stable bundle id `local.rat.desk`, macOS can ask once whether RAT Desk may access your Documents folder; click **Allow**. If the app still cannot read the repo, it asks Terminal to start the server, as the old launcher did. If the server still does not come up, the app shows an error with the log path.
- **Window and menus.** The window remembers its size and position. The menus are the standard ones: About, Quit, an Edit menu (so undo, copy and paste work in text fields), and View with Reload (Cmd+R), zoom in, out and actual size, Back and Forward. Links to other sites open in your default browser. File uploads and downloads use the normal macOS file dialogs.
- **Repo location.** The build writes the repo path into the app, so rebuild after moving the repo. You can also override it with `RAT_DESK_ROOT`, or with `defaults write local.rat.desk RepoRoot <path>`. `RAT_DESK_PORT` changes the port.

The previous launcher, which opened Chrome in `--app` mode, is kept at `~/.local/state/rat/RAT Desk (old launcher).app` after the first native install.

### Remote & Mobile Access (Tailscale)

- The server binds to `127.0.0.1` by default and **refuses to start off loopback without `RAT_API_TOKEN`** (override only intentionally with `RAT_ALLOW_NO_TOKEN=1`).
- Run **`tools/start_mobile.sh`** to bind to your Tailscale IPv4 address, generate/persist `RAT_API_TOKEN` in `.env.local` (mode `600`), keep your Mac awake with `caffeinate`, and print a one-tap link + QR code (with `qrencode`).
- Opening `http://<host>:<port>/#token=<RAT_API_TOKEN>` once saves the token in `localStorage` so mobile reloads stay signed in. Add the page to your phone's Home Screen for a standalone PWA experience.

---

## Configuration & Files

All settings are environment variables—see the generated reference in **[docs/CONFIG.md](docs/CONFIG.md)**. Invalid values are reported on `stderr` and fall back to defaults.

| What | Location |
| :--- | :--- |
| State (chats, run log, quotas, router, trees, jobs) | `~/.local/state/rat` (`RAT_STATE_DIR`) |
| Internal warnings | `<state dir>/rat.log` (`RAT_DEBUG=1` also prints to `stderr`) |
| Per-project agent keys (`/env set`) | `<project>/.env` (mode `600`, added to `.gitignore`) |
| Web Desk settings | `.env` and `.env.local` (start from `.env.example`) |

Optional per-project files read by RAT:

| File | Purpose |
| :--- | :--- |
| `RAT.md`, `.rat/instructions.md`, or `AGENTS.md` | Standing project instructions (first found, up to 2,400 chars) |
| `~/.rat/instructions.md` | Global instructions for every project (up to 1,200 chars) |
| `.rat/rules.json` | Deterministic pattern/import rules checked on added lines |
| `.rat/hooks.json` | Shell hooks for `on_turn_complete`, `before_apply`, `on_verify_fail` |
| `.mcp.json` | The only MCP servers Claude turns load (`RAT_CLAUDE_MCP=1` loads yours too) |

---

## Troubleshooting

| Symptom | Fix |
| :--- | :--- |
| `rat: command not found` | Add the folder printed by `tools/install_rat.sh` to `PATH`. |
| `ModuleNotFoundError: No module named 'rich'` | Run `uv sync` in the checkout, then re-run `tools/install_rat.sh`. |
| `no agent CLI that rat routes to is on PATH` | Install `agy`, `claude`, or `ollama` and verify with `rat status`. |
| `no key` next to `gemini` in `rat status` | Export `GEMINI_API_KEY`, or ignore (only used when pinned). |
| Server refuses to start off loopback | Set `RAT_API_TOKEN` (or use `tools/start_mobile.sh`). |
| Edits missing after `rat run` | They live in the detached worktree printed by RAT; run the shown `git ... \| git apply` line. |
| Port 3000 already in use | Try `PORT=3100 bun run dev`. |

---

## Uninstall & Reset

| Goal | Command / Action |
| :--- | :--- |
| Remove `rat` launcher | `tools/install_rat.sh --uninstall` |
| Wipe all state (chats, run log, quotas, router) | Delete `~/.local/state/rat` (or `$RAT_STATE_DIR`) |
| Reclaim disk from old raw logs & caches | `rat clean` (dry-run), then `rat clean --yes` |
| Remove leftover `rat run` worktrees | Delete `.rat_worktrees/` and run `git worktree prune` |

---

## Develop

```sh
# Python checks (same as CI)
uv sync
uv run python -m pytest -q
uv run python tools/gen_config_doc.py --check
uvx ruff@0.17.7 check --select E9,F63,F7,F82,F401,F811,F841,B006,B007,B012,B023,B904 rat tests

# Web Desk checks
bun run lint && bun run test && bun run build

# Parallel check script & scoreboard
./tools/check.sh
uv run --no-sync python tools/scoreboard.py
```

If you add or rename a `RAT_*` variable, run `uv run python tools/gen_config_doc.py` to refresh `docs/CONFIG.md` (CI fails when stale).

## Docs & Status

- [ARCHITECTURE.md](ARCHITECTURE.md) — module layout, execution flow, turn graph, `/tree`, state files
- [docs/CONFIG.md](docs/CONFIG.md) — complete environment variable reference
- [docs/EXPERIMENTS.md](docs/EXPERIMENTS.md) — measured costs, failed routes, and empirical decisions
- [docs/HARNESS_PLAN.md](docs/HARNESS_PLAN.md) · [docs/RESOURCE_POLICY.md](docs/RESOURCE_POLICY.md) · [docs/CONTRACT.md](docs/CONTRACT.md) · [docs/BACKLOG.md](docs/BACKLOG.md)

MIT License · Made by Huỳnh Nhật Huy.
