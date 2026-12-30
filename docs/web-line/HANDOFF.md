# Web line page: handoff

Written 2026-12-27 for whoever picks this up. Everything needed is in this file and in [`prototype.html`](prototype.html), which runs on
its own in a browser.

## Where it stands

| | State |
|---|---|
| Idea: one line of steps, every job moves along it | **Approved.** Do not change what a node means. |
| Look of the prototype | **Not approved: still ugly.** Making it look good is the first job. |
| `src/` (the page itself) | Not started. `MetroMap` with sample data is still on `main`. |
| `GET /api/rat/line` (the data) | Done since: `rat/line.py`, route in `server/ratCoreDiagnosticsRoutes.ts`. Spec below. |
| Changing a step's settings from the page | Not started, and RAT has no place to save them yet. |

## The idea in one minute

RAT sends every turn through the same steps, and code, not the model, picks the next one. That graph already exists in `rat/flow.py`, and
every turn's path is already logged. Nobody can see it. The page shows it:

```
 (hit the limit)      +---- green, no proof ----+
      Do ----> Rules ----> Check ----> Prove ----> You
      ^                      |
      +-------- red ---------+
```

- **A node is a step of the process.** Never a repo, never a chat. Earlier versions got this wrong.
- **A job is a chat's current work.** It stands under the step it is at. Jobs of all repos and all models share the one line.
- **The number on an arrow is how many turns went that way.** That is what makes the page useful: it shows which step to fix.
- **You** is the queue of things waiting for the person.

It earned its place with the first real numbers, 22 turns from two repos: 11 hit the limit at Do and 4 of those stopped there; 9 of the 15 turns
that ended green had no proof, all in one repo; one check came back red.

## Job 1: make it look good

What the person wants: a tool to work in and understand from, not something to show off. Web, not terminal.

Tried and rejected, so do not bring back:
- a grid of equal cards, pills and badges
- dots and bars on a timeline, thick coloured branches, arc diagrams
- a glowing star map (the best liked of the drawn ones, but wrong for working in)
- a metro map whose stations are chats, a tree of repos, a graph whose nodes are repos

What worked better each time: real data instead of samples, few words, one thing selected at a time, a straight line read left to right, and looking
at good existing products before drawing. Look at some first, and show one version at a time.

Weak spots in the current prototype, as a start:
- the lower half of the page is empty when few jobs run
- the oval steps, the curves and the job texts look like three different designs
- the job list under each step wraps in narrow columns
- nothing shows which step matters most except the colour of one loop

Keep whatever the new look is: readable in light and dark, usable by keyboard, no sideways page scroll at 375 px, and the variables in
`src/index.css`. The Mac this is used on has Reduce Motion on, so nothing may depend on movement.

## Job 2: the page

Work in `src/` only; no new packages.

```ts
// src/engine/line.ts
type Step = 'do' | 'rules' | 'check' | 'prove' | 'you';
interface LineCounts { turns: number; limit: number; stopped: number; toRules: number; toCheck: number; red: number; toProve: number; noProof: number; proven: number }
interface LineJob { id: string; project: string; title: string; agent: string; step: Step; state: 'running' | 'queued' | 'needs_you' | 'finished'; note: string; question?: string; summary: string; minutes: number }
interface LineProject { project: string; counts: LineCounts; jobs: LineJob[] }
interface LineData { available: boolean; reason?: string; projects: LineProject[] }
```

- Load with `apiFetch('/api/rat/line')` on open and from a Refresh button. No polling. Until the route exists, or when `available` is false, show sample
  data with a clear "Sample data" badge.
- "Everything" adds up the counts and shows all jobs; choosing a repo filters both.
- Selecting a job shows its question or summary in large text and an "Open chat" button. Selecting a step says in one sentence what its numbers
  mean and shows its settings as plain text. Selecting nothing shows the existing `PromptInput`, unchanged.
- On open, select the job that has waited longest for the person. Esc clears.
- At You, jobs that need an answer come first, then at most 3 finished ones. A queued job stands at Do with "waits for <title>".
- The page replaces Map in the sidebar and opens first. Delete `MetroMap`, `metroLayout`, `metroSample` and their tests. Keep `GraphCanvas`: it shows
  `/tree` runs.
