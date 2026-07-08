# Architecture

How the repository is split, where each program starts, and what CI runs for which change.
Written against `main` on 2026-12-13 from the code itself. Lines marked *(inferred)* are a reading of the code,
not something the code or a test states.

For the product overview see [README.md](README.md). For open risks between the parts see
[docs/ARCHITECTURE_AUDIT_2026-12.md](docs/ARCHITECTURE_AUDIT_2026-12.md).

## The three parts

| Part | Directory | Language | What it is |
|------|-----------|----------|------------|
| Native desktop and CLI | `agent_p/`, `reasoning/`, `main.py` | Python, PyQt6 / Qt Quick | The original macOS app: file crawling and indexing, search, document Q&A, translation, the Qt Quick desk, tray/hotkey daemon, an MCP server. |
| Core | `agent_p_core/` | Python | The multi-agent harness: routes a prompt to an agent CLI (Claude Code, Antigravity, Gemini, Ollama, Codex adapters), runs the turn, verifies, and keeps chats, quotas and run logs. Has its own terminal shell (`p` / `wakeup`). |
| Web Desk | `server.ts`, `server/`, `src/` | TypeScript, React, Express 5 | Browser UI plus a local Express server. It runs Core and the desktop CLI as Python subprocesses. |

### `agent_p/` vs `agent_p_core/`

The names are close but the packages are separate programs that share a repository:

- `agent_p_core` never imports `agent_p` (no `from agent_p` / `import agent_p` anywhere under `agent_p_core/`).
- `agent_p` imports `agent_p_core` in two places only: `agent_p/__init__.py` (a bare `import agent_p_core`) and
  `agent_p/main.py` (the bootstrap, below).
- So the dependency points one way: desktop → Core, and only for startup. Core has no knowledge of the desktop.

`agent_p/` subpackages, from their own docstrings:

| Subpackage | Role |
|------------|------|
| `app/` | Routing and lifecycle; `router.route_request` picks the mode from argv. |
| `crawler/` | File crawling, extraction, indexing, watching. |
| `engine/` | Context engineering, query parsing, search, document Q&A. |
| `kernel/` | Shared interaction kernel (capabilities, dispatcher, contracts). |
| `os/` | macOS integration: app, daemon, hotkeys, menu bar, diagnostics. |
| `plugins/` | Tool packs and plugin manifests. |
| `research/` | Read-only helpers for the NCKH research repo. |
| `ui/` | Qt Quick desk and assistant views (`ui/quick/*.qml`). |

`reasoning/` (reasoning runtime and strategies) is used by the desktop only: it is imported from
`agent_p/app/router.py`, `agent_p/ui/` and `agent_p/engine/`, and not from `agent_p_core/`.

`agent_p_core/` layout:

| Area | Files |
|------|-------|
| Entry points | `cli.py` (`p` / `wakeup`), `application.py` (process adapter for the Express server), `jobs.py` (`p job …`), `bootstrap.py` |
| Engine and execution | `engine.py` (`WakeupEngine`: route, run, record), `runtime.py` (`ExecutionManager`, concurrent sessions), `execution_contracts.py`, `outcomes.py` |
| Agents | `adapters/` (one module per agent CLI), `lanes.py`, `probe.py`, `models.py`, `warm_pool.py` |
| Routing | `resource_policy.py` (task tier, quota trust), `learned_router.py` (bandit over lanes, `/router`), `routing_log.py` |
| GitHub | `github_ctx.py` (repo, CI and workspace context for GitHub prompts, `/gh`) |
| State | `store.py`, `session.py`, `ledger.py`, `runlog.py`, `quota_store.py`, `jsonio.py` |
| Shell UI | `shell.py`, `ui/`, `commands/` (slash-command registry and handlers), `picker.py`, `style.py` |
| Checks | `verifier.py`, `vitals.py`, `health.py`, `budget_guard.py`, `secret_guard.py` |
| Compatibility | `legacy.py` (pre-rebrand `RAT_*` env names and state directories) |

## Entry points

| Command | Code | Bootstrap |
|---------|------|-----------|
| `python main.py [args]` | `main.py` → `agent_p.main.main()` → `agent_p.app.router.route_request(argv)` | `agent_p.main.main()` calls `initialize_core()` first |
| `python -m agent_p.main [args]` | same as above (the Express server uses this for desktop CLI commands, `server/agentPCoreExecutors.ts`) | same |
| `p`, `p shell`, `p run …`, `p status`, … | `tools/p-launcher.sh` → `python -m agent_p_core.cli` | `agent_p_core.cli.main()` calls `initialize_core()` first |
| `p job run -- <cmd>` | `agent_p_core.cli.main()` hands `job` to `agent_p_core.jobs.main()` | covered by the `cli.main()` call above |
| Web Desk execution (single run or race) | Express spawns `python -u -c "from agent_p_core.application import main; …"` (`buildAgentPCoreRunScript` in `server/agentPCoreExecutors.ts`) | `agent_p_core.application.main()` calls `initialize_core()` first |
| Web Desk diagnostics (`/api/agent-p-core/status` and similar) | Express spawns short `python -c` scripts that import Core modules directly (`server/agentPCoreDiagnosticsRoutes.ts`) | none: they do not call `initialize` |
| Web Desk server | `server.ts` | `server/legacyEnv.ts` copies `RAT_*` to `AGENT_P_*` in the Node process before other modules load |

