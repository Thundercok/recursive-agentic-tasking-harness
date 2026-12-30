# Experiments and routes taken

What we tried, what failed, and why. Add a row when a route is dropped, so nobody repeats it.
Cost figures are from `~/.local/state/rat/runlog.jsonl`, Dec 8–15 2026 (765 priced Claude runs, **$131.99**).

## Failed or dropped

| Date | Route | Result | Why it failed | Now |
|:---|:---|:---|:---|:---|
| 12-15 | Backfill `cost_usd` from the result event's `total_cost_usd` | Showed **$1,218** vs a true $132 | `total_cost_usd` is cumulative for the whole process, so a persistent session counts every earlier turn again | `model_usage_since_last_result` (per run); `rat/cost_backfill.py::result_cost` |
| 12-15 | Judge cost by the runlog `tokens` field | Misleading | Mixes cache writes with output; `est_tokens` sums to 0.49M against 29M actual, so the 16k `max_tokens` budget gates nothing | Log dollars (`cost_usd`), read with `/cost` |
| 12-15 | Leave the `claude` lane with no model | 75 runs on Opus cost **$62** | RAT passed no `--model`, and `--setting-sources project,local` hides the user's own default, so the CLI fell back to Opus | Lane default is `haiku`; Sonnet and Opus are opt-in (`rat/lanes.py`) |
| 12-15 | Model ladder on Hydrogen low / Carbon medium / Carbon high | Replaced | Carbon is never worth its cost; Hydrogen only wins at the cheap, low-score end | Neon low / medium / high on `agy-gemini` |
| 12-15 | Hard stop at about 30 model calls, then ask | **Not built** | The long runs are not stuck, an ask gets answered "go on", and people start a new chat when something is really wrong or the work is done. Turn limits never helped much | Needs an automatic action, not a question |
| 12-18 | Web Desk as a full workbench: debug terminal, Ask/Translate (Agent-P), Notes, Documents/PDF reader, prepaid meter, web token-diet ledger, vitals and evolve drawers | Cut | Too much upkeep for a front end friends only need for chat, run output and settings | Desk keeps chat, runs, history, status and settings; removed code is in `~/github/_archive/rat-desk-cut-20261218` |
| 12-25 | Start new `agy` chats without the warm process, to hit the prompt cache | Dropped | 4 live chats on Gemini Helium, 2 warm and 2 normal: no cache hit in any. In the logs Helium never reused it for a new chat (78 of 78). Normal runs that log only a run total look cached but may not be | Launch mode unchanged. Untested on Neon, Carbon and Hydrogen; ceiling about 4% of the `agy-gemini` lane |
| 12-25 | Attach the code around a search hit automatically, to save Claude's follow-up read | **Not built** | Replayed on 2,005 logged searches: the attached code covered the next read in 2-8% of cases, and the net was a loss in all 18 settings (-0.6% to -10% of the Claude lane) | Look-ups that could have been sent together are 2.7% of the lane |
| earlier | `/tree` real task: "Extend `common` with `http.server` JSON helpers" | Root failed | `max_replans=1` was used up by one leaf failure; the tree never went deeper than one level; the replan split 4 ways | Nested-split tests added (`tests/test_recursive.py`); the real task is **not re-run yet** |
| 12-26 | Give Claude cheap `scout` and `runner` subagents (`--agents`) by default | **0** calls in 209 sessions, for about 280 system tokens each | The model reads and runs things itself; 475 tool outputs over 10 KB (up to 603 KB) went into the main chat anyway | Off by default (`RAT_CLAUDE_HELPERS=1` turns them on); `rat/context_guard.py` blocks whole reads of big files |

## Long turns: what the data says

58 runs with 31 or more model calls are 8% of runs and about **half the spend** ($68.50 of $132).

- Not the prompt: median prompt is about 590 characters for the top 10% of runs and 540 for the rest.
- Not thrashing: median share of exact-repeat tool calls is 0%, and the median tool-error share is 0%.
- Real work: 25 of 58 verified with a diff, but the not-verified rate climbs from 28% (1–5 calls) to 44% (31+).
- The cost is re-reading context: about 29 calls per top run, each re-reading about 35k tokens (about 1M cache-read tokens per run).
- Bash is 80% of the tool calls, and about 43% of those are `grep`, `sed`, `cat` or `ls` used as a file explorer.
- One project, `tempotec-v1-multitool`, is $87 of the $132.
- Unpinned runs (then Opus) are 65% of the 31+ call runs.

