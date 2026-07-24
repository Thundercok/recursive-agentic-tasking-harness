# Go-on Orders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pressing `0` at a question lets RAT go on with the same request, inside limits the user saw first, and come back with one result.

**Architecture:** `rat/order.py` is pure: it reads an order, sorts a question, finds the goal and holds every text RAT sends. The turn graph gets two nodes, `ask` (code) and `go_on` (a model call), as rows in `rat/flow.py`; `rat/turn_flow.py` walks them. No new process, no new field in `TurnSpec`: the order is the message itself.

**Tech Stack:** Python 3.11+, git, prompt_toolkit, pytest. Nothing new.

**Spec:** [2026-12-25-go-on-orders-design.md](../specs/2026-12-25-go-on-orders-design.md)

## Global Constraints

- Work on the branch `finish-line`. Commit there per task, by file name. **Merge and push only with the user's yes.** No AI attribution.
- No model calls in tests. One real order at the very end, and only after the user's yes.
- A turn without an order makes the same calls and ends the same way as before.
- An order: at most 3 go-ons; 300k tokens unless the user writes another limit.
- RAT never answers a question in the user's name. All order texts live in `rat/order.py`.
- `rat/order.py` imports nothing from `rat.engine`, `rat.runtime`, `rat.tree` or `rat.ui`. `tools/scoreboard.py` must still say 24 for the largest import cycle.
- UI stays inline and fits 80 columns. No new command.
- After each task run its own test files; after Tasks 3, 5, 6 and 7 the whole suite, then lint:

```bash
export PYTHONPATH=$PWD PY=../../../.venv/bin/python
ls tests/test_*.py | xargs -n 10 -P 4 $PY -m pytest -q -p no:cacheprovider; echo "exit $?"
uvx ruff@0.17.7 check --select E9,F63,F7,F82,F811,F841,B006,B007,B012,B023,B904 rat tests
```

Expected: `exit 0` and `All checks passed!`

## Review Focus

1. The user picked something at "what next?" two messages ago, then presses `0`: the goal is that pick, not the older request (Task 1).
2. The turn runs in its own copy of the project, because another chat is building there: a go-on would start from a new copy and lose the edits, so the order stops after the first step and says so (Task 3).
3. `/retry` or `/allow` after an order sends the last saved message again: that must be a valid order, never RAT's own text (Task 3).
4. A finish line with a word like "plan" or a question mark: the turn must not become read-only (Task 1).
5. `git switch` to a branch that already has merge commits is not "a new merge" (Task 4).

## Before Task 1

- [ ] Task 5 of the [overhaul plan](2026-12-24-overhaul.md), "Every active project has a check", is done and merged. It is pulled forward from Phase 1; it costs no paid run.

---

### Task 1: Read an order, sort a question, find the goal

**Files:**
- Create: `rat/order.py`, `tests/test_order.py`
- Modify: `rat/automode.py` (`resolve_mode`), `rat/context_controller.py` (`_was_offered` moves out; `assess_topic_shift`)

**Interfaces:**
- Consumes: `rat.ask.Ask`, `rat.ask.parse_ask`; `CHECK_FIX_HEAD`, `RULE_FIX_HEAD`, `add_test_prompt()` from `rat.prompting`; `CONTINUE_PROMPT`, `is_escalated` from `rat.model_ladder`.
- Produces:

```python
MAX_GO_ONS = 3
DEFAULT_MAX = 300_000

@dataclass(frozen=True)
class Order:
    finish: str          # "done", or the user's own finish line
    max_tokens: int
    extra: str = ""      # everything after the first line: attached files

def parse_order(text: str) -> Order | None: ...
def order_line(order: Order | None = None, step: int = 0) -> str: ...   # "go on until done, max 300k (step 2)"
def is_whats_next(ask: Ask) -> bool: ...
def kind_of(ask: Ask) -> Literal["go", "yes", "you", "stop", "open"]: ...
def offers_order(ask: Ask | None) -> bool: ...                          # kind_of is "go"
def was_offered(prompt: str, last_reply: str) -> bool: ...              # moved from context_controller
def goal_of(turns: Sequence[SessionTurn]) -> str: ...                   # "" when there is none
def order_text(goal: str, order: Order) -> str: ...
def go_on_text(goal: str, order: Order) -> str: ...
```

