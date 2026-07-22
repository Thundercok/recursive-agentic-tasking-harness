# rat → agent harness: self-evaluation and plan

> **Historical planning note (2026-12-08), not the current implementation map.** The harness now lives in this repository; the earlier statement that it was built elsewhere and that its backlog remained in Agent-P is obsolete. Agent-P is a separate browser-based PDF reader. Since this draft, RAT has gained a bounded recursive solver (rat/recursive.py), token-diet tooling, a cache- and health-aware context controller, and a learned routing bandit. The recursive task-tree path has nested-split tests, but its real task evaluation has not yet been rerun. See [README](../README.md), [ARCHITECTURE](../ARCHITECTURE.md), [RESOURCE_POLICY](RESOURCE_POLICY.md), and [EXPERIMENTS](EXPERIMENTS.md) for current code and evidence. The phase plan below is retained as historical design context, not a statement that each phase remains open.

## 1. Where rat stands today

rat is a **chat shell that routes prompts to other agents' loops**. It does not run its own loop.

| Area | What exists | Grade |
|---|---|---|
| Adapters | 6 headless CLIs (`agy`, `claude_code`, `codex`, `gemini`, `ollama`) + warm pool for agy | Good coverage, weak interface |
| Isolation | `worktree.py` create/diff/cleanup/undo; build-mode chat turns move into a worktree when another turn is running | Solid |
| Verification | `verifier.py`: regex checks of the agent's claims against stdout/diff/numbers | Honest but shallow |
| Logging | `runlog.jsonl` (173 runs: 132 verified, 21 low, 20 rejected) + raw JSON per task | Good start |
| Routing | `choose_agent`, local triage, auto-escalate, `/race`, handoff | Exists, never measured |
| Context | ledger state block, token diet (AST slicing, repo radar), chat trim | Rich |
| Permissions | parse CLI denials → `/allow` rules | Works, borrowed from each CLI |
| Self-improve | `evolve.py` reads runlog, drafts a proposal with Ollama | Report only |
| Contract | `docs/CONTRACT.md` + schemas for `case_brief`/`case_report` | **Only a test uses it.** The engine takes a raw prompt. |

## 2. What a harness needs that rat lacks

1. **A task, not a chat message.** A harness runs a spec: repo at a commit, goal, budget, and an *acceptance check* (a command it runs itself). Today the unit of work is a chat prompt and the contract is unused.
2. **Acceptance it runs itself.** The verifier only checks whether claims are consistent with logs. "verified" means "exit 0 and nothing contradicted", not "the task is done". The harness should run the check command in the worktree after the agent stops and grade on that.
3. **One adapter protocol.** `AgentAdapter.run(task, workdir, budget)` plus extra kwargs found with `hasattr` and an agent-name `if` chain in `engine.execute_once` (lines ~620-660). Every new agent touches the engine. Needs a request object and declared capabilities (stream, cancel, resume, tool events).
4. **Structured traces.** Tool events go to the UI and are lost; raw JSON keeps only stdout/diff. For debugging and replay, each step (tool, target, duration, tokens) should be saved.
5. **Evals.** VISION promises a weekly frozen regression set; none exists. Without it, routing, token diet and reply-style changes are guesses. Need: task files, N trials per agent, report (pass rate, tokens, seconds, claim honesty).
6. **A real loop on top of agents.** Escalation is a one-shot switch. Selective delegation (VISION §1.4) wants: cheap agent → acceptance check → retry with the failure evidence → escalate → stop at budget.
7. **Headless entry and API.** Everything goes through the TUI. A harness needs `RAT run brief.json → report.json`, and an MCP tool so Claude Code / other clients can hand it work.

## 3. Plan (each phase is shippable on its own)

### Phase 0: clear the bench
- Commit the open Claude quota-sync work (`agy_usage.py`, `store.py`, `cli.py`, `cmd_settings.py`, `tests/test_quota_sync.py`) after the test passes.
- Add `agy-orch` to `CYCLE_AGENTS` / `RUNTIME_MODELS` (backlog item).

### Phase 1: adapter protocol v1
- `RunRequest` dataclass (prompt, workdir, budget, model, effort, mode, conversation_id, callbacks, cancel_event).
- `Capabilities` per adapter (`streams`, `cancels`, `resumes`, `tool_events`, `stateful`).
- `adapter.run(req)`; engine drops the name-based `if` chain. Warm pool becomes an adapter wrapper.
- Done when: a fake adapter in tests runs through `execute_once` with no engine edits; all adapter tests pass.

### Phase 2: tasks and acceptance checks
- Wire `case_brief` → engine → `case_report`. Add an optional `check` field: `{cmd, timeout, expect: "exit0"}`.
- After the agent stops, the harness runs `check.cmd` in the worktree; result is stored as evidence and overrides claim-based verdicts (`check failed` ⇒ `rejected`, whatever the agent says).
- CLI: `RAT run brief.json [--agent X] → report.json`.
- Done when: a brief with a failing check yields `rejected` even if the agent says "all tests pass".

### Phase 3: traces
- Append per-step events (tool, target, start/end, tokens if known) to the raw task JSON.
- `RAT trace <task_id>` prints the timeline; `/open` and `/runs` link to it.

### Phase 4: eval harness (the core of "harness")
- `evals/tasks/<id>.yaml`: repo + commit (or a fixture dir), prompt, check, budget, tags.
- `RAT eval --tasks <set> --agents a,b --trials 3` → runs each in a fresh worktree, writes `results/eval-<date>.jsonl` + a markdown table: pass rate, median tokens/seconds, claim honesty (said done vs check result).
- `RAT eval promote <task_id>`: turn a real runlog task into an eval task (owner writes the check).
- Seed set: 10-15 tasks from this repo's own history (bug fixes with known tests).
- Done when: one command compares two agents on the seed set and the numbers trace back to raw logs.

### Phase 5: delegation loop
- Policy: cheap lane → check → on fail, retry once with the failure output → escalate to strong lane → stop at total budget.
- Budget spans attempts; every attempt is a trace entry.
- Gate: ships only if Phase 4 shows it beats "strong lane only" on pass rate per token.

### Phase 6: expose it
- MCP server: `rat_run(brief)`, `rat_status(task_id)`, `rat_report(task_id)`.
- TUI becomes one client of the same engine path.

### Running alongside (shell overhaul leftovers)
- One routing path (async handlers, drop the `shell.py` intercept list).
- Split `engine.py` (982) once Phase 1 removes the adapter branches; `store.py` quota code → `quota.py`.

## 4. Questions for the owner
1. What does "agent harness" mean for you here: (a) benchmark/compare agents, (b) hand off tasks and trust the result unattended, (c) run your own model loop with local models, or a mix?
2. `~/github/wip-agent-harness` already exists for competition harnesses. Should rat share code with it, feed it, or stay separate?
3. Is Phase 4 (evals) the right first big piece, or do you want Phase 2 (unattended task runs) first?