## Where the dollars go (fitted from 765 runs)

Per-token rates fitted from the logs: Sonnet 5.5 is about $4/M cache write, $0.10/M cache read, $10/M output. Opus 5.5 is exactly 2x that.

| Model | Cache write | Cache read | Output |
|:---|---:|---:|---:|
| Sonnet 5.5 | 56% | 26% | 18% |
| Opus 5.5 | 38% | 39% | 23% |

- A cache read costs 1/40 of a write, so re-reading context is cheap and **writing new context is the expense**.
- Chat length is not the driver: the starting context grows from 27k (turn 0) to 150k (turn 12+), but calls per turn fall from 9 to 4, and cost per turn stays flat at about $0.10–0.30.
- In 31+ call runs the first call already carries a median 72k context, and only 22% of re-read tokens come from growth during the run.
- **Idle gap over 1 hour:** 21 resumed turns cost $0.86 on average against $0.15 (under 5 min) and $0.23 (5–60 min). The cache is dead, so about 113k tokens are rewritten. That is about $15, 11% of spend. **Correction:** all 21 were logged before `context_action` existed, when no reset fired. Since then the 1h+ resumes that took a `cold_reset` (8 turns) cost $0.08 on average, so `context_controller.py` already handles this.
- The 5–60 minute resumes stay cheap (write share 3%), so Claude's cache lives well past 5 minutes. `context_controller.py` now uses a 3600s TTL for Claude (`CLAUDE_TTL_SECONDS`); other lanes keep 300s.

## Routes not yet tried

