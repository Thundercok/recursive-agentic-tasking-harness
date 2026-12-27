# RAT: Recursive Agentic Tasking

RAT takes a prompt, picks an agent CLI for it, runs the task and verifies the result. In the shell, when the project check you set with `/check <command>` fails after a turn, the agent gets one more turn to fix it.
A task can spawn sub-tasks.

- **Route.** Fixed rules pick the lane (`RAT_ORDER`, quota floors, lane health). A Thompson-sampling bandit (`rat/learned_router.py`) learns from every turn but by default only logs the lane it would have picked (`shadow`); it routes only after `rat router learned` or `RAT_ROUTER=learned`.
- **Run.** Adapters for Claude Code, Antigravity and Ollama (routed automatically) and the Gemini CLI (pin it with `--agent gemini`). Codex is a placeholder and cannot run tasks yet. In a git repo, agents can race in parallel worktrees.
- **Verify.** A rule-based verifier (`rat/verifier.py`) checks the agent's claims against its raw output and the git diff: a test-pass claim needs a passing test run in the log, a named file must be in the diff, a cited number must appear in the log. `verified` means nothing was contradicted, not that tests ran; tests gate a result only when you set a project check (`/check <command>`, shell turns only). In a race, the best-scored verdict wins.
- **Track.** Chats are kept per project; quota readings, the run log and the router's stats are kept once for all projects.

Two front ends share the same Python package `rat`:

