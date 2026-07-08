> **Out of date.** Written before the RAT / Agent-P split. It still describes three parts in one repo,
> a `rat_core` vs `rat` package pair, and `main.py`. Only the `rat/` (Core) and Web Desk sections apply here, with `rat_core` now `rat`.

# Architecture

How the repository is split, where each program starts, and what CI runs for which change.
Written against `main` on 2026-12-13 from the code itself. Lines marked *(inferred)* are a reading of the code,
not something the code or a test states.

For the product overview see [README.md](README.md). For open risks between the parts see
[docs/ARCHITECTURE_AUDIT_2026-12.md](docs/ARCHITECTURE_AUDIT_2026-12.md).

## The three parts

| Part | Directory | Language | What it is |
|------|-----------|----------|------------|
| Native desktop and CLI | `rat/`, `reasoning/`, `main.py` | Python, PyQt6 / Qt Quick | The original macOS app: file crawling and indexing, search, document Q&A, translation, the Qt Quick desk, tray/hotkey daemon, an MCP server. |
| Core | `rat/` | Python | The multi-agent harness: routes a prompt to an agent CLI (Claude Code, Antigravity, Gemini, Ollama, Codex adapters), runs the turn, verifies, and keeps chats, quotas and run logs. Has its own terminal shell (`rat` / `wakeup`). |
| Web Desk | `server.ts`, `server/`, `src/` | TypeScript, React, Express 5 | Browser UI plus a local Express server. It runs Core and the desktop CLI as Python subprocesses. |

### `rat/` vs `rat/`

The names are close but the packages are separate programs that share a repository:

- `rat` never imports `rat` (no `from rat` / `import rat` anywhere under `rat/`).
- `rat` imports `rat` in two places only: `rat/__init__.py` (a bare `import rat`) and
  `rat/main.py` (the bootstrap, below).
- So the dependency points one way: desktop → Core, and only for startup. Core has no knowledge of the desktop.

`rat/` subpackages, from their own docstrings:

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
`rat/app/router.py`, `rat/ui/` and `rat/engine/`, and not from `rat/`.

`rat/` layout:

| Area | Files |
|------|-------|
| Entry points | `cli.py` (`rat` / `wakeup`), `application.py` (process adapter for the Express server), `jobs.py` (`rat job …`), `bootstrap.py` |
| Engine and execution | `engine.py` (`WakeupEngine`: route, run, record), `runtime.py` (`ExecutionManager`, concurrent sessions), `execution_contracts.py`, `outcomes.py` |
| Agents | `adapters/` (one module per agent CLI), `lanes.py`, `probe.py`, `models.py`, `warm_pool.py` |
| Routing | `resource_policy.py` (task tier, quota trust), `learned_router.py` (bandit over lanes, `/router`), `routing_log.py` |
| GitHub | `github_ctx.py` (repo, CI and workspace context for GitHub prompts, `/gh`) |
| State | `store.py`, `session.py`, `ledger.py`, `runlog.py`, `quota_store.py`, `jsonio.py` |
| Shell UI | `shell.py`, `ui/`, `commands/` (slash-command registry and handlers), `picker.py`, `style.py` |
| Checks | `verifier.py`, `vitals.py`, `health.py`, `budget_guard.py`, `secret_guard.py` |
| Compatibility | `legacy.py` (Agent-P-era `AGENT_P_*` env names and state directories) |

## Entry points

| Command | Code | Bootstrap |
|---------|------|-----------|
| `python main.py [args]` | `main.py` → `rat.main.main()` → `rat.app.router.route_request(argv)` | `rat.main.main()` calls `initialize_core()` first |
| `python -m rat.main [args]` | same as above (the Express server uses this for desktop CLI commands, `server/ratCoreExecutors.ts`) | same |
| `rat`, `rat shell`, `rat run …`, `rat status`, … | `tools/rat-launcher.sh` → `python -m rat.cli` | `rat.cli.main()` calls `initialize_core()` first |
| `rat job run -- <cmd>` | `rat.cli.main()` hands `job` to `rat.jobs.main()` | covered by the `cli.main()` call above |
| Web Desk execution (single run or race) | Express spawns `python -u -c "from rat.application import main; …"` (`buildRatCoreRunScript` in `server/ratCoreExecutors.ts`) | `rat.application.main()` calls `initialize_core()` first |
| Web Desk diagnostics (`/api/rat-core/status` and similar) | Express spawns short `python -c` scripts that import Core modules directly (`server/ratCoreDiagnosticsRoutes.ts`) | none: they do not call `initialize` |
| Web Desk server | `server.ts` | `server/legacyEnv.ts` copies `AGENT_P_*` to `RAT_*` in the Node process before other modules load |

`route_request` modes (from `rat/app/router.py`): `--diagnostics`, `quick-pdf` or a `.pdf` path, CLI commands
(`search`, `index`, `status`, `ask`, `ask-file`, `dedup`, `review`, `doctor`), `mcp` (`rat/mcp_server.py`),
resident modes such as `--daemon`, and with no arguments the unified Qt Quick desk.

`pyproject.toml` sets `[tool.uv] package = false` and defines no console scripts, so every entry point above runs
from the repository root (or with it on `PYTHONPATH`, as `rat-launcher.sh` does).

## Startup bootstrap

Importing `rat` does nothing. Process start-up work lives in one function:

```python
# rat/bootstrap.py
def initialize(*, home: Path | None = None) -> list[str]:
    bridge_legacy_env()                       # copy AGENT_P_* to RAT_* when the RAT name is unset
    return run_startup_migrations(home=home)  # ~/.agent-p -> ~/.rat, ~/.local/state/agent-p -> .../rat
```

- Each entry point imports it as `initialize_core` and calls it before loading config: `rat/main.py`,
  `rat/cli.py`, `rat/application.py`.
- `run_startup_migrations` skips a directory when its override (`RAT_STATE_DIR`, `WAKEUP_STATE_DIR`) is set,
  renames the old directory and leaves a symlink, reports instead of merging when both are real directories, and
  does nothing under pytest (`PYTEST_CURRENT_TEST`).
- This came from the explicit-bootstrap work (PR #8, branch `architecture/explicit-core-bootstrap`). Its changes are
  on `main`; the last two are 5fbb04c (Express execution path) and 9afde78 (tests).
- Tests: `tests/test_legacy_migration.py`, including
  `test_package_import_is_passive_and_does_not_touch_legacy_state` and
  `test_explicit_bootstrap_bridges_environment_and_migrates_state`.

Notes:

- The diagnostics scripts the Express server runs do not call `initialize`. The `AGENT_P_*` → `RAT_*` copy still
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
- any changed path matches `rat/`, `rat/`, `reasoning/`, `main.py`, `packaging/`, `pyproject.toml`,
  `uv.lock`, `tools/`, `pytest.ini`, `tests/conftest.py` or `.github/workflows/`;
- a `tests/test_*.py` file outside the Linux fixed list changed.

So a change that touches only the Web Desk, docs, or a test in the Linux list skips the macOS job. `rat/` is in
the trigger list because the Linux job covers only part of the Core tests (70bcd95).

When you add a Core test that runs without desktop dependencies, add it to both the `python-core` file list and the
exclusion list in `detect-changes`, or it will run only on macOS.
