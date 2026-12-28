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

## 003 · A finished job starts a turn even when its result is out of date

- **Status:** open, not small (looked at 2026-12-27, no code changed)
- **Seen:** 2026-12-26, agent-p, RAT at `96e86179`
- **What happens:** the agent started lint, tests and build as a `rat job`, then kept editing. The job failed on the half-written code.
  RAT's own check then ran, the fix turn passed and the change was proven. After that the old job result still started a new turn.
- **Cost:** one extra turn of 82k context tokens (99% cached) to say "the log is stale". It ended as `low` with 2 "unverified claims",
  because the agent named files it had changed in the turn before.
- **Why:** `deliver_finished_jobs` (`rat/runtime.py`) submits every finished job as a turn. It does not know whether files changed after
  the job started, or whether the project check has passed since.
- **Too early to judge in `deliver_finished_jobs`:** the job ended at 16:45:04, while the first attempt was still running (it ended at
  16:45:22, its fix at 16:46:53). The result was already waiting in the chat's queue when the check passed. The decision has to be made
  when the message leaves the queue (`drain_next_queued`), and again for a chat that is idle.
- **Skipping the turn is not safe:** the message also says "Continue the task", and an agent may have ended its turn to wait for it.
  RAT cannot tell if work is left. Of 133 delivered jobs on this computer, 15 had edits made after they started. In 4 of those 15 the
  delivered turn made edits, so skipping would have stopped real work. Only this one job also had a passed check since.
- **The command and exit code do not settle it:** this job was `npm run lint && npm test && npm run build`, the check is
  `bun run lint && bun run test`, so the build is not covered. Many jobs end in `| tail`, which gives exit 0 for failing tests.
- **A safe fix would:** keep the "finished" line, hold the out-of-date result and send it with the next message, and start a turn as today
  unless the agent said nothing is left to do. That last part needs a new signal from the agent.

## 004 · "Edits are going in circles" after a check that was fixed and proven

- **Status:** fixed on branch `huy/quirky-montalcini-98caee`, not merged yet
- **Seen:** 2026-12-26, agent-p, RAT at `96e86179`
- **What happens:** two user messages, both ended `proven`. RAT then warned "Edits are going in circles → /rewind 1", which would remove
  good work from the chat.
- **Why:** in `rat/health.py`, `recent_failures` counts the first attempt (`rejected`) even though its automatic fix passed. With one
  failure `_thrash` treats every touched file as suspect, and it counts the attempt and its fix as two separate touches. So one
  repaired check plus one follow-up gives 3 touches and the warning.
- **Matters more now:** v2 runs the check by itself, so a red check followed by a fix is an ordinary turn.
- **Reproduce:** four stored turns touching the same file: `rejected`, then a fix turn (prompt starts with one of `FIX_HEADS`) `verified`, then a
  `low` turn with no diff, then `verified`.
- **Second case, fixed on the same branch:** a turn that hit the step cap (`rejected`) and that RAT continued by itself (`verified`) gave the
  same warning after two more messages (agent-p, chat `c-b1e8c3`). The attempt and its continue now count as one turn too.
- **Third case, fixed on the same branch:** `_thrash` called a file "taken back" as soon as a later turn removed one line an earlier turn
  added, which a normal bug fix does. In the same chat the third message replaced 4 of 65 added lines in `src/lib/fullTextExport.ts`. Now
  an old line has to come back, and make up at least half of the turn's new lines in that file. Over all chats stored on this computer,
  80 of 2,832 four-turn windows had a file touched 3 times and "taken back" under the old rule, 5 under the new one.
- **It also blocks work (2026-12-27):** in a second chat the same false alarm put health at 15%, and the next message was held behind a
  "recover first?" menu until someone picked "Send anyway". That chat had an attempt that hit the step cap and RAT's own continue, not a
  failed check, so both cases need to count as one turn.

## 005 · After an automatic continue, true claims are called "unverified"

- **Status:** fixed on branch `huy/claude-log-habits`: files an earlier attempt changed count too. The "canvas released" case is still open
- **Seen:** 2026-12-27, agent-p, RAT at `1dfa812d`
- **What happens:** the turn hit the step cap and RAT continued it by itself. The final report was then marked "8 unverified claims", although
  the turn ended `proven`. `/why` says files were "not in this turn's diff" that the turn had just created before the continue.
- **Likely why (not traced in the code):** the claims are compared with the last attempt's diff, not with the whole turn's diff.
- **Also:** one claim was read as a deploy or release because the text said each picture "is read, and its canvas released".

## 006 · A pasted task has no name

- **Status:** fixed on branch `huy/claude-log-habits`: the first line of the paste is the name
- **Seen:** 2026-12-27, agent-p, RAT at `1dfa812d`
- **What happens:** a task sent as a paste shows as `▸ <pasted id=333ad8>` above the turn and `[pasted · 8 lines]` as the chat's name.
  The first line of the paste would say what the chat is about.

## 007 · RAT offers to commit although the task said not to

- **Status:** open, small
- **Seen:** 2026-12-27, agent-p, RAT at `1dfa812d`
- **What happens:** the task said "Do not commit". The turn ended with a menu "Commit this? 1 Yes, commit now ← recommended", so one key
  press goes against the instruction. Not traced yet: the agent may have written the question itself.

## 008 · The turn token cap stops a normal feature halfway

- **Status:** open
- **Seen:** 2026-12-27, beauty-ai-consultant
- **What happens:** 4 of 9 turns stopped at "turn token cap 120,000 reached", three of them before the screens were connected, once with
  failing tests left behind. Each needed a hand-written "continue", and a new chat re-read the same files.
- **Pattern:** most of the budget went to reading files before the first edit. The turns that finished had one small, precise task.
- **Also:** after each stop the chat counted as "repeating itself", and the next message was held behind "recover first?" (see 004).
