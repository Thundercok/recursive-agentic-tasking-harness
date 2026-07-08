# RAT: Recursive Agentic Tasking

RAT takes a prompt, picks an agent CLI for it, runs the task in a git worktree, verifies the result, and retries if the check fails.
A task can spawn sub-tasks.

- **Route.** A learned router (a bandit) picks a lane per prompt. No fixed pipeline.
- **Run.** Adapters for Claude Code, Antigravity, Gemini, Codex and Ollama. Agents can race in parallel worktrees.
- **Verify.** A verifier decides which result wins.
- **Track.** Quota, vitals, run logs and chats are kept per project.

Two front ends share the same Python package `rat`:

| Front end | Start |
|---|---|
| Terminal shell | `tools/install_rat.sh`, then `rat` (runs `python -m rat`) |
| Web Desk (React + Express) | `bun install && bun run dev` |

## Develop

```sh
uv sync                      # rich, prompt-toolkit, jsonschema, pytest
uv run python -m pytest -q        # whole suite, one process (same as CI)
uv run python tools/gen_config_doc.py --check   # docs/CONFIG.md is current
bun run lint && bun run test && bun run build
```

If you add or rename a `RAT_*` variable, run `uv run python tools/gen_config_doc.py` to refresh `docs/CONFIG.md`; CI fails when it is stale.

## Agent-P

RAT does not need [Agent-P](https://github.com/Thundercok/agent-p) (the macOS desktop assistant that was split out of this code).
Two Web Desk routes, `/api/ask` and `/api/translate`, use Agent-P's local models when it is present:

- `RAT_AGENTP_PYTHON_BIN`: Python interpreter with Agent-P installed.
- `RAT_AGENTP_HOME`: Agent-P checkout used as the working directory.

Without them these routes use Gemini if `GEMINI_API_KEY` is set, and otherwise answer 503.

## Status

Extracted from the Agent-P repo with history on 2026-12-15 (`rat_core` renamed to `rat`).
See [ARCHITECTURE.md](ARCHITECTURE.md) for the current repository layout and execution flow.
Failed experiments and dropped routes: [EXPERIMENTS](docs/EXPERIMENTS.md).
Other docs: [HARNESS_PLAN](docs/HARNESS_PLAN.md), [RESOURCE_POLICY](docs/RESOURCE_POLICY.md), [CONTRACT](docs/CONTRACT.md).

MIT license.
