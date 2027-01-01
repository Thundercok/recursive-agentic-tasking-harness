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
4. Where it runs: `rat run` and races use an isolated Git worktree when the folder is in a Git repo (changes stay there until applied); outside a repo, or with `--no-worktree`, the agent edits the folder directly. Shell turns edit the project folder directly, one build turn per repo at a time: a second one waits in the queue until the first ends (`/bg` runs in its own worktree).
5. The verifier evaluates candidate results. Accepted output and execution metadata are recorded. A chat turn goes through the turn graph below.

Adapters depend on the corresponding agent CLI being installed and configured. RAT does not bundle those external agents.
The default `RAT_ORDER` routes to `agy` (Antigravity lanes), `claude` and `ollama`. Codex may be pinned or added to `RAT_ORDER`; Gemini may also be pinned. The Codex adapter reads JSONL events and resumes by thread ID. It currently supports build turns only, using the CLI's existing configuration.

## The turn graph

A chat turn is a walk through a table of edges (`EDGES` in `rat/flow.py`). After each node, code turns its outcome into facts, and the first row that applies names the next node or the ending. The model never picks the next step. `rat/turn_flow.py` runs the nodes; `/graph map` prints the table.

- **Nodes that call a model:** `do`, `continue` (at most `RAT_AUTO_CONTINUE` times, default 1), `stronger` (once), `fix` (twice, the second on another rung or lane), `add_test` (once, for a bug fix that no test covers) and, with a go-on order (`rat/order.py`), `go_on` (at most 3 times). `stronger`, the second `fix` and `add_test` are skipped once the turn has spent its token budget.
- **`ask`:** only with a go-on order: a good ending leads here, and the question the reply ends with decides whether `go_on` works on, the turn is `done`, or it `needs you`.
- **`rules`:** `.rat/rules.json` holds patterns and imports that must not be added (`rat/rules.py`). They are matched against every line the whole turn added. `/correct <text>` asks a model once for such a rule and keeps it only when it matches the last change and you say yes.
- **`check`:** the project check. With no `/check` set, RAT looks for one (`rat/check_finder.py`) and offers it; `/check yes` accepts it. A check that took over 120 s in each of its last five runs is not run after every turn.
- **`prove`:** the same check on the old code with the changed tests (`rat/proof.py`). Skipped when the check takes over 30 s, when only docs changed, and in a worktree turn.
- **Endings:** `proven`, `passed`, `not checked`, `failed`, `stopped`, `cancelled`, and `answered` when no file changed; with a go-on order also `done` and `needs you`. The turn card shows the path and the ending, and `/graph` shows each step with its reason.
- **Record:** one line per turn in the project's `flows.log`. `uv run python tools/flow_report.py` sums them up.

Known limits:

- `prove` only shows that some test fails without the change, not that the change is right.
- Rules see single added lines, so a pattern across lines or a deleted line is not caught. Lines over 500 characters are skipped, and so is what a diff over 2 MB cuts off.
- The rules live in the project folder, where an agent could edit them.

## `/tree`: large tasks

`/tree <goal>` (or `rat tree "<goal>"`) tries the goal directly. When the project check fails, one planner call splits the rest into steps (`rat/graph.py`), and `rat/tree.py` runs them:

- **Order:** a step starts when the steps in its `depends_on` are done. Steps that share a file run one after the other; the others run at the same time, up to `--parallel` (default 3).
- **Isolation:** in a Git repo each step works in its own worktree (`rat/leaf_space.py`) that starts from the folder as it is, uncommitted work included. Only the files a step declared are merged back, all or nothing. Outside a repo, or when a step touches a submodule, steps run in the folder one at a time.
- **End:** only the project check makes a tree `done`. A failed check gets up to two repairs. A passed check runs again on the old code with the changed tests (`rat/proof.py`): when it passes there too, no test covers the change and the tree ends `unverified`.
- **Limits:** a dollar cap and a token cap, checked before each call. A lane under the quota floor is replaced by the first healthy cloud lane of `RAT_ORDER`; when there is none, the tree waits or pauses. It never falls back to the local model by itself.
- **Resume:** the tree is saved after every change. `/tree resume <id>` goes on without repeating finished steps, and is refused while that tree still runs.
- **Pause and cancel through the Web Desk server:** the server has a route for it (`POST /api/rat-core/trees/<id>/cancel`, with `{"mode": "cancel"}` to cancel, else it pauses), but no Desk page calls it or any other tree route yet, so there is no button for it in the Desk. A run in a terminal holds the tree's lock, so the route does not edit the tree under it: it leaves a stop request that the run looks for every quarter second, and the run stops and saves the paused or cancelled status itself. A run waiting for a y/N answer in the terminal stops once it is answered.

Known limits:

- `.venv`, `node_modules` and an untracked `.env` are links to the real ones. `uv run` in a step does not sync, but an explicit `uv sync` or `npm ci` changes the real folder, and a step that adds a Python dependency cannot install it with `uv run`.
- A linked npm package that Git ignores as a whole stays the project's copy, also after a step rebuilds it.
- A change to tests only ends `done`: the proof cannot tell a better test from a weaker one.
- An `on_turn_complete` hook that formats the whole repo makes steps fail, because it changes files they did not declare.