- Put adding up, filtering, job order and the sentences in pure functions with `node:test` tests, with zero turns and missing optional fields.
- No repo picker for new jobs yet: the server always runs web jobs in its own folder (`workdir: ROOT_DIR` in `server/`).

## Job 3: the data

`GET /api/rat/line`, next to `/api/rat/board` in `server/ratCoreDiagnosticsRoutes.ts`, backed by a small `rat/line.py`. Most parts exist:

| Need | Already there |
|---|---|
| Every turn's path and ending | `flows.log` per project, `WorkspaceStore.flow_file` |
| Chats, live turns, queue, question, summary | `rat/board.py` (`board`, `_live_steps`, `find_project`) |
| Who waits for whom | `queuedBehindId` in the same module |

Counts, from each logged path (`path[].node`, then `end`):

| Field | Counts |
|---|---|
| `turns` | logged turns with a path |
| `limit` | moves into `continue` |
| `stopped` | turns that ended `stopped` at a working step |
| `toRules`, `toCheck`, `toProve` | moves from a working step to `rules`, from `rules` to `check`, from `check` to `prove` |
| `red` | moves from `rules` or `check` into `fix` |
| `noProof` | turns that ended `passed` |
| `proven` | turns that ended `proven` |

Steps: `do`, `continue`, `stronger`, `fix` and `go_on` are Do; `add_test` is Prove; `ask`, and any finished turn, is You.

Known traps:
- **A git worktree is stored as its own project** (fixed since by `board.repo_member_dirs`), so its chats and turns were missing from the repo they belong to. `/api/rat/board` had this bug: it
  returned nothing for a repo with four open chats. Group by the main repo for both routes.
- The person archives chats quickly. Show archived chats that were active in the last 24 hours, or the page looks empty.
- Few turns are logged so far. Say "no turns recorded" instead of drawing zeros.

## Job 4, later: engineering from the page

Only after the page is in use. Settings that would matter: model, limit and go-ons at Do; how often Check sends work back; what happens when no test
covers a change; what RAT must ask before doing. Every way back needs a maximum. The limit at Do is worth looking at first; see the entries on it in
[`DOGFOOD_LOG.md`](../DOGFOOD_LOG.md).

## Parked ideas

- **`^O` in the terminal as a tree by repo**, with the last thing that happened instead of titles like "[pasted · 7 lines]". Liked, not for now.
- **Lines of work you type into**: finished, running, then a box for the next step; arrows mean after, beside, or if green. Liked, not for now.
- **`tool-lm` in front of the build queue**: one build runs at a time per repo, but only about half of the turns touch the repo, so chats wait for
  nothing. The exam is offline first: miss at most 2% of the turns that do touch it and free at least 30% of the others. RAT's own rule frees about 9%.
  Do not run `rat clean` before its labels are saved, because it needs the old raw logs.

## Working here

- `main` is the only branch, and its history was rewritten on 2026-12-27. Start from the latest `origin/main`; never push commits from an older copy.
- Several agents work in this repo. Use your own worktree, and stage files by name.
- No AI attribution in commits or pull requests. Ask which date to use before pushing many commits.
- Check: `./tools/check.sh`. For `src/` alone: `bun run lint && env -u K_SERVICE bun run test`.
- Three server tests fail in the main folder when its `.env.local` sets `RAT_API_TOKEN`. That is the setting, not the code.
- Open the shell and the page before calling something done. A push that passed every test once left `rat` unable to open.

## Reading that shaped this

- [LangChain, 3 Years of Graph Engineering](https://www.langchain.com/blog/3-years-of-graph-engineering-with-langgraph): nodes do work, edges say what
  comes next, and a loop is a simple graph.
- [ParallelPilot](https://arxiv.org/abs/2609.33113): 16 developers finished more with a clear view of parallel agents, but did not feel more in control. So
  every job needs a short way to its evidence. (Abstract and first sections read.)
- [ClusterCode](https://clustercode.io/blog/graph-engineering): cap every way back, and let a command decide whatever a command can.
- [Louis Bouchard](https://www.louisbouchard.ai/graph-engineering-explained/): start with one loop and grow only when the work forces it.