- ~~Handle the over-1-hour resume~~: already done by `cold_reset` in `context_controller.py`; the $15 was pre-feature runs.
- **Fix the cache TTL assumption** for the Claude lane (300 s in `context_controller.py`; the data says at least 1 hour).
- **Check output and thinking tokens** (18–23% of spend). Checked 2026-12-25: hidden thinking is 6.7% of Claude spend at list prices (Dec 8-23, exact `thinking_tokens`), more than half of it on Opus. Ladder turns (83% of Claude spend, Dec 19-23) already ran light/routine work at `low`; other shell turns sent the chat's own effort (`medium` unless changed). Fixed 2026-12-25, see Default effort. What a lower effort saves is still unknown.
- **Mask old tool output:** weak here. It targets re-reads, which are cheap, and only the 22% that comes from in-run growth. Rewriting earlier context also forces cache writes at 40x the read price. The research that reports large savings ([paper](https://arxiv.org/abs/2508.21433)) is not measured on Anthropic's cached pricing.
- ~~Steer the shell exploration~~ toward the Read and Grep tools: tried, mostly ignored, replaced 2026-12-25 (see Explore hint below).
- **Find out why `tempotec-v1-multitool` loops so much.**
- **Subagent cost:** no source we found measures whether helpers lower or raise cache cost. Measure from the usage block.

## Design rule

If a guard asks "continue?", the answer will be "go on". A guard has to act without a question (mask, trim, switch to a cheaper model, or start fresh) and only report afterwards.

## Unpinned Claude turns default to Haiku

RAT passed no `--model`, so unpinned turns ran on Opus (75 runs, $62, ~47% of spend). Now `claude_default_model()` in `rat/turn_budget.py` picks `haiku` (it first picked `sonnet`); `/model` pins still win. `RAT_CLAUDE_DEFAULT_MODEL=cli` restores the old behaviour. Check `/cost` after a few days.

## The 95h resume that "skipped" the reset

Not a bug. A `/trim` sat between the two Claude turns (`trim_chat` clears the conversation id), so the next turn started a fresh thread. `ctx_decision` only runs when a conversation id exists, so `context_action` was logged as `''`. The turn began at 50k tokens, not 134k. Gap measures must count `/trim` and `/handoff` turns as resets, not skip them.

## Cost controls (untested in real runs)

- **Turn-cap reset (removed 2026-12-22):** a cap stop used to clear the conversation id, so the automatic `continue` landed in a fresh thread that had forgotten the task (31 tasks looped 6+ times, Dec 15-22). A cap stop now keeps the thread and continues once (`RAT_AUTO_CONTINUE`, default 1).
- **Explore hint (reworded 2026-12-25):** Claude turns get a system-prompt line asking for all look-ups in one message. `RAT_EXPLORE_HINT=0` turns it off. The old line, prefer Grep/Glob/Read over Bash, was mostly ignored: 81-89% of look-ups on Dec 17-19 still used the shell. Before: about 5% of steps sent more than one call. If that has not risen after 200 Claude runs, remove the hint.
- **Default effort:** a chat where nobody picked an effort is on `auto`: Claude runs light/routine turns at `low` and the rest at `medium` (`RAT_CLAUDE_DEFAULT_EFFORT`; `cli` restores the CLI default). A picked effort wins; `/effort auto` undoes it. From 2026-12-25 the run log has each call's `effort`. After 200 routine Claude runs outside the ladder, compare `low` with `medium` on cost and verified rate; go back to `medium` if the verified rate drops.
- **Failure streak (tempotec loop):** 3 failed turns in a row (non-zero exit or a rejected verdict; a "low" verdict is not a failure) on one stateful lane clear its conversation id, so retries stop re-reading a long failing thread. `RAT_FAIL_STREAK=N` sets the count, `0` turns it off. The streak is kept in `fail_streaks.json` in the state dir, so it survives a restart.
- **Reset log:** every cap or streak reset appends a row to `~/.local/state/rat/resets.jsonl` (`task_id` matches the `runlog.jsonl` row, `reason` is `fail_streak` or `lost_session`; rows before 2026-12-22 may say `turn_cap`). Compare the cost of the turns after a reset with the ones before.

## `/tree` with parallel steps (2026-12-24)

**Real runs**, `rat tree --split --max-usd 1` on a throwaway repo with two small modules:

| Run | Lane | Result | Time | Cost |
|:---|:---|:---|---:|---:|
| 1: two edits, every cloud lane out of quota | ollama (qwen3:4b) | failed: two invalid plans, and the planner wrote files | 136 s | $0 |
| 2: the same two edits | claude | done, proven, both steps at the same time | 26 s | $0.17 |
| 3: two edits and a step that needs both | claude | done, proven | 40 s | $0.17 |
| 4: as run 3, planner really on haiku | claude | done, proven | 49 s | $0.02 |

- Run 1 led to three fixes: a tree no longer falls back to the local model, plan mode is read-only on ollama, and a local call costs $0 in the budget.
- In runs 2 and 3 the planner was $0.15 of $0.17: in plan mode Claude Code runs the alias `haiku` on Sonnet. `/tree` now names the full model there, and the plan costs $0.01 (run 4; its steps were also cheaper, from a warm cache).
- **Time, estimated from runs 2 and 3:** one step after the other would add the shorter of the two overlapping steps: about 40 s instead of 26 s, and 55 s instead of 40 s. The number of model calls is the same. Two small runs, no serial run beside them.

The default stays at 3 parallel steps on that evidence.

**Not measured:** whether `/tree` passes more large tasks than one direct attempt. `rat eval --tasks big --variant direct,tree,tree-serial --trials 3` would answer it (141 calls, estimated $1.86 at the median, $11.41 at p90). Not run, because of the price.

A plain `rat eval` now also runs the three `big` tasks. Name the tiers with `--tasks` to leave them out.

## The turn graph (2026-12-24)

**One real turn**, Haiku, a throwaway repo with a wrong discount formula and a passing test that did not cover it; the prompt named the wrong result.

- Path: `do ✓ → check ✓ → prove ✗ → add_test ✓ → check ✓ → prove ✓`, ending `proven`.
- 30 s, 2 model calls, $0.018. The second call added the test that fails on the old code.
- Without `prove` this turn would have ended on a green check that says nothing about the fix.
- It showed a bug: `/undo` and the card only knew the last call's edits, so undoing left the fix in place. They now use the whole turn's change.

**Not measured:** how often `fix` and `add_test` help on real work. `uv run python tools/flow_report.py` answers it after some days of use. One turn proves that the path works, not that results are better.

## Overhaul baseline (2026-12-24)

From `tools/scoreboard.py` on `main` before the overhaul; use numbers cover the last 14 days. Goals: [overhaul design](superpowers/specs/2026-12-24-overhaul-design.md).

| Number | Baseline | Target |
|:---|---:|---:|
| Largest import cycle, modules | 26 | 0 |
| Functions over 150 lines | 12 | 9 or fewer |
| Broad excepts that hide the error | 71 | 0 |
| Commands listed | 90 | 42 |
| Runs per day | 183.6 | |
| Turns that changed code | 480 | |
| Of those, ran a check | 0% | 80% |
| Raw logs | 4.04 GB | under 1 GB |
| RAT's own time before the agent, p90 | not logged | under 300 ms |

Runs per day hides a drop: 366 on 22 December, then 9 and 8.

## Smart and cheap (2026-12-30)

Why: [the plan](superpowers/plans/2026-12-30-smart-and-cheap.md). Counted with `tools/turn_waste.py`; one row of the run log is one agent call.

**Baseline**, before any change:

| Number | Whole log (3 to 30 December) | Since 23 December | Live log only |
|:---|---:|---:|---:|
| `turns` (calls) | 3,338 | 91 | 14 |
| `cap_stops` | 19 | 19 | 3 |
| `cap_again` (cut again right after) | 8 | 8 | 2 |
| `unpriced_claude` | 253 | 17 | 1 |
| `priced_usd` | 189.80 | 4.93 | 0.40 |
| `estimated_usd` | 0 | 0 | 0 |

- The caps are from 23 December, so the middle column is the one to compare with: 21% of the calls were cut.
- "Whole log" is the kept log and the live log together. The live log started empty on 29 December: subtract its column from a later count of it.
- All 17 calls without a price in the middle column were stopped by RAT. The older ones have no token split, so nothing can be estimated for them.
- Median tokens of a routine call since 23 December: 36,356 (40 calls); on the Claude lane 41,450 (32 calls).

**What changed** (30 December):

| Before | Now |
|:---|:---|
| A message sent while a turn ran started a new thread | It goes on in that turn's thread |
| RAT's own "continue" could read as a new topic and drop the stronger model | RAT's own prompts always belong to the task |
| A task the cheap model gave back kept a small task's limits | It counts as complex from then on |
| Routine turn: 120k tokens, 16 calls, 300 s on the ladder; 180k, 16, 300 s without | 300k, 40, 600 s; 400k, 40, 600 s |
| A stopped Claude run had no cost | Estimated from the priced runs of its model; `/cost` says how much is estimated |
| Corrections became skills, and an `ESCALATE:` line became an open task | Neither is learned from |
| Documents were handed over unseen | A prompt that names one asks the agent to look at the pages |

**Tried:**

- One real try on Haiku in a demo repo, $0.009: "now do the same for the other file", sent while the first turn ran, waited for it, ran in the same session and changed the right file.
- The chat the plan starts from, replayed without a model: its first automatic continue is no longer a new topic, and is complex.
- The estimate, on the 17 stopped Claude runs of the baseline: $6.19.
- **Not measured:** whether real work is cut less often and gets better. That is what the re-measure is for.

**Re-measure on 2027-01-08** with `uv run python tools/turn_waste.py`, minus the "live log only" column above.

- Good: `cap_stops` under 5% of `turns`, and no new `unpriced_claude`. A model needs five priced runs in the last 500 rows before a stopped run of it gets an estimate.
- Go back to smaller caps if a routine Sonnet call costs more than 20% above its median of $0.10 (33 calls since 23 December). Not by `tokens`, as was written here first: Claude's output is counted in full since the change below, so that number rises by itself.

## False alarms and Claude's output (2026-12-30)

**The verifier's "low".** Replayed with today's code on 2,764 kept runs, it called 1,038 of them (38%) doubtful. Of a sample read by hand, hardly any was a wrong claim.

| Cause | Now |
|:---|:---|
| A tool's output is one line of JSON in the log, so "# pass 9" or "OK" on a line of its own was never found: 127 of 202 runs told "no evidence for the tests" had it | Each event is unfolded to its texts |
| Only what a tool printed counted, so a quiet `git commit -q` or an edit outside the repo was no evidence | The commands and edits that worked count too |
| "tiles are merged", "the canvas is released" read as git and a release | The line has to speak of git, or begin with the deed |
| Every number was a claim, also "try 5 to 10 seeds" | Only a count of something done: "12 tests", "moved 120 rows" |

- Low: 1,038 → about 440 runs (16%). Of 435 verified runs taken at random, 433 stay verified and two are now rejected.
- Rejected for a test claim: 14 fewer, 3 new. Two of the new ones are wrong: one ended on a test that was meant to fail, one names its failure in the reply. The third is not settled.
- **Given up:** a made-up measurement ("45 ms") is no longer noticed. Files were the largest rest (398 remarks); see "Files" below.

**Files.** Any line with an edit word and a file name was read as "I changed this file": advice, plans, "the queue code at `ui.c`". Only 73 of the 398 were about a file changed in an earlier turn. Now the line has to say that this run did it ("Added … in `x.py`", "I removed", "`x.py` was updated"), and only the files that the deed is about count.

| Same 1,562 runs | Before | Now |
|:---|---:|---:|
| Remarks about files | 398 | 72 |
| Low | 440 | 321 |
| New remarks | | 0 |

- So low is about 12% of the 2,764 runs. The rejected ones are the same.
- What it still sees: of 174 lines that the old rule took for claims and whose file really was in the diff, 129 are still read as claims. Most of the other 45 only mention the file; about ten are claims in other words ("Wired …", "Log fix: `x.py`") that are now missed.
- **Git, right after:** "the pushed commit" describes a thing, and "Committed as `a3f7d77`" counts when a tool's output names that commit. Remarks about git 104 → 78, low 321 → 299.
- **Numbers and quiet tests:** "7 commits ahead" and "916 lines" say what the repo holds, so of the counts without a deed before them only tests, failures, errors and warnings are checked: 155 → 83. `make test > log; echo "exit=$?"` that printed 0 is evidence for the tests: 69 → 60. Low 299 → 244, about 9% of the 2,764 runs. **Given up:** a made-up "7 commits ahead" is no longer noticed.
- What is left there is fair: a count of tests that the log does not show. In 24 Gemini runs the log holds no test command at all.
- **Left on purpose:** 72 remarks where the reply does say a file was changed and this run did not change it. About 29 of them are about work of an earlier turn, and git's output names the file for about as many. Letting those pass would also let "Fixed `x.py`" pass when nothing was done, which is what this check is for.

**Claude's output tokens** were logged at the figure a message starts with: 44,786 of 330,919 since 23 December. Now the one at its end is taken, and list prices ($4 per million cache write, $0.10 cache read, $10 output, $3.20 input) give the CLI's own price within 1% on 41 of 41 Sonnet runs.

- With the real figures, 58 Sonnet calls cost $10.95: about half is new context, 30% output, 20% re-reading. The table "Where the dollars go" above has too little output.
- The 17 stopped runs cost $6.81, not $6.19. Rows logged before this keep the low figure, so an estimate for a stopped run is somewhat high until 250 newer runs are in the log.
- Repeated reading is not worth a fix: 7% of what tools returned was already in the same thread.

## Tools that no turn uses (2026-12-30)

Claude Code sends the definitions of its tools on every call. In 2,075 kept Claude runs, 16 of the 26 had never been called: artifacts, schedules, worktrees, notebooks, notifications. RAT now leaves them out (`_tool_args` in `rat/adapters/claude_code.py`; `RAT_CLAUDE_TOOLS=all` keeps them).

Context of a new thread, one real Sonnet call each, prompt "Reply with the word ok only." and none of the user's rules:

| Way | Tokens | Cost |
|:---|---:|---:|
| All 26 tools | 30,367 | $0.122 |
| Without schedules, worktrees and the like, artifacts kept | 26,968 | $0.108 |
| `--tools` with only the used ones | 15,022 | $0.060 |
| **`--disallowedTools` with the 16 unused ones** | **12,127** | **$0.049** |

- `--tools` is dearer because it drops ToolSearch, so each tool on the list is sent in full. It also had no way to find a tool that is needed once.
- The gain is on new threads and on threads whose cache is gone. A call that goes on in a cached thread saves about $0.002. Runs before 30 December often had 23 tools, without the artifact ones, so they would have saved less.
- A chat that is open while this comes in pays once for writing its thread again.
- Tried on Haiku through RAT's adapter: an edit, a command and a web page in one turn, all fine. In plan mode the reply may say that ExitPlanMode is not available: 1 of 3 turns, and 3 of 3 with all tools.
- What the tools return is not worth trimming: nearly all of it is code read in pieces under 20k characters.
