# RAT turn graph: design

Date: 2026-12-24. Status: direction approved in chat; this document awaits review.

## Intent

Every chat turn that changes code follows one graph, written as data and walked by code. The model works inside a node
and never picks the next one. The user reads how a turn ended and what proves it, instead of watching the agent.

Two ideas, as in the [task graph](2026-12-23-task-graph-design.md): the path is explicit (graph), and whatever code can
enforce is not left to a prompt (after Lauren Tan). This time they apply to everyday turns, not only to `/tree`.

## What we know

From the 3,123 saved chat turns on this machine (December 2026):

- 624 turns changed code. **None of them ran a project check**, because no project has one set. `/check`, the automatic
  fix after a failed check and the switch to another lane all exist and have never run in real use.
- 309 of those 624 are labelled `verified`. That only means the agent's claims did not contradict its log.
- The automatic detection of "the user corrects the agent" matched only 17 prompts, several of them not corrections.

From the code:

- A turn already has a graph, but hidden: `WakeupEngine.execute_chat_turn` chains `_climb_ladder`,
  `_escalate_claude_model`, `_auto_continue`, the fix after a failed check and `_escalate_failed_check`. Each has its own
  conditions and limits, and no test shows all paths together.
- `rat/proof.py` can already test a change on the old code. Only `/tree` uses it.

## Goals

1. A turn that changed code runs a real check, in every project where RAT can find one.
2. One table holds every step, edge and limit of a turn, and a test walks all its paths.
3. The end of a turn says what is proven, and never more than that.
4. A correction can become a rule that code enforces on later turns.
5. A turn whose first attempt passes still costs one model call. The one exception: a bug fix that no test covers gets
   one more call to add that test.

## Non-goals

TLA+, Lean or any new dependency; running and screenshotting the user's app (a later project); rewriting `/tree` on
this table; starting `/tree` without being asked; cleaning up old import cycles; a graph editor; full-screen UI; renaming
commands.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **1 (recommended)** | One graph; edges depend on facts: did files change, did the check pass, does the old code fail | Nothing to guess before the turn. Only one branch needs to know that the task is a bug |
| 2 | One fixed graph per kind of task, chosen from the prompt (the sketch shown in chat) | Reads nicely, but a wrong guess sends the turn down the wrong path, and prompts mix Vietnamese and English |
| 3 | Send every task through `/tree` | Reuses the most code, but adds a planner call and time to small tasks |

Approach 1 keeps what the sketch promised. "The test must be red first" is checked by running the new test on the old
code, which costs time instead of a separate model call to reproduce the bug.

## Design

### The graph (`rat/flow.py`, pure)

| Node | What happened | Next |
|---|---|---|
| `do` (1 call) | stopped at its cap | `continue` |
| | failed | `stronger` |
| | no file changed | end: `answered` |
| | files changed | `rules` |
| `continue` (call) | as `do` | as `do` |
| `stronger` (call) | failed again | end: `failed` |
| | otherwise | as `do` |
| `rules` (code) | broken | `fix` |
| | fine, or none set | `check` |
| `check` (code) | failed | `fix` |
| | passed | `prove` |
| | none set, or too slow | end: `not checked` |
| `fix` (call) | visits left | `rules` |
| | none left | end: `failed`, offers `/tree` |
| `prove` (code) | the old code fails | end: `proven` |
| | the old code passes too, task is a bug | `add_test` |
| | the old code passes too, other tasks | end: `passed, no test covers it` |
| | only tests or docs changed, or cannot tell | end: `passed`, with the reason |
| `add_test` (call) | | `rules`, and no second `add_test` |

- **Limits:** `continue` 1, `stronger` 1, `fix` 2 (the second on another lane, as today), `add_test` 1. The existing token
  budget for loops (`RAT_LOOP_TOKEN_BUDGET`) stops `stronger`, the second `fix` and `add_test`. When a limit or the
  budget is reached, the turn ends with what is known so far; a run cut off at its cap ends `stopped`.
- **A failed check goes to `fix`.** Today it can restart the whole task on a stronger model first.
- **Rules and check judge the whole turn,** also when the last attempt changed nothing.
- **Settings keep working:** `RAT_AUTO_CONTINUE`, `RAT_FIX_CHECK`, `RAT_ESCALATE_CHECK`, `/ladder`. A pinned lane or model
  is not swapped where it is not swapped today. With `/ladder` on, `stronger` and the second `fix` climb the ladder.
- **A failed `add_test`** (the old code still passes) ends `passed, no test covers it`. When it breaks the check, the
  normal `fix` edge applies.