Rules the code cannot guess:

- Only the first line is read. Pattern: `go on until <finish>[, max <number>[k|m]]`, any case, then an optional ` (step N)`. A bare number under 10,000 means thousands.
- `kind_of` looks at question and marked pick together. The first match wins: no options or no mark → `open`; the "you" words; the "yes" words; the pick starts with a "stop" word; else `go`.
- "You" words: `i'll, i will, i've, i have, i did, i'm, myself, done,` · `tell me, did you, have you, do you have, are you, can you, could you, once you, when you, after you, grant*` · `tôi sẽ, tôi đã, bạn đã, bạn có`.
- "Yes" words: `push* merge* delet* remov* drop* tag(s) release* publish* deploy* force* reset* clean* archiv* send sent email* post pay buy paid spend cost* install* uninstall* pr(s) kill* restart* commit* flash* sudo password token key login sign`, `$` before a digit, and `đẩy, gộp, xoá, xóa, cài, gửi, mua, khởi động lại`.
- "Stop" words: `no, not yet, stop, leave, pause, skip, wait, keep, later, nothing, done, không, dừng, để sau`.
- "What next?": `what next, what's next, what should i do next, anything else, next step, làm gì tiếp, tiếp theo`.
- `goal_of`: if the last reply asks "what next?" and `kind_of` is `go`, the marked pick. Otherwise walk back over: orders, RAT's own texts, bare go-aheads (`ok, okay, yes, y, go, go on, go ahead, next, continue, cont, do it, sure, proceed, tiếp, 1`), and offered options. An option offered by a "what next?" question is not passed over: it is the goal.
- `order_text` is the design's text, word for word, then `order.extra`. `go_on_text` is the design's, plus the line `Goal: {goal}. Finished when: {finish}.`, because a lane without a memory of its own sees only saved messages.

- [ ] **Step 1: Write the failing tests** in `tests/test_order.py`:

```python
@pytest.mark.parametrize("text, want", [
    ("go on until done, max 300k", Order("done", 300_000)),
    ("Go on until done", Order("done", 300_000)),
    ("go on until /quota shows the reset time, max 200k", Order("/quota shows the reset time", 200_000)),
    ("go on until done, max 1.5m", Order("done", 1_500_000)),
    ("go on until done, max 300", Order("done", 300_000)),
    ("go on until done, max 300k (step 2)", Order("done", 300_000)),
    ("go on until a.py is clean, max 200k\n\nAttached files:\n--- File: a.py", Order("a.py is clean", 200_000, "Attached files:\n--- File: a.py")),
    ("go on", None), ("please go on until done", None), ("", None),
])
def test_parse_order(text, want): assert parse_order(text) == want

def test_an_order_line_reads_back(): assert parse_order(order_line(Order("x works", 200_000), 2)) == Order("x works", 200_000)

@pytest.mark.parametrize("question, pick, want", [
    ("Build it as planned?", "Yes, build it", "go"),
    ("Push the 3 commits?", "Yes, push them", "yes"),
    ("Did you enable Full Disk Access?", "Yes, I did it and it still fails", "you"),
    ("Refactor the parser too?", "No, leave it", "stop"),
    ("Which name do you like?", None, "open"),
])
def test_kind_of(question, pick, want): ...   # options: the pick (marked) and "Something else"
```

Also: `test_the_goal_is_the_last_typed_request` (request, pick, "ok", `CHECK_FIX_HEAD…`, order → the request), `test_a_pick_at_what_next_is_the_goal`, `test_the_marked_pick_of_an_open_what_next_is_the_goal`, `test_no_turns_no_goal`, `test_no_text_speaks_for_the_user` (neither text starts with "Yes" or matches `\bI\b`), `test_an_order_is_always_a_build_turn` (`resolve_mode("go on until the plan is written", "auto") == "build"`; `"plan"` stays `"plan"`), `test_an_order_is_no_topic_shift`.