`route_request` modes (from `agent_p/app/router.py`): `--diagnostics`, `quick-pdf` or a `.pdf` path, CLI commands
(`search`, `index`, `status`, `ask`, `ask-file`, `dedup`, `review`, `doctor`), `mcp` (`agent_p/mcp_server.py`),
resident modes such as `--daemon`, and with no arguments the unified Qt Quick desk.

`pyproject.toml` sets `[tool.uv] package = false` and defines no console scripts, so every entry point above runs
from the repository root (or with it on `PYTHONPATH`, as `p-launcher.sh` does).

## Startup bootstrap

Importing `agent_p_core` does nothing. Process start-up work lives in one function:

```python
# agent_p_core/bootstrap.py
def initialize(*, home: Path | None = None) -> list[str]:
    bridge_legacy_env()                       # copy RAT_* to AGENT_P_* when the new name is unset
    return run_startup_migrations(home=home)  # ~/.rat -> ~/.agent-p, ~/.local/state/rat -> .../agent-p
```

- Each entry point imports it as `initialize_core` and calls it before loading config: `agent_p/main.py`,
  `agent_p_core/cli.py`, `agent_p_core/application.py`.
- `run_startup_migrations` skips a directory when its override (`AGENT_P_STATE_DIR`, `WAKEUP_STATE_DIR`) is set,
  renames the old directory and leaves a symlink, reports instead of merging when both are real directories, and
  does nothing under pytest (`PYTEST_CURRENT_TEST`).
- This came from the explicit-bootstrap work (PR #8, branch `architecture/explicit-core-bootstrap`). Its changes are
  on `main`; the last two are 5fbb04c (Express execution path) and 9afde78 (tests).
- Tests: `tests/test_legacy_migration.py`, including
  `test_package_import_is_passive_and_does_not_touch_legacy_state` and
  `test_explicit_bootstrap_bridges_environment_and_migrates_state`.

Notes:

- The diagnostics scripts the Express server runs do not call `initialize`. The `RAT_*` → `AGENT_P_*` copy still
  reaches them, because `server/legacyEnv.ts` changes the Node environment they inherit. State-directory migration
  happens the next time one of the bootstrapped entry points runs *(inferred)*.
- Finding 1 in `docs/ARCHITECTURE_AUDIT_2026-12.md` ("Import-time initialization and migration") describes the code
  before this change.

## CI

One workflow, `.github/workflows/ci.yml`, on pushes and pull requests to `main` and on manual dispatch.

| Job | Runner | What it runs | When |
|-----|--------|--------------|------|
| `web` | ubuntu-latest | `bun install --frozen-lockfile`, `bun run lint`, `bun run test`, `bun run build`, then starts `node server.ts` in production mode and checks `/api/health` and the SPA root | always |
| `python-core` | ubuntu-latest | Python 3.12 venv with only `pytest rich prompt-toolkit jsonschema httpx`; runs a fixed list of 31 test files with `--noconftest` and a small plugin that stubs `claude`, `agy`, `ollama` on `PATH` | always |
| `detect-changes` | ubuntu-latest | decides whether the macOS job runs | always |
| `python-desktop` | macos-latest | `uv sync --group dev` (full dependencies, PyQt6 offscreen), then `pytest -q` over all of `tests/` | when `detect-changes` says so |

Why two Python jobs: the Core tests in the fixed list need none of the desktop dependencies (PyQt6, MLX, pyobjc,
…), so they run cheaply on Linux on every change. Everything else, including the desktop tests and the Core tests not
in that list (jobs, legacy migration, subchat, …), needs the full macOS environment.

`detect-changes` turns the macOS job on when:

- the run is a manual dispatch, or the push has no usable `before` commit;
- any changed path matches `agent_p/`, `agent_p_core/`, `reasoning/`, `main.py`, `packaging/`, `pyproject.toml`,
  `uv.lock`, `tools/`, `pytest.ini`, `tests/conftest.py` or `.github/workflows/`;
- a `tests/test_*.py` file outside the Linux fixed list changed.

So a change that touches only the Web Desk, docs, or a test in the Linux list skips the macOS job. `agent_p_core/` is in
the trigger list because the Linux job covers only part of the Core tests (70bcd95).

When you add a Core test that runs without desktop dependencies, add it to both the `python-core` file list and the
exclusion list in `detect-changes`, or it will run only on macOS.
