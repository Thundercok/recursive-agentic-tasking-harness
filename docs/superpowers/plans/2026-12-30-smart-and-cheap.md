# Smart and cheap: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** RAT stops forgetting, downgrading and cutting off work in the middle, and shows what the cut-off runs cost.

**Architecture:** Six small fixes at the places the logs point to, and one script that counts the same things before and after. No new subsystem and no new setting.

**Tech stack:** Python 3 in `rat/`, pytest, `tools/check.sh`.

**Spec:** the section "What the logs show" below.

## What the logs show

Kept log (`~/.local/state/rat-training/2026-12-30/rat/`) and live log (`~/.local/state/rat/`) together, read on 2026-12-30.

The case that shows it best is chat `c-ef2e4b` (a report in Word, night of 29 to 30 December). Eight calls, three of them cut by a cap, and the user sent the result back three times.

| # | What went wrong | Evidence | Cause |
|---|---|---|---|
| A | A message sent while a turn runs starts with no memory of that turn | Run `e932c8` began 1 s after `8166ba` ended well, in a new thread. `0d3450` → `c15883` on 28 December looks the same (2 s) | `run_turn` in `rat/desk_turn.py` loads `state` before it waits for the folder, so the thread id the running turn stores is not seen. Found by reading the code, then reproduced by the test of Task 2 |
| B | RAT's own "Continue the same task" is read as a new topic: the chat drops from the stronger model back to the cheap one | Replayed on the real turns: `shifted=True, 0/6 terms matched`. 15 of 417 continues in the kept chats | `assess_topic_shift` knows go-on orders, not RAT's other prompts |
| C | A task the model itself called too hard keeps a routine task's size and low effort | `size_of` gives `routine` for the task above, after `ESCALATE: Complex multi-document…` | `size_of` reads words only |
| D | Caps cut real work, and the work is done anyway | 19 cap stops, 14 continued by RAT, 5 of those cut again. After one stop agy sent 38,632 tokens again uncached, a third of the 120k cap | Caps go by a size guessed from words, and the guess says nothing: before the caps, "complex" Claude turns had a median of 3 calls (p90 9), "routine" also 3 (p90 11) |
| E | `/cost` leaves out the dearest runs | All 17 capped Claude runs have no cost. By their token split they are about $6, next to $4.56 logged for the runs with a split | The CLI reports dollars only in its last event, which a stopped run never sends |
| F | RAT learns from failures | "you fucked this up pretty bad" is stored as a verified skill. An `ESCALATE:` line is kept as an open task and sent again in later prompts | `record_turn` learns from every `verified` run, and an `ESCALATE:` reply is `verified` |
| G | Files are handed over without being looked at | v3 of the report: "chưa xem được". v2 and v3 were both sent back | Nothing asks for a look. One case only, so the fix is one line of prompt |

Already fixed on main, do not redo: a finished answer that crosses the cap (`82f940bb1`), a small cap used up by a cold start (`a42059bf9`), a typed "continue" keeping its task's size (`cd2590349`).

## Global constraints

- Work on your own branch, in your own worktree. Never push, merge or tag: that needs the user's yes.
- Commits: no `Co-Authored-By`, no mention of Claude. Stage files by name. One commit per task.
- Nothing visible changes on the Web Desk chat screen.
- Do not use classification by words to set a limit.
- Never delete or change anything in `~/.local/state/rat-training/`. Tests use `tmp_path`.
- After the last edit: `tools/check.sh` ends with exit code 0.

## Review focus

- Two messages are waiting, not one: the second also sees the first one's thread (Task 2).
- The waiting message goes to another chat in the same folder: it must not get this chat's thread (Task 2).
- A real new topic after a climb still drops the kept model (Task 3).
- A chat whose saved ladder file holds the old 120,000 gets the new limit, and one where the user chose 90,000 keeps it (Task 4).
- A model with fewer than five priced runs gets no made-up cost (Task 5).

---

### Task 1: a script that counts it

**Files:** create `tools/turn_waste.py`, `tests/test_turn_waste.py`

**Interfaces:** produces `count(rows: list[dict]) -> dict[str, float]` with keys `turns`, `cap_stops`, `cap_again`, `unpriced_claude`, `priced_usd`, `estimated_usd`; and `uv run python tools/turn_waste.py [runlog.jsonl ...]`, which prints one line per key.

- [x] Write the test: four rows in one chat (cap stop, cap stop, verified with cost 0.10, verified with cost 0.20 and `cost_source` "estimated") give `cap_stops == 2`, `cap_again == 1`, `unpriced_claude == 2`, `priced_usd == 0.10`, `estimated_usd == 0.20`. A cap stop is a row whose `reject_reason` contains `turn_cap`. `cap_again` is a cap stop whose previous row in the same `chat_key` was one too.
- [x] See it fail, write the script (runlog only, no raw files), see it pass.
- [x] Run it on the kept and the live runlog together. Expect `cap_stops` 19 or more, and at least 17 unpriced Claude runs. Put the numbers in a new section "Smart and cheap (2026-12-30)" in `docs/EXPERIMENTS.md`, as the baseline.
- [x] Commit.