- **Cancel** ends the turn from any node. Files stay as they are, as today.
- **Turns in their own worktree** run `rules` and `check` there. `fix` and `prove` stay off for them, as `fix` is today.
- **A bug** is recognised by words ("fix", "bug", "lỗi", a pasted traceback). A wrong guess costs one call at most.

`execute_chat_turn` becomes a loop: run the node, turn the outcome into one of the facts above, ask the table. The five
hidden loops go. Their behaviour is first pinned by tests, then moved.

### Finding the check

When a turn changed code and the project has no check, RAT looks for one, once per project:

| Found | Proposed check |
|---|---|
| `pytest.ini`, a pytest section in `pyproject.toml`, or `tests/test_*.py` | `uv run --no-sync python -m pytest -q` with `uv.lock`, else the `.venv`'s python |
| `package.json` with `test` / `lint` scripts | those scripts, with the package manager of the lock file |
| `Cargo.toml`, `go.mod`, `Package.swift` | `cargo test`, `go test ./...`, `swift test` |
| `Makefile` with a `test` target | `make test` |

- Several matches are joined with `&&`. Nothing is installed.
- RAT offers it on the turn's last line, without blocking the prompt: `/check yes` uses it, `/check <cmd>` sets another,
  `/check off` means never for this project. It runs nothing before one of these.
- The answer is kept with the project. `/check <cmd>` undoes `off`.
- With nobody to ask (`rat run`, piped input) nothing is asked, and the turn ends `not checked`.
- **Slow checks:** a check whose last run took over 120 s does not run after every turn. The turn ends `not checked` with
  the time, and suggests a narrower command. A check that used to pass quickly and now
  hangs counts as failed. `prove` runs only when the check took 30 s or less.

### What a turn says at its end

One line replaces the current verdict line for turns that changed code:

```
do ✓ → check ✗ → fix ✓ → check ✓ → prove ✓   proven: a test fails without this change
do ✓                                          not checked: this project has no check · /check
```

- While it runs, the dock's existing single line names the current node.
- `/graph` prints the last turn's path with the reason for each edge. `/graph map` prints the whole graph, drawn from the
  table, so it cannot go out of date.
- The internal statuses `verified`, `low` and `rejected` stay for the router and old logs. A changed turn without a check
  is no longer recorded as `verified`, and the router learns nothing from it unless the run crashed.
- The path and the end are saved per project (`flows.jsonl`), so the measures below come from the log.

### Corrections become rules (`/correct`)

`/correct <what went wrong>` turns a correction into a rule for this project:

1. One model call proposes a rule, given the last turn's diff and the user's sentence.
2. RAT tests it without the model: it must hit the faulty diff. It also reports how many places in the project it hits now.
3. The user sees the rule, the hits and the message the agent will get, and accepts or drops it.
4. From then on the `rules` node runs it on lines a turn added, and a hit goes to `fix` with that message.

A rule is one of two things, kept in `.rat/rules.json` beside the hooks file (local, not committed by RAT):
- **pattern:** a regular expression, a file pattern and a message ("use X instead of Y").
- **import:** files matching A may not import B.

- Old hits never fail a turn: only added lines count.
- A correction that neither kind can express ("answer shorter") is refused with that reason, and nothing is saved.
- An unreadable rules file fails the node with a clear line, as the hooks file does.
- `/correct list` and `/correct rm <n>` manage the rules. There is no automatic prompt: the detection is too poor.

## Tests

All with fake agents, no model calls.

- **Every path:** a test walks the table through all outcomes and asserts that each path ends, no path makes more than
  6 model calls, every node is reachable, and `proven` is only reached through a check that passed.
- **Old behaviour:** the five loops are pinned before the move, settings and pinned lanes included.
- **Finding the check:** one small folder per row, plus "none", "several" and "never".
- **Rules:** old hits ignored, a rule that misses the faulty diff refused, a broken file reported.
- One real turn at the end, on Haiku, about $0.02.

## Order of work

Each step works on its own and can be used before the next:

1. Find the check, and honest endings.
2. The graph table, replacing the hidden loops.
3. `prove` and `add_test` in chat turns.
4. The path line and `/graph`.
5. `/correct`.

## Measure of success

After two weeks of normal use, read from the log, no eval needed:

- At least 80% of turns that change code in a project with tests ran a check (today 0%).
- How often `fix` turned a failed check into a passed one, and what it cost. If that is under half, `fix` goes back to
  one visit.

## Left to the builder

Helper names, exact wording, the bug word list, how facts are carried from the engine to the table.
