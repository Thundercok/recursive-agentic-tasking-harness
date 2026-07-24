# RAT overhaul: design

> **Superseded on 2026-12-26 by [2026-12-26-overhaul-v2-design.md](2026-12-26-overhaul-v2-design.md)** (and plan [2026-12-26-overhaul-v2.md](../plans/2026-12-26-overhaul-v2.md)), which folds the remaining tasks here together with the forensic token-leak fixes and automatic `pstack`-style verification/rule guards into a single track.

Date: 2026-12-24. Status: **superseded by v2 on 2026-12-26.** Plan: [2026-12-24-overhaul.md](../plans/2026-12-24-overhaul.md).

## In one line

RAT has more built than used, and what it promises (verified work) has never run. Land what is open, make proof real,
then cut and simplify. No rewrite.

## What the audit found

Measured 2026-12-24 on this machine, from the repo and `~/.local/state/rat` (runs and chats since 2026-12-03).

| # | Finding | Number |
|---|---|---|
| 1 | Turns that changed code and ran a project check | **0 of 624** |
| 2 | Of those 624, labelled `verified` anyway | 309 |
| 3 | Work tracks open at once | 3: calm turns (uncommitted on `main`), task graph (branch, 1 commit), turn graph (uncommitted on that branch) |
| 4 | Files that conflict when `task-graph` meets `main` | 4, plus 4 more that calm turns also changes |
| 5 | Commands listed / ever typed / typed 10+ times | 90 / 36 / 8 |
| 6 | Largest import cycle | 26 of 123 modules |
| 7 | Functions over 150 lines | 12, longest 366 (`claude_code.run`) |
| 8 | Broad `except` blocks / that hide the error silently | 123 / 71 |
| 9 | Raw logs on disk, nothing deletes them | 4.0 GB; 148 files hold 3.5 GB, almost all of it diffs. 1.5 GB is the same diff stored again, 2.0 GB large binary files. Backups: 0.6 GB |
| 10 | Routing decisions with a label to learn from | 0 of 2,348 |
| 11 | Code scan before the agent starts, now repeated by **every** turn (new since 24 Dec) | 1.0 to 1.25 s here, 0.4 s on `tool-lm`; 0.01 s when remembered |
| 12 | Runs on 22 Dec, then on 23 and 24 Dec | 366, 9, 8 |
| 13 | Tests | 1,922 pass, lint clean |

Reading of these:

- **1, 2 and 10 are one problem.** Without a check there is no proof, no automatic fix and nothing for the router to learn.
- **6 is cheap to fix.** One helper, `project_files`, sits in a command module. Moving it takes the cycle from 26 modules
  to 4 (computed from the import graph).
- **11 is a side effect of running each turn in its own process.** The index is kept in memory, so it dies with the turn. The
  shell's warm-up and the warm `agy` pool lost their use the same way. The index is 0.9 MB and loads from disk in 0.06 s.
- **12 is a warning, not a verdict.** Two days are few, and 13 of the last 17 runs were `/tree` steps. If daily use does
  not come back after Phase 1, stop and ask why before cutting anything.
- The 185 killed runs of 21 and 22 Dec came with the turn cap that was removed on 22 Dec. Too few runs since to call it fixed.

## Goals

| Goal | Now | Target | Phase |
|---|---|---|---|
| G1 Open work tracks | 3 | at most 1 | 0 |
| G2 Code-changing turns that ran a check, in projects with tests | 0% | 80% | 1 |
| G3 Commands listed | 90 | 40 | 2 |
| G4 Largest import cycle | 26 | none | 3 |
| G5 Broad excepts that hide an error | 71 | 0 | 3 |
| G6 Raw logs | 4.0 GB, growing | under 1 GB, bounded | 4 |
| G7 RAT's own time before the agent starts, p90 | not logged | under 300 ms | 4 |
| G8 Parts kept without evidence | router, warm `agy` pool, parallel tree, `/ladder`, Web Desk extras | each kept or deleted by its numbers | 5 |

## Non-goals

