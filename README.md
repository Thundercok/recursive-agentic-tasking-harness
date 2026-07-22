# RAT: Recursive Agentic Tasking

RAT takes a prompt, picks an agent CLI for it, runs the task and verifies the result. In the shell, when the project check you set with `/check <command>` fails after a turn, the agent gets one more turn to fix it.
A task can spawn sub-tasks.

- **Route.** A tier-aware policy selects among installed agent CLIs. A contextual bandit learns from outcomes and token cost; `shadow` mode is the default, while learned routing is opt-in.
- **Run.** Adapters for Claude Code, Antigravity and Ollama (routed automatically) and the Gemini CLI (pin it with `--agent gemini`). Codex is a placeholder and cannot run tasks yet. `rat run` and races use isolated worktrees inside Git repositories; interactive shell turns normally edit the project directly.
- **Decompose.** An experimental recursive solver can split a task into bounded subtasks and solve them through the same planner/runner/verifier path. Nested-split tests exist; the real task-tree evaluation has not yet been rerun.
- **Control context and tokens.** Token Diet tools reduce repeated prompt material, while a cache- and health-aware context controller chooses whether to keep, reset, or isolate a conversation.
- **Verify.** A verifier checks candidate results against execution evidence; project checks are a separate shell feature.
- **Track.** Chats are kept per project; quota readings, per-call usage, the run log and router statistics are stored centrally.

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

- `rat run` inside a git repo works in a throwaway worktree (`.rat_worktrees/`), so your files do not change. When the agent changed something, rat prints the changed files, the command that applies them and the one that removes the worktree and its `rat-task/...` branch afterwards. Outside a git repo, or with `--no-worktree`, the agent edits the folder directly.
- `rat run` does not run the project check or hooks; shell turns do.
- `rat run` stops a task after `--timeout`; the message says so and how to give it longer.
- In the shell, `/ps` lists working chats and the processes rat started.
- In the shell, turns edit the project folder directly; a build turn moves to a worktree only while another turn is running in the same repo.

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

## Recursive tasking, context control, and token economy

The recursive solver in rat/recursive.py models a task as either a direct leaf or a bounded split into subtasks. Subtasks pass through the same solve path, with limits on depth, total nodes, and replans. Nested-split tests are present, but the real task-tree evaluation has not yet been rerun; treat this as an implemented experimental path, not a validated performance claim.

The resource controls are separate mechanisms:

- **Learned routing:** a contextual Thompson-sampling bandit learns lane success and token cost by task tier. shadow is the default and logs recommendations without changing routes; learned is opt-in after warm-up.
- **Context lifecycle:** the controller compares estimated keep-versus-reset cost and can keep a thread, cold-reset it, surgically reset it, or isolate a subchat using cache warmth, topic overlap, expected call fanout, and chat health.
- **Token Diet:** deduplication, multilingual slicing, repository radar, log compression, lean-skill stripping, local intercepts, and handoff compaction.
- **Run ledger:** rat efficiency reports per-call usage and routing information. Cache reads are not counted as saved tokens.

The resource-policy benchmark used stubbed routes. Provider token/cost savings and routine-task answer quality have not been measured in live comparative runs. See [RESOURCE_POLICY](docs/RESOURCE_POLICY.md) and [EXPERIMENTS](docs/EXPERIMENTS.md) for measurements, failures, and limits.

## Web Desk

```sh
uv sync                     # the Web Desk runs `python -m rat` from .venv
bun install
bun run dev                 # http://127.0.0.1:3000
```

- `PORT` and `HOST` change the address. It binds to loopback only, because the API can run agents and edit files and has no login.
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
| Remove worktrees a `rat run` kept | Run the `git ... worktree remove ... && git ... branch -D ...` line it printed. For all of them: delete `.rat_worktrees/`, run `git worktree prune`, then `git branch -D` each `rat-task/...` branch. |
| Remove everything | The above, then delete this checkout. |

## Develop

```sh
uv sync                      # rich, prompt-toolkit, jsonschema, pillow, pytest
uv run python -m pytest -q        # whole suite, one process (same as CI)
uv run python tools/gen_config_doc.py --check   # docs/CONFIG.md is current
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