### Task 2: a waiting message knows the turn it waited for (A)

**Files:** modify `rat/desk_turn.py` (`run_turn`); test in the file that has `test_two_turns_in_one_folder_run_one_after_the_other`

- [x] Write the test `test_a_waiting_message_goes_on_in_the_thread_of_the_turn_before`: hold the folder as that test does. While the second turn waits, store thread id `t-1` for the chat through a second `WorkspaceStore` on the same state dir. Release. The state the second turn is executed with gives `get_conversation_id(...) == "t-1"`.
- [x] Add the two cases from Review focus: two waiting messages, and a waiting message of another chat (it gets `None`).
- [x] See the first test fail. If it passes, cause A is wrong: stop, find the real cause in runs `8166ba` and `e932c8`, and correct the table above.
- [x] Fix: at the start of `go()`, load the state again and run the request with it (`dataclasses.replace(turn, state=...)`); the `SessionManager` used in `go()` gets the same state. What the user sent stays as it was read before the wait: text, agent, model, effort.
- [x] See the tests pass. Commit.

### Task 3: RAT's own prompts belong to the task (B, C)

**Files:** modify `rat/order.py`, `rat/context_controller.py` (`assess_topic_shift`); test `tests/test_topic_shift_gate.py`, `tests/test_task_size.py`, `tests/test_model_ladder.py`

**Interfaces:** `rat.order._is_rats_own` becomes public: `is_rats_own(prompt: str) -> bool`.

- [x] Tests:
  - `assess_topic_shift(CONTINUE_PROMPT, turns).shifted is False`, with two turns about a Word report that share no word with it. The same for a check-fix prompt and an escalation prompt.
  - A real new request after those turns is still `shifted is True`.
  - Engine level: a chat with `kept_rung=1` that gets `CONTINUE_PROMPT` plans rung 1, and the ladder file still has `kept_rung` 1.
  - `size_of(CONTINUE_PROMPT, turns) == "complex"` when a turn since the last request the user typed has `is_escalated(prompt)`. `size_of(escalation_prompt(...), turns) == "complex"`.
  - A new request typed after an escalated one has its own size.
- [x] See them fail. In `assess_topic_shift`, return not shifted with reason "RAT's own prompt", beside the `parse_order` case. In `size_of`, return "complex" for the escalated cases before it classifies by words.
- [x] See them pass. Commit.

### Task 4: caps stop runaways, not work (D)

**Files:** modify `rat/model_ladder.py`, `rat/context_controller.py`, `rat/turn_plan.py`, `rat/engine.py` (`_execute_once`), `tools/gen_config_doc.py`, `docs/CONFIG.md` (generated); test `tests/test_task_size.py`, `tests/test_model_ladder.py`, `tests/test_ladder_rung_model.py`, `tests/test_context_controller.py`

| Limit | Now | New |
|---|---|---|
| Ladder, tokens, routine | 120,000 | 300,000 (as complex) |
| Ladder, calls, light / routine / complex | 15 / 16 / 32 | 15 / 40 / 40 |
| No ladder, tokens, routine | 180,000 | 400,000 (as complex) |
| No ladder, calls, light / routine / complex | 10 / 16 / 28 | 15 / 40 / 40 |
| Wall time, routine | 300 s | 600 s (as complex on the ladder; without a ladder both get it) |

Why 40: before the caps 5% of Claude turns took more than 16 calls and 1% more than 32. Why the time too: a call takes about 11 s, so 40 calls do not fit in 300 s.

What still stops a runaway: `ToolLoopGuard`, the 40 calls, the tokens, `loop_token_budget`, and one automatic continue. The price: a runaway routine turn can now spend 300k tokens instead of 120k before it is stopped.