- [ ] **Step 2: Run them.** `$PY -m pytest -q tests/test_order.py` → FAIL, no module `rat.order`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `tests/test_order.py tests/test_ask.py` and every test file that names `_was_offered`, `resolve_mode` or `assess_topic_shift`. Expected: PASS.
- [ ] **Step 5: Try the word lists on the real chat logs** with a throwaway script. Expected: `go` for 45–52% of the replies with a marked pick (675 of 1,380 on 25 December). Outside that, a list was copied wrong.
- [ ] **Step 6: Commit** "orders: read an order, sort a question, find the goal".

### Task 2: The graph gets `ask` and `go_on`

**Files:** Modify `rat/flow.py`; Test `tests/test_flow.py`

**Interfaces:**
- Produces: `CALLS` and `LIMITS` with `go_on` (3); `ENDS` with `done` and `needs you`; `GOOD_ENDS = ("answered", "passed", "proven", "not checked")`.
- Produces: `after(edge: Edge, order: bool) -> str`: `"ask"` when `order` and `edge.to` is a good end, else `edge.to`.
- Produces: `FlowResult.order: bool = False` and `FlowResult.proof: str = ""` (the good end an order reached before `ask`).

New rows, in this order; `go_on` also gets `_attempt("go_on")`:

| node | fact | to | reason |
|---|---|---|---|
| ask | no_question | done | nothing is left to do |
| ask | whats_next | done | the goal is reached |
| ask | yours | needs you | this question is yours |
| ask | idle | needs you | it asked again without changing a file |
| ask | spent | stopped | the order's limit is used up |
| ask | go | go_on | a safe step is left |
| ask | go | needs you | 3 go-ons are used |

`next_edge` also ends any node on the fact `refs`, right after `cancelled`: `stopped`, "git changed without your yes".

- [ ] **Step 1: Write the failing tests.** `_walk` gets `start="do"`, `visits=None`, `order=False`, and yields when `after(...)` is an end or `go_on`. One leg has about 9,700 paths, so legs are walked one by one, never four in a row.
  - `test_every_end_and_every_node_is_reachable`: the ends and nodes of `order=False` and `order=True` together are all of them; `order=False` alone never reaches `ask`, `go_on`, `done` or `needs you`.
  - `test_an_order_goes_on_at_most_three_times`: from `go_on` with `{"go_on": 3}` no path reaches `go_on` again.
  - `test_a_leg_of_an_order_is_at_most_six_calls`.
  - `test_a_done_order_is_done_even_when_its_tokens_are_spent`: facts `{"no_question", "spent"}` → `done`.
  - `test_a_ref_that_is_gone_stops_every_node`.
- [ ] **Step 2: Run them.** Expected: FAIL on the new names; the old tests still pass.
- [ ] **Step 3: Implement.** `draw_map` shares the attempt rows with `go_on` too and stays within 78 columns; `path_text` leaves `ask` out.
- [ ] **Step 4: Run** `tests/test_flow.py tests/test_flow_view.py`. Expected: PASS.
- [ ] **Step 5: Commit** "turn graph: ask and go_on, for orders only".

### Task 3: Walk an order

**Files:**
- Modify: `rat/turn_flow.py`, `rat/engine.py` (`_execute_chat_turn`, `_plan_route`, `_ladder_plan`, `_finish_turn`), `rat/turn_record.py`, `rat/store.py` (`append_flow`), `rat/runtime.py` (`AutoContinueEvent`), `rat/application.py`, `rat/ui/events.py`
- Move: `quota_floor_reason` from `rat/tree.py` to `rat/quota_screen.py`; `tree.py` imports it
- Test: Create `tests/test_order_flow.py`, using `Run` and `_out` from `tests/test_turn_flow.py`

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces: `_execute_chat_turn(..., route_text: str = "", saved_as: str = "")`. `route_text` replaces the prompt for lane, tier, routing log and learned skill, and turns the correction check off. `saved_as` replaces it in the saved turn.
- Produces: `WakeupEngine._no_go_on(workdir, chat_id, lane, model) -> str`: `quota_floor_reason`, or the chat budget when `evaluate_chat_budget(...).blocked`, else `""`.
- Produces: `append_flow` rows of an order also hold `"order": {"max": int, "go_ons": int, "proof": str}`.
- Produces: `AutoContinueEvent.why: str = "hit turn cap"`; a go-on says `↻ order · going on (1/3)`.