A rewrite; a new language, framework or dependency; full-screen UI; renaming RAT or its commands; new features beyond the
turn graph already designed; Codex support; Web Desk features.

## Anti-goals

- A fourth open track. A phase starts only when the one before has landed.
- Losing something in use. Every command typed since 3 Dec keeps working.
- Deleting data without showing it first.
- Weakening a test to make a phase pass.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (recommended)** | **Land, prove, cut, simplify**, in place and in gated phases | Each phase is useful alone and can be the last. The old structure stays visible for a while |
| B | Rewrite the core around the turn graph | Cleanest result, but it puts 1,922 tests' worth of learned behaviour at risk and opens another track |
| C | Keep adding: finish each design as it comes | Fast on features. This is how three tracks and 54 untyped commands happened |

A is recommended because the problems are unused and unconnected parts, not a wrong foundation.

## Design

### Phase order

| Phase | What you notice | Size |
|---|---|---|
| 0 Land | Short turn endings and prompt; one branch again | S |
| 1 Prove | Every code turn ends `proven`, `passed`, `failed` or `not checked` | M |
| 2 Cut | `/help all` fits in 45 rows | M |
| 3 Simplify | Nothing. RAT's code gets easier to change | L |
| 4 Lighter | Disk back, about 1 s less wait per turn in this repo | M |
| 5 Decide | Unproven parts go or stay, by numbers | S |

Phase 1 comes before the cuts because it is RAT's reason to exist, and its numbers decide Phase 5.

### Commands: three groups

- **Listed (40):** shown in `/help all` and in the `/` menu.
  - Turn: `/run /plan /ask /retry /cancel /queue /diff /undo /apply /why /check /tree`
  - Chats: `/switch /new /archive /unarchive /rename /log /search /handoff /rewind`
  - Model and quota: `/agent /model /effort /quota /cost /budget /allow /turbo`
  - Project: `/p /env /open`
  - Shell: `/ps /settings /status /notify /reload /clear /help /quit`
- **Unlisted (40):** still work when typed, and `/help <word>` still finds them. Every other command.
- **Removed (10), code included:** `/bench /brainstorm /observe /send /split /verify /prdraft /commit /review /img`.
  None was typed since 3 Dec. Typing one prints what to use instead and costs no quota.

`/graph` and `/correct` from the turn graph join the listed group, so the final count is 42.

### Limits that hold themselves

Each structural goal gets a test that fails when it slips back: import cycles, function length (no new function over 150
lines, old ones may only shrink), silent excepts, listed commands.

### Data

- A diff over 256 KB is stored once, whole, and shared by every record that has it. It is never cut, because undo needs all of it.
- `rat clean` shows what is older than 14 days and its size. It deletes only with `--yes`. Chats, the run log, quota
  readings and settings are never touched.
- Afterwards `/replay` and `/undo` on a cleaned turn say so. `/cost` keeps its numbers, since they are in the run log.

### Web Desk

Frozen from now on: only fixes that keep chat, runs, history, status and settings working. Phase 5 decides about the rest.

## Decisions that are yours

| When | Decision | Recommendation |
|---|---|---|
| Now | Approach A and this order | yes |
| Gate 0 | Leftover edits in 4 old worktrees: keep or drop | see them first; they date from before 2,000+ changed lines on `main` |
| Phase 1 | Which project gets which check | accept what RAT finds |
| Gate 2 | The 10 removals | yes; each comes back with one `git revert` |
| Phase 4 | Delete 14-day-old raw logs and the 10 Dec backups | yes, after reading the list |
| Phase 5 | Router, `agy` pool, parallel tree, `/ladder`, Web Desk extras | by the rules in the plan |

## Risks

| Risk | Guard |
|---|---|
| Two sessions edit the same files | The task-graph worktree belongs to the running session until it lands. Nothing here touches it |
| A check slows every turn | Checks over 120 s do not run after each turn (turn-graph design) |
| A refactor changes behaviour quietly | Move first, change later; full suite per task; one paid eval run before and after Phase 3 (about $0.39 each, asked first) |
| The overhaul itself stalls | Every phase lands on `main` and is worth keeping if the next never starts |