With `RAT_PTR=1` (see Pointers below) each step also gets a **brief** and leaves a **report**, both json objects in the
project's pointer store under `tree/<id>/<step>/`. The brief pins the step's files at the space's base tree
(`ptr://repo/<file>@<tree>`), its dependencies' reports and, on a retry, its last check log, and is appended to the
step's prompt, where its report cards stand in for the dependencies' diff stats. While the agent runs, the step's folder
is bound to its namespace (`rat/ptr/session.py`), so pointer reads are logged and charged to a deref budget
(`RAT_PTR_DEREF_BUDGET`) and `rat ptr report` saves the agent's own summary. The harness then saves the report: the
summary (the agent's, else a cached model summary, else the first lines of its answer), the patch, check log, answer and
a trace, and the read-set (pointer reads plus the declared and changed files). Before a merge, the staleness check
compares the space's base tree with the folder now (`git diff-tree`): when a file the step read or changed moved
meanwhile, the step runs once more in a fresh space with a diff and its previous report (it counts as its replan), and
`RAT_PTR_REBASE=0` makes that a warning only. Groups and the root get reports that link their children's, so a finished
tree has one pointer, `ptr://ref/tree/<id>/root/report`; `rat ptr tree <id>` (also printed after a run) draws it, and
`tools/ptr_report.py` sums up cache hits, dedupe, merge checks, rebases and deref tokens.

## State

Everything RAT records lives in one folder, `~/.local/state/rat` unless `RAT_STATE_DIR` says otherwise. Among it: `wakeup_state.json` (projects, chats, settings), `sessions/`, `runlog.jsonl` (one row per model call), `routing.jsonl`, `router_bandit.json`, quota readings (`claude_limits.json`, `agy_limits.json`), `agy_models_cache.json` (the `agy models` list), `raw/` (each task's raw output), `jobs/` (`rat job` records and logs), `trees/` (each `/tree`: `<id>.json`, its `<id>.events.jsonl`, the `<id>.lock` a live run holds, and `<id>.stop` while a pause or cancel through the Web Desk server's tree route waits for that run), `resets.jsonl` and `fail_streaks.json` (conversation restarts), `proposals/` (`rat evolve --propose`) and `rat.log` (swallowed warnings). A project's check command (`/check`) is kept with its chats under `sessions/`. Settings are environment variables, listed in [docs/CONFIG.md](docs/CONFIG.md).

## Pointers (experimental)

Off unless `RAT_PTR=1`. `rat/ptr/` is a content-addressed store plus pointers to what it holds, so agents can pass
`[ptr://… · kind · N tok · "summary"]` cards instead of pasting content. There is one store per project, at
`<main checkout>/.rat/objects` (found through `git rev-parse --git-common-dir`, so every worktree of the repo, /tree leaf
spaces included, shares it; outside git it is `<workdir>/.rat/objects`; `RAT_PTR_STORE` overrides it). It holds
`objects/` (zlib-compressed object files named by their sha256), `index.sqlite` (metadata, refs and their log, the
derived cache), `pins/` (GC roots of live runs) and its own `.gitignore`. Pointers name blobs (`ptr://blob/<oid>#L10-40`,
`#sym=name`), trees, repo files at a commit, a tree snapshot or the working tree (`ptr://repo/<path>@<sha|wt>`), refs
(`ptr://ref/<name>[@<oid>]`) and derived outputs. The tools (deref, peek, grep, ask, diff, put, set_ref, and report inside a child session) live in
`rat/ptr/api.py`, a transport-neutral registry that never prints, reads input or exits; the CLI (`python -m rat.ptr`,
`rat ptr`) and the Ollama lane's `ptr_*` tools are adapters generated from it. `ask` is local-first (Ollama); a cloud
fallback runs only with `RAT_PTR_ASK_CLOUD=1`. `rat ptr gc` sweeps what no ref, pin or recent use keeps
(`RAT_PTR_GC_GRACE_DAYS`, `RAT_PTR_DERIVED_MAX_MB`); it never runs by itself. Other settings: `RAT_PTR_MAX_BLOB_MB`,
`RAT_PTR_WORKDIR`, `RAT_PTR_AGENT` (who wrote an object) and `RAT_PTR_WRITE_NS` (ref prefixes a writer may set).
With `RAT_PTR=1` the prompt's invariant zone also carries a short fixed hint on how to read pointers. Summaries are a
derived cache keyed by content, model and prompt (`rat/ptr/summaries.py`); a fallback summary is never stored under a
model's name. `RAT_PTR_NS` names a child session over its folder binding, and `RAT_PTR_SESSION_TTL_S` drops a binding
left by a run that died. Metrics go to `<store>/events.jsonl`.

## Web Desk

The Web Desk is a React/TypeScript client served by the local Express application. Its API bridges supported operations to the Python package. It is an interface to RAT, not a separate orchestration engine.

## Agent-P boundary

[Agent-P](https://github.com/Thundercok/agent-p) is a separate native macOS assistant. RAT does not call it: no code here talks to Agent-P, and RAT runs without it. What is left of it is names: RAT still reads a project's Agent-P-era instruction files (`Agent-P.md`, `AGENT_P.md`, `.agent-p/instructions.md`, after `RAT.md` and `.rat/instructions.md`) and its `.agent-p/hooks.json` when there is no `.rat/hooks.json`.

## Development checks

Run the Python suite in one process, as CI does:

```sh
uv sync
uv run python -m pytest -q
uv run python tools/gen_config_doc.py --check
uvx ruff@0.17.7 check --select E9,F63,F7,F82,F401,F811,F841,B006,B007,B012,B023,B904 rat tests
```

Run Web Desk checks:

```sh
bun install
bun run lint
bun run test
bun run build
```

See [README.md](README.md) for setup and capabilities. See [docs/CONTRACT.md](docs/CONTRACT.md), [docs/HARNESS_PLAN.md](docs/HARNESS_PLAN.md), and [docs/RESOURCE_POLICY.md](docs/RESOURCE_POLICY.md) for focused design notes.