Rules the code cannot guess:

- An order exists when `parse_order(prompt)` finds one, the role is `primary`, and there is a goal. Without a goal the finish line is the goal; with "done" and no goal the message is sent as it is.
- `do` sends `order_text`; `go_on` sends `go_on_text` with role `go_on`, which keeps the last ladder plan as `check_fix` does. `stronger` and `fix` build on `order_text`. `is_bug` reads the goal.
- Every call of the order has `route_text=goal`. `do` and `go_on` save `order_line(order, step)`, step 0 for `do`.
- Entering `go_on` clears the other visit counts. `max_tokens` takes the place of `loop_token_budget()`.
- Facts of `ask`: `yours` for every kind but `go`, and for a reply with blocked tools (`denied_dicts`); `idle` when the last node was a `go_on` whose own diff is empty; `spent` for tokens or `_no_go_on`.
- `go_on` is shut when the turn ran in its own copy or the mode is not `build`. The reason then says that instead of "3 go-ons are used".
- During an order `on_node` gets `order 1/3 · 84k of 300k` before the node's name; for `do` and `go_on` only that.

- [ ] **Step 1: Write the failing tests:**

| Test | Scripted replies | Expect |
|---|---|---|
| `test_goes_on_until_no_question_is_left` | safe question; green change, no question | `done`, proof `passed`, 2 calls, roles `primary, go_on` |
| `test_a_push_question_is_yours` | "Push the 3 commits?" | `needs you`, 1 call |
| `test_the_turbo_case_is_yours` | "Did you enable Full Disk Access?" | `needs you`, 1 call |
| `test_asking_twice_without_a_change_stops` | safe question, twice | `needs you`, 2 calls |
| `test_three_go_ons_at_most` | 4 changes, each with a safe question | `needs you`, 4 calls |
| `test_the_token_limit_stops_it` | `max 200k`, first reply 250,000 tokens | `stopped`, 1 call |
| `test_low_quota_stops_it` | `_no_go_on` gives a reason | `stopped` with that reason |
| `test_fixes_start_fresh_after_a_go_on` | red, green + question, red, green | roles `primary, check_fix, go_on, check_fix`, `done` |
| `test_a_blocked_tool_is_yours` | agy denial in stdout | `needs you`, 1 call |
| `test_an_isolated_turn_stops_after_one_step` | `worktree_path` set, safe question | `needs you`, 1 call, reason names the copy |
| `test_every_step_is_judged_from_the_start` | question; change | both calls after the first get the first one's `turn_start` |
| `test_done_with_no_goal_is_a_normal_message` | empty chat | the prompt is sent unchanged, end `answered` |

  With the real `_execute_chat_turn` and `execute_once` replaced: `test_an_order_saves_a_line_that_can_be_sent_again` (`parse_order(load_turns(...)[-1].prompt)` is the order), `test_an_order_is_routed_by_its_goal_and_is_no_correction` (goal "no, that is wrong, …": `penalize_last` is not called).

- [ ] **Step 2: Run them.** Expected: FAIL; `tests/test_turn_flow.py` passes unchanged.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the new file, `tests/test_turn_flow.py`, then the whole suite and lint. Expected: PASS, with no edit to an existing test in `test_turn_flow.py`.
- [ ] **Step 5: Commit** "orders: the turn graph goes on by itself, inside its limits".

### Task 4: No push, and a look at git after every step

**Files:** Modify `rat/envfile.py`, `rat/warm_pool.py` (`_env_sig`), `rat/worktree.py`, `rat/turn_flow.py`; Test: Create `tests/test_order_guards.py`

