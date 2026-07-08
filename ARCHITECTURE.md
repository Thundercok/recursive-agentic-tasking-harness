# RAT Architecture

RAT is a local-first agent harness. It routes tasks to coding-agent CLIs, runs work in isolated Git worktrees, verifies results, and records task state. A task may delegate subtasks.

## Components

| Component | Location | Responsibility |
|---|---|---|
| Python package | `rat/` | Routing, agent adapters, execution, verification, state, quota tracking, and terminal interface |
| Web Desk | `src/`, `server.ts`, `server/` | Browser interface and local Express API |
| Tests | `tests/` | Python and web tests |
| Developer tooling | `tools/` | Setup, launch, and development scripts |

The Python package is named `rat`. The earlier `rat_core` name and the native Agent-P desktop application were part of the pre-split repository and are no longer the architecture of this project.

## Execution flow

1. A task enters through the terminal shell or Web Desk.
2. The router selects an agent lane using task and resource information.
3. The selected adapter invokes an installed agent CLI.
4. Execution takes place in an isolated Git worktree; parallel candidates can run independently.
5. The verifier evaluates candidate results. Accepted output and execution metadata are recorded.

Adapters depend on the corresponding agent CLI being installed and configured. RAT does not bundle those external agents.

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
```

Run Web Desk checks:

```sh
bun install
bun run lint
bun run test
bun run build
```

See [README.md](README.md) for setup and capabilities. See [docs/CONTRACT.md](docs/CONTRACT.md), [docs/HARNESS_PLAN.md](docs/HARNESS_PLAN.md), and [docs/RESOURCE_POLICY.md](docs/RESOURCE_POLICY.md) for focused design notes.
