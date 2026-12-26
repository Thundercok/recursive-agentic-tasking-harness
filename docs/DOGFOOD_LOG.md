# Dogfood log

RAT problems found while developing other projects with `rat`. One entry per problem, written when it is seen.

How it works:
1. See a problem: add an entry here with a way to reproduce it, and commit. That commit is the checkpoint.
2. A subchat starts from the checkpoint and fixes that one problem on its own branch. The project work goes on.
3. When the fix is merged, set the entry's status to `fixed` with the commit.

## 001 · A test that was already red hides a new failure

- **Status:** fixed on branch `huy/fix-masked-failure-7501f3`, not merged yet
- **Seen:** 2026-12-26, agent-p, RAT at `96e86179`
- **What happens:** the project check is red before a turn. The turn breaks another test. RAT says "the check already failed before
  this turn" and gives `low`, not `rejected`.
- **Why:** `failing_lines` (`rat/verifier.py`) does not know node:test's `not ok N - name`, so no failing test is named.
  `_old_failure` (`rat/turn_verify.py`) then compares only the last line, and `bun run test` always ends with
  `error: script "test" exited with code 1`.
- **Also:** `run_check` keeps 30 lines of output. agent-p's TAP output runs to almost 1,900 lines, so its `not ok` lines are cut off
  before anything reads them. Teaching the pattern alone will not fix agent-p.
- **Reproduce:** `PYTHONPATH=$PWD .venv/bin/python docs/dogfood/001-masked-failure.py` (needs bun and node). Turn 2 must say `rejected`.

## 002 · The check runs on the shell's Node, not the one the project needs

- **Status:** open, small
- **Seen:** 2026-12-26, agent-p
- **What happens:** the user's shell has Node 20.18. agent-p needs 22.18 or newer, so the check has 6 failures no turn caused.
  On Node 22.24 the same files give 341 passed, 0 failed.
- **Why:** agent-p names the version only in its README. It has no `.nvmrc` and no `engines`, so RAT has nothing to read.
- **For now:** start `rat` from a shell on Node 22.
