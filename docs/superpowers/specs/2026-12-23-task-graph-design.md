# RAT task graph: design

Date: 2026-12-23. Status: approach and goal approved in chat (goal A); this document awaits review.

## Intent

Hand RAT a large task, walk away, and come back to work that is finished and proven, or to a clear statement of what
is not. Everyday turns are unaffected. Two ideas drive it:

- **Graph:** steps are nodes, order and conditions are edges, and independent steps run at the same time.
- **Deterministic first** (after [Lauren Tan's talk](https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine)):
  whatever code can enforce is enforced by code. A prompt is the last resort.

## What we know

- Last evals, 12 tasks, one trial each: one direct call 11/12 at $0.39; old `/tree` 10/12 at $1.12; new `/tree` 11/12
  at $0.52. In the new `/tree` run no task reached the planner, so the graph itself is unmeasured.
- `medium-trim-empty` ended `done` with the project check green while the hidden test failed.
- `TreeRun._leaves` runs leaves one at a time. `files` is a hint, not a limit. A leaf with no check counts as done.
- Checked in a scratch clone: eight old fixes combine into larger tasks whose tests fail at the start and pass both on
  the real fix and on only those fixes applied together.

## Goals

1. An eval tier big enough to show whether the graph helps.
2. A plan is compiled (checked and ordered by code) before any step costs tokens.
3. Independent steps run in parallel, each in its own worktree, and may change only their own files.
4. Failures follow bounded edges: retry, repair, then ask.
5. "Done" says whether a test fails without the change.
6. No new import cycles in RAT itself.

## Non-goals

LangGraph or any new dependency; a graph editor; graphs for small tasks; a reviewer agent; switching to a stronger model
on failure; removing the existing import cycles (separate work); full-screen UI.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **1 (picked)** | Grow `/tree`: move the plan model to `rat/graph.py`, add a compile pass and a parallel scheduler | Keeps budget, resume, event log, UI and evals. `tree.py` needs careful threading |
| 2 | Adopt a graph framework | Ready scheduler, but it duplicates state, budget and resume, and adds a dependency |
| 3 | Fixed pipeline (plan, build, review) for every task | Simple, but costs more on small tasks and does not adapt |

## Design

**Compile (`rat/graph.py`, pure).** Planner JSON becomes nodes, then:
- *Rejected, sent to the one existing repair call:* unknown ids, cycles, absolute paths, `..`, wildcards, a leaf with
  neither `check` nor `no_check` (the reason it has none), a reserved id (`root`, `fix<N>`).
- *Fixed by code:* two unordered leaves that may write the same file get an order edge (`after`). A leaf with no
  `files` may write anything, so it runs alone.
- `depends_on` needs the other step to succeed. `after` only waits for it to end.

**Run.** Up to 3 leaves at once (`--parallel N`, 1 to 8). Each gets a detached worktree made from a snapshot of the
folder, uncommitted work included; the user's branch and index are untouched. `node_modules`, `.venv`, `venv` and `.env`
at the project root are symlinked in and never merged. A leaf passes when the agent finished, it changed only its
`files`, and its check passed. Its patch is then applied to the folder, one leaf at a time.

**Fallback.** Outside a git repo, before the first commit, or with the `fork` experiment, leaves run one by one in the
folder as today, with no file limit.

**Edges on failure.** Leaf fails: replan it once and continue in the same worktree. Fails again: its patch is saved next to
the tree file, dependents are skipped, others go on. Whole-project check fails: up to 2 repair steps. Leaves still
failed: ask once whether to retry them; with nobody to ask, the tree ends `failed` and can be resumed.

**Proof.** After the whole-project check passes, RAT puts only the changed test files on the starting code and runs the
check again.

| Result on old code | Tree |
|---|---|
| Fails, and a clean copy of the new code passes | `done`, "a test fails without this change" |
| Passes | `unverified`, "no test fails without this change" |
| Only tests changed | `done` |
| Nothing changed | `unverified` |
| Cannot tell (time-out, the clean copy fails too) | `done`, says it could not be tested on the old code |

This costs time, not tokens. A refactor will read `unverified`: that is accurate. It would not necessarily catch the
`medium-trim-empty` miss, since the agent writes its own tests.

**Budget.** The cap is checked before each call, so parallel calls can pass it by the calls already in flight.

**UI.** Same view, dock and commands. Several rows may say "running". Added order edges show under `after:`.

## Gate

Run the new `big` tier: `direct`, `tree`, `tree-serial`, 3 trials each. Parallel stays the default only if `tree`
passes more trials than `direct` and takes less wall time than `tree-serial`; otherwise the default becomes 1. Either
way the numbers go in `docs/EXPERIMENTS.md`.

## Left to the builder

Internal helper names, wording of one-line messages, test fixture layout.