- [x] Change the tests that pin the old numbers to the table, and add:
  - `load_ladder` on a file with `caps.routine == 120_000` gives 300,000; with 90,000 it keeps 90,000. (`keep_rung` saves the defaults into the chat's file, so without this old chats keep the old cap. Follow `OLD_MAX_MODEL_CALLS`.)
  - `build_exec_kwargs` gives a routine ladder turn twice `default_timeout`, a light one once.
- [x] See them fail, change the numbers, see them pass. `ask`, `plan` and `architect` limits stay as they are.
- [x] Generate `docs/CONFIG.md` with `tools/gen_config_doc.py`. Its row for `RAT_TURN_TOKEN_CAP` names old numbers (200k/500k/1M): write the real ones.
- [x] Commit.

### Task 5: a stopped run has a cost (E)

**Files:** modify `rat/pricing.py`, `rat/turn_log.py`, `rat/cost_report.py`; test `tests/test_cost_logging.py`

**Interfaces:** `estimate_from_split(split: TokenSplit, model: str, priced: Iterable[RunLogEntry]) -> float | None` in `rat/pricing.py`.

- [x] Tests:
  - Weight of a run = `32*input + 100*output + 40*cache_write + 1*cache_read` (the ratios in `docs/EXPERIMENTS.md`). With five priced runs of the model at $0.000001 per weight, a stopped run of weight 1,000,000 costs $1.00.
  - Median, not mean: one of the five at ten times the rate changes nothing. (In the real log one run is off by 11.6 times.)
  - Four priced runs, or only runs of another model: `None`.
  - Rows with `cost_source` "estimated" are never used as `priced`.
  - `log_agent_call` for a Claude run with a split and no dollars writes that cost with `cost_source="estimated"`. A run the CLI priced keeps "provider".
  - `/cost` adds the line `of which $X estimated: runs RAT stopped, which report no price`, only when there are any.
- [x] See them fail, implement (the last 500 runlog rows are enough), see them pass.
- [x] Do not rewrite old rows. Commit.

### Task 6: learn only from what worked (F)

**Files:** modify `rat/turn_record.py`; test `tests/test_skills.py`

- [x] Tests on `record_turn`, each with a verified outcome and a tool trace:
  - A reply for which `parse_escalate` finds a reason: no skill saved, `extract_ollama_events` not called.
  - A request for which `rat.vitals.is_correction` is true: no skill saved, the ledger is still updated.
  - "add a header to every page of the report": a skill is saved, as today.
- [x] `is_correction("you fucked this up pretty bad")` is false today: add the phrase to `rat/vitals.py` with a test.
- [x] See them fail, implement in `record_turn`, see them pass. Leave skill files on disk alone. Commit.

### Task 7: look at the file before handing it over (G)

**Files:** modify `rat/prompting.py`, `rat/turn_context.py` (where `jobs.prompt_hint()` is added); test `tests/test_look_first_hint.py`

**Interfaces:** `look_first_hint(prompt: str) -> str` in `rat/prompting.py`.

- [x] Tests: the hint is there for a prompt that names a `.doc`, `.docx`, `.pptx`, `.xlsx` or `.pdf` file, also in capitals and with a space in the path. It is `""` for `fix rat/engine.py` and for a prompt with only a `.png`. The exact text:

  `[DOCUMENTS: before you say a document is done, render it to an image and look at every page you changed. If you cannot, say so in the first line of the reply.]`

- [x] It is added in build mode only, and not on a lean turn. See the tests fail, implement, see them pass. Commit.

### Task 8: prove it

- [x] `tools/check.sh`, exit code 0. Say it if a test only passed on its second try.
- [x] One real try in a demo repo with its own `RAT_STATE_DIR` and `RAT_PROJECTS_DIR`, on `haiku`, at most $0.20. Send a task that takes some seconds, and while it runs a second message that only makes sense with the first ("now do the same for the other file"). Both runs must show the same session id in the raw logs. If the Claude limit is empty, say "not tried".
- [x] Replay `c-ef2e4b` without a model: `assess_topic_shift` and `size_of` on its real turns give not shifted and `complex` for the first continue. Do not commit any text from that chat.
- [x] In `docs/EXPERIMENTS.md`, under the baseline: what changed, and the re-measure on 2027-01-08 with `tools/turn_waste.py`. Good means cap stops under 5% of calls (19 of 75 from 23 to 30 December, 25%) and no Claude run without a cost. Go back to smaller caps if the median tokens of a routine turn rise by more than 20%.
- [x] Commit.

## Not in this plan

- Guessing the size of a task better: no signal was found in the words, so Task 4 stops depending on it.
- Sending less at the start of a turn: a new Claude thread starts at about 17k tokens, already lean.
- The eight Claude runs that ended with exit code 1 on 28 December: not looked into.

## Changed while doing it

- Task 1: `unpriced_claude` counts only Claude runs that used tokens; a run that died before its first model call misses no price.
- Task 3: `plan_turn` also gets `climbed`. Being complex would have started a climbed task on Opus where the user allowed it; it stays on the rung it climbed to.
- Task 7: the hint stands after the request (`_closing_words`), not beside `jobs.prompt_hint()`. There it would have changed the project instructions, and a resumed thread would have been sent all of them again.
- Task 8: the tests of `/api/rat/board` and `/api/rat/line` passed only in the main folder and failed in every worktree, also before this plan. Their setup now records the project, as a real turn does.