| Front end | Start |
|---|---|
| Terminal shell | `uv sync`, `tools/install_rat.sh`, then `rat` (see [Install](#install)) |
| Web Desk (React + Express) | `bun install && bun run dev`, then open http://127.0.0.1:3000 (see [Web Desk](#web-desk)) |

## Install

You need Python 3.11 or newer, [uv](https://docs.astral.sh/uv/) and git.
RAT does not bundle any agent: install at least one agent CLI and sign in to it the way its own docs say.

| Lane(s) | CLI on PATH | Notes |
|---|---|---|
| `agy-claude`, `agy-gemini`, `agy-orch`, `agy-cheap` | `agy` (Antigravity) | routed automatically |
| `claude` | `claude` (Claude Code) | routed automatically |
| `ollama` | `ollama` | local, no quota; pull the model first: `ollama pull qwen3:4b-instruct` |
| `gemini` | `gemini` (Gemini CLI) | not routed automatically; needs `GEMINI_API_KEY`; use `rat run --agent gemini ...` |
| `codex` | `codex` | placeholder, not implemented |

Then, from this checkout:

```sh
uv sync                    # creates .venv with rat's packages; the installer needs it
tools/install_rat.sh       # writes ~/.local/bin/rat (RAT_BIN_DIR changes where)
rat status                 # which agent CLIs rat found, and where it will route
```

If `install_rat.sh` prints `add to PATH`, run the `export` line it shows (and add it to your shell's rc file).
Without the launcher, run `uv run rat ...` (or `uv run python -m rat ...`) from the checkout instead of `rat ...`.
To remove the launcher: `tools/install_rat.sh --uninstall` (see [Uninstall and reset](#uninstall-and-reset)).

## Quick start

```sh
rat                          # the interactive shell in the current folder (/? lists commands)
rat -p myproject             # the shell in a project folder, or a project under ~/Documents/Github or ~/Projects
rat "explain this repo"      # one task, answer printed (free text is `rat run ...`)
rat -p myproject "add tests" # one task in that project
rat run --agent claude "fix the failing test"
git diff | rat run "review this diff"   # piped stdin is added to the task
rat history                  # recent runs and their verdicts
rat job run -- <command>     # a long command that outlives the turn; rat job list shows exit codes and logs
rat --help                   # every command; rat run --help for its options
```

Where a task runs:

- `rat run` inside a git repo works in a throwaway worktree (`.rat_worktrees/`), so your files do not change. When the agent changed something, rat prints the changed files, the command that applies them and the one that removes the worktree afterwards (the worktree has a detached HEAD, so no branch is left behind). Outside a git repo, or with `--no-worktree`, the agent edits the folder directly.
- `rat run` does not run the project check or hooks; shell turns do.
- `rat run` stops a task after `--timeout`; the message says so and how to give it longer.
- In the shell, `/ps` lists working chats and the processes rat started.
- In the shell, turns edit the project folder directly. One build turn at a time per repo: a second one waits in the queue and starts by itself. Turns that only read run at once, and `/bg <prompt>` runs beside the others in its own worktree.
- When another chat changed a file this turn is about in the last 24 hours, or a file one import away from it, the agent is told in one line.

## Settings and files

Settings are environment variables; [docs/CONFIG.md](docs/CONFIG.md) lists all of them, with what the common ones do.
A value rat cannot use (a typo in `RAT_ORDER`, `RAT_CHAT_CAP=abc`) is reported on stderr and the default is used.

| What | Where |
|---|---|
| State: chats, run log, quota readings, router | `~/.local/state/rat` (`RAT_STATE_DIR`; use an absolute path) |
| rat's own warnings | `<state dir>/rat.log` (`RAT_DEBUG=1` also prints them) |
| Keys for one project's agents (`/env set` in the shell) | `<project>/.env`, mode 600, added to `.gitignore` |
| Web Desk settings | `.env` and `.env.local` in this checkout (start from `.env.example`) |

Files rat reads from a project, all optional:

| File | What it is for |
|---|---|
| `RAT.md`, `.rat/instructions.md` or `AGENTS.md` | Standing instructions added to the shell's prompts in that project (the first file found, up to 2400 characters). |
| `~/.rat/instructions.md` | Not in a project: standing instructions for every project, added before the project's own (up to 1200 characters). |
| `.rat/hooks.json` | Shell commands run after a turn, e.g. `{"on_turn_complete": [{"cmd": "make lint", "when": "changed"}]}`; the events are `on_turn_complete`, `before_apply` and `on_verify_fail`, and a hook gets `RAT_AGENT`, `RAT_VERDICT` and `RAT_HOOK_EVENT`. |
| `.mcp.json` | The only MCP servers Claude turns load (`RAT_CLAUDE_MCP=1` loads yours too). |

## Web Desk

```sh
uv sync                     # the Web Desk runs `python -m rat` from .venv
bun install
bun run dev                 # http://127.0.0.1:3000
```

- `PORT` and `HOST` change the address. It binds to loopback by default, because the API can run agents and edit files.
- Reaching it from another machine or a tunnel: set `RAT_API_TOKEN` to a long random value first, then open the desk once as `http://<host>:<port>/#token=<that value>` (the browser remembers it). Without a token, the server refuses to start on a `HOST` off loopback (Cloud Run included); `RAT_ALLOW_NO_TOKEN=1` starts it anyway, with a warning.
- Reaching it from your phone over Tailscale: `tools/start_mobile.sh` binds to your Tailscale IP, saves a `RAT_API_TOKEN` in `.env.local`, keeps the Mac awake with `caffeinate`, and prints a one-tap link (and QR code when `qrencode` is installed).
- No agent CLI or API key yet? `RAT_STUB_MODE=1 bun run dev` answers with simulated replies, so you can try the interface.
- With `GEMINI_API_KEY` set (in the environment or `.env`), chat streams from Gemini; without it, chat runs your local agent through rat.
- For a built bundle: `bun run build`, then `NODE_ENV=production bun run start`.

## Troubleshooting

| You see | Do this |
|---|---|
| `rat: command not found` after installing | Add the launcher's folder to PATH: the `export PATH=...` line `install_rat.sh` printed. |
| `ModuleNotFoundError: No module named 'rich'` | `uv sync` in the checkout, then run `tools/install_rat.sh` again so the launcher uses `.venv`. |
| `no agent CLI that rat routes to is on PATH` | Install `agy`, `claude` or `ollama` (table above) and check with `rat status`. |
| `No supported agent CLI found on PATH` in the shell or Web Desk | Same as above. If you set `RAT_ORDER`, check it names lanes from the table. |
| `no key` next to `gemini` in `rat status` | Export `GEMINI_API_KEY`, or ignore it: the gemini lane is only used when pinned. |
| `can't write the state folder` | Fix that folder's permissions, or set `RAT_STATE_DIR` to a folder you can write. |
| An agent's edits are not in your files after `rat run` | They are in the worktree rat printed; run the `git ... | git apply` line it showed. |
| Web Desk page is `Cannot GET /` or never loads | Something else may hold the port: try `PORT=3100 bun run dev`. |

## Uninstall and reset

| To | Do |
|---|---|
| Remove the `rat` command | `tools/install_rat.sh --uninstall` (it removes only its own launcher). |
| Start over with no chats, run log, quota readings or router stats | Delete the state folder, `~/.local/state/rat` (or your `RAT_STATE_DIR`). |
| Forget one project's chats | Delete its folder under `<state dir>/sessions/` (the shell's `/chats` archives one chat at a time). |
| Remove worktrees a `rat run` kept | Run the `git ... worktree remove ...` line it printed. For all of them: delete `.rat_worktrees/` and run `git worktree prune` (worktrees from older rat versions also left a `rat-task/...` branch: `git branch -D` it). |
| Remove everything | The above, then delete this checkout. |

## Develop

```sh
uv sync                      # rich, prompt-toolkit, jsonschema, pillow, pytest
uv run python -m pytest -q        # whole suite, one process (same as CI)
uv run python tools/gen_config_doc.py --check   # docs/CONFIG.md is current
uvx ruff@0.17.7 check --select E9,F63,F7,F82,F811,F841,B006,B007,B012,B023,B904 rat tests   # the lint CI runs
bun run lint && bun run test && bun run build
```

CI (`.github/workflows/ci.yml`) is for milestones; day to day, run the local commands above.
If you add or rename a `RAT_*` variable, run `uv run python tools/gen_config_doc.py` to refresh `docs/CONFIG.md`; CI fails when it is stale.
To describe a setting there, add it to `WHAT` in that script.

## Status

Extracted from the Agent-P repo with history on 2026-12-15 (`rat_core` renamed to `rat`).
See [ARCHITECTURE.md](ARCHITECTURE.md) for the current repository layout and execution flow.
Failed experiments and dropped routes: [EXPERIMENTS](docs/EXPERIMENTS.md).
Other docs: [CONFIG](docs/CONFIG.md), [HARNESS_PLAN](docs/HARNESS_PLAN.md), [RESOURCE_POLICY](docs/RESOURCE_POLICY.md), [CONTRACT](docs/CONTRACT.md), [BACKLOG](docs/BACKLOG.md).

MIT license.

Made by Huỳnh Nhật Huy.