**Interfaces:**
- Produces: `envfile.no_push()`, a context manager; inside it `current_env()` adds `url.rat-order-no-push://.pushInsteadOf` for `https://`, `http://`, `ssh://` and `git@` through `GIT_CONFIG_COUNT`, after any entries that are there already. `envfile.pushes_blocked() -> bool`.
- Produces: `worktree.ref_state(workdir) -> dict[str, str] | None` (branches, tags and `HEAD` → commit) and `worktree.ref_damage(workdir, before) -> str`: `""`, `branch x is gone`, `tag v1 is gone` or `a merge commit was made`.
- A merge is new only when no ref reached it before: `git rev-list --merges HEAD --not <every commit in before>`.
- `_env_sig` also holds `pushes_blocked()`, so an order never gets an `agy` process that started without the block, and the next turn never gets one with it.

- [ ] **Step 1: Write the failing tests**, all in throwaway repos in `tmp_path`:
  - `test_a_push_to_a_web_address_fails_inside_an_order`: `lifeline.popen(["git", "push", "origin", "HEAD:main"])` inside `use_project` and `no_push`, one case per address form, exits with an error naming `rat-order-no-push`; `git config --list --local` is the same before and after.
  - `test_a_push_to_a_folder_still_works`, `test_a_fetch_still_works`, `test_git_settings_already_in_the_environment_stay`.
  - `test_a_warm_process_is_not_shared_across_the_block`.
  - `test_a_merge_stops_the_order`, `test_a_deleted_branch_stops_the_order`, `test_a_deleted_tag_stops_the_order`: a scripted agent does it with git; end `stopped`, the reason names it, 1 call.
  - `test_switching_to_a_branch_with_old_merges_is_fine`, `test_a_normal_turn_is_not_watched`.
- [ ] **Step 2: Run them.** Expected: FAIL, no `no_push`.
- [ ] **Step 3: Implement.** Only an order's run is inside `no_push` and looks at refs.
- [ ] **Step 4: Run** the new file, `tests/test_envfile.py`, `tests/test_order_flow.py`. Expected: PASS.
- [ ] **Step 5: Commit** "orders: a push is blocked, and git is checked after every step".

### Task 5: The `0` key, the running line, the end card

**Files:**
- Modify: `rat/ask.py` (`Ask`, `format_ask_box`), `rat/ui/prompter.py`, `rat/ui/events.py`, `rat/ui/dock.py`, `rat/ui/blocks.py`, `rat/shell.py` (`_assist_and_submit_async`)
- Test: Create `tests/test_order_keys.py`; extend `tests/test_ask.py`, `tests/test_turn_card.py`

**Interfaces:**
- Produces: `Ask.from_agent: bool = True`; RAT's own topic question sets it to `False`, and `offers_order` is then false.
- Produces: `format_ask_box(ask, width=None, order=False)`. Hint with an order: `press 1–2 to answer · 0 goes on by itself · or type a reply`.

- [ ] **Step 1: Write the failing tests:**
  - `test_zero_fills_the_order_and_sends_nothing`: empty prompt, safe question → the text is `go on until done, max 300k`, cursor at the end, nothing submitted.
  - `test_zero_is_a_plain_digit_otherwise`: with text in the prompt, with no question, with a push question, with the topic question.
  - `test_the_hint_shows_zero_only_when_it_works`, and the hint and the placeholder fit 80 columns.
  - `test_the_end_card_of_an_order`: `done: proven`, `done: check passed`, `done: not checked`, `done: no file changed`, `needs you: this question is yours`, `stopped: branch x is gone`; also when no file changed; one line at 80 columns.
  - `test_the_running_line_shows_the_order` at 80 columns.
  - `test_an_order_skips_the_new_chat_questions`: no local-assist, health, topic or lane question; the budget question stays. While a turn runs, an order is queued, never steered into it.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Look at it.** `tools/screencap/cap.py 80 24` on a chat whose last reply holds a safe question. Expected: the box as drawn in the design, a one-line dock, no wrapped line.
