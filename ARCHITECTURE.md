# RAT Architecture

RAT is a local-first agent harness. It routes tasks to coding-agent CLIs, runs them (in an isolated Git worktree where step 4 below says so), verifies results, and records task state. A task may delegate subtasks.

## Components

| Component | Location | Responsibility |
|---|---|---|
| Python package | `rat/` | Routing, agent adapters, execution, verification, state, quota tracking, and terminal interface |
| Web Desk | `src/`, `server.ts`, `server/` | Browser interface and local Express API |
| Tests | `tests/` (Python), `*.test.ts` beside the code in `src/` and `server/` (Web Desk) | Python and web tests |
| Developer tooling | `tools/` | Setup, launch, and development scripts |

The Python package is named `rat`. The earlier `rat_core` name and the native Agent-P desktop application were part of the pre-split repository and are no longer the architecture of this project.

## Execution flow

1. A task enters through the terminal shell or Web Desk.
2. The router selects an agent lane using task and resource information.
3. The selected adapter invokes an installed agent CLI.
4. Where it runs: `rat run` and races use an isolated Git worktree when the folder is in a Git repo (changes stay there until applied); outside a repo, or with `--no-worktree`, the agent edits the folder directly. Shell turns edit the project folder directly, and move to a worktree only while another build turn runs in the same repo.
5. The verifier evaluates candidate results. Accepted output and execution metadata are recorded.

Adapters depend on the corresponding agent CLI being installed and configured. RAT does not bundle those external agents.
Routed automatically: `agy` (Antigravity lanes), `claude`, `ollama`, in the order of `RAT_ORDER`. The `gemini` lane runs only when pinned, and `codex` is a placeholder adapter.

## State

Everything RAT records lives in one folder, `~/.local/state/rat` unless `RAT_STATE_DIR` says otherwise: `wakeup_state.json` (projects, chats, settings), `sessions/`, `runlog.jsonl` (one row per model call), `routing.jsonl`, `router_bandit.json`, quota readings (`claude_limits.json`, `agy_limits.json`), `agy_models_cache.json` (the `agy models` list), `raw/` (each task's raw output), `jobs/` (`rat job` records and logs), `resets.jsonl` and `fail_streaks.json` (conversation restarts), `proposals/` (`rat evolve --propose`) and `rat.log` (swallowed warnings). A project's check command (`/check`) is kept with its chats under `sessions/`. Settings are environment variables, listed in [docs/CONFIG.md](docs/CONFIG.md).

## Web Desk

The Web Desk is a React/TypeScript client served by the local Express application. Its API bridges supported operations to the Python package. It is an interface to RAT, not a separate orchestration engine.

## Agent-P boundary

[Agent-P](https://github.com/Thundercok/agent-p) is a separate native macOS assistant. RAT can optionally call its local model-backed routes when configured, but RAT does not require Agent-P to run its core harness.

## Development checks

Run the Python suite in one process, as CI does:

```sh
uv sync
uv run python -m pytest -q
uv run python tools/gen_config_doc.py --check
uvx ruff@0.17.7 check --select E9,F63,F7,F82,F811 rat tests
```

Run Web Desk checks:

```sh
bun install
bun run lint
bun run test
bun run build
```

See [README.md](README.md) for setup and capabilities. See [docs/CONTRACT.md](docs/CONTRACT.md), [docs/HARNESS_PLAN.md](docs/HARNESS_PLAN.md), and [docs/RESOURCE_POLICY.md](docs/RESOURCE_POLICY.md) for focused design notes.