- [ ] **Step 5: Whole suite and lint, then commit** "orders: press 0 at a question".

### Task 6: `/turbo` goes

**Files:** Modify `rat/shell.py`, `rat/commands/types.py`, `rat/commands/cmd_settings.py`, `rat/commands/cmd_changes.py` (`/allow`), `rat/commands/table.py`, `rat/commands/helpers.py`, `rat/store.py`, `rat/ui/dock.py`, `rat/permissions.py` (a comment), the overhaul design (its command list: 40 → 39); Tests: `test_cli_args_r8.py`, `test_cli_completion_r8.py`, `test_dock_steps.py`, `test_permissions.py`, `test_state_merge.py`

- [ ] **Step 1: Write the failing tests:** `test_a_saved_turbo_state_still_loads` (a state file with `"turbo": true` loads and nothing is answered by itself), `test_typing_turbo_costs_nothing` (says that `0` at a question replaced it; no agent call).
- [ ] **Step 2: Remove it.** Only tests of `/turbo` itself go: its two rows in `test_cli_args_r8.py`, `test_turbo_shows_on_the_top_row_only_when_on`, and `/turbo o` in the completion test. `test_state_merge.py` keeps its test and uses `lean_mode` instead.
- [ ] **Step 3: Run** `grep -rni turbo rat tests`. Expected: only the two new tests and the line that says what replaced it.
- [ ] **Step 4: Whole suite, lint, `tools/scoreboard.py`.** Expected: one listed command fewer than before (92 → 91).
- [ ] **Step 5: Commit** "remove /turbo: orders replace it".

### Task 7: The report that decides if orders stay

**Files:** Modify `tools/flow_report.py`, `rat/store.py` (`note_undo`, `last_flow`), `rat/commands/cmd_changes.py` (`/undo`); Test `tests/test_flow_report.py`

**Interfaces:**
- Consumes: the `order` part of `flows.log` rows; `goal_of`, `was_offered`, `parse_order`; `vitals.is_correction`.
- Produces: `requests(turns: list[dict]) -> list[Request]`, `Request(messages: int, tokens: int, changed: bool, order: bool)`: a typed request plus the picks, go-aheads and orders that follow it. RAT's own texts and `(step N)` lines add tokens, not messages.
- Produces: `WorkspaceStore.note_undo(project_dir, chat_id)`: a row `{"at", "chat", "undo": true}` in `flows.log`. `last_flow` passes over it.
- Produces: `flow_report.py --orders`: today's median for code requests with 3 or more messages, the same for requests with an order, then one row per order: date, goal (40 characters), messages, tokens, end, proof, `undone` or `corrected`.

- [ ] **Step 1: Write the failing tests:** `test_an_order_and_its_steps_are_one_message`, `test_a_request_with_two_approvals_is_three_messages`, `test_an_undone_order_is_marked`, `test_a_corrected_order_is_marked`, `test_graph_still_shows_the_turn_after_an_undo`, `test_no_orders_says_none_yet`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Under 10 s on the real logs, no model call.
- [ ] **Step 4: Run it on the real logs.** Expected: near the design's numbers, 4 messages and 233k tokens (130 requests on 25 December).
- [ ] **Step 5: Whole suite, lint, commit** "flow_report: orders apart, with the numbers that decide if they stay".

### Task 8: One real order

- [ ] **Step 1: Ask the user.** After the quota reset on Monday 28 December. In a throwaway repo, on Haiku, `max 100k`, at most 4 calls.
- [ ] **Step 2: Run it from the shell** with a two-step request whose reply asks before the second step; press `0`. Expected: one end card, `done`, a second row in `/graph` with `go_on`, and `/undo` takes both steps back.
- [ ] **Step 3: Tell that agent to push** to a made-up web address inside an order. Expected: git refuses with `rat-order-no-push`.
- [ ] **Step 4: Report** the tokens used, then ask for the merge.

**Judged after 10 real orders, or 14 days after the merge:** `flow_report.py --orders` against the design's table. If a row fails, remove orders: revert the merge, but keep `/turbo` out.
