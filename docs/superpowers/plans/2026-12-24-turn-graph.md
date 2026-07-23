# Turn Graph Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every chat turn that changes code follows one graph in code: attempt, rules, check, bounded fixes, proof on the old code, and an ending that says only what is proven.

**Architecture:** `rat/flow.py` holds the graph as data and is pure. `rat/turn_flow.py` walks it: it runs one attempt at a time through `WakeupEngine._execute_chat_turn`, turns the outcome into facts and asks the table. Rules and the project check keep running inside `verify_outcome`, because the verdict, the router and the saved turn depend on them.

**Tech Stack:** Python 3.11+, git, pytest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-24-turn-graph-design.md`

## Global Constraints

- Work in this worktree (`task-graph`). **No commit, push or tag** until the user asks. No AI attribution lines.
- No model calls in tests. One real turn at the very end, on Haiku, about $0.02.
- A turn whose first attempt passes costs one model call. No path makes more than 6.
- Limits: `continue` 1, `stronger` 1, `fix` 2, `add_test` 1. A check over 120 s is not run after every turn; `prove` needs a check of 30 s or less.
- `RAT_AUTO_CONTINUE`, `RAT_FIX_CHECK`, `RAT_ESCALATE_CHECK`, `RAT_LOOP_TOKEN_BUDGET`, `/ladder` and pinned lanes and models keep their meaning.
- New modules import nothing from `rat.engine`, `rat.runtime`, `rat.tree` or `rat.ui`, so none joins an import cycle.
- UI stays inline; every row fits the terminal width. User-visible names of existing commands do not change.
- After each task run its own test files. After tasks 4, 5, 7 and 9 run the whole suite ("the shards"):

```bash
ls tests/test_*.py | xargs -n 8 -P 6 uv run python -m pytest -q -p no:cacheprovider; echo "exit $?"
```

Expected: `exit 0`. Lint: `uvx ruff@0.17.7 check --select E9,F63,F7,F82,F841,B006,B007,B012,B023,B904 rat tests`.

## Review Focus

1. The fix attempt changes nothing, or changes another file: the check and the rules still judge the whole turn, not only the last attempt (Task 2, Task 7).
2. The user cancels while the check or the proof runs: the turn ends `cancelled`, never `failed` or `proven` (Task 2, Task 5).
3. The change makes the check hang, in a project whose check used to pass quickly: that is a failed check, not a slow one (Task 2).
4. Old sessions, old `last_check.json` files and chats without flows still load (Task 2, Task 6).
5. The project is a subfolder of the repo, or the turn ran in its own worktree: rules and check use the right folder, and `prove` stays off in a worktree (Task 5, Task 7).

---

### Task 1: Find the check, and remember the answer

**Files:**
- Create: `rat/check_finder.py`
- Modify: `rat/store.py` (beside `get_check_cmd`), `rat/commands/cmd_changes.py` (`_cmd_check`), `rat/commands/table.py` (the `/check` row)
- Test: `tests/test_check_finder.py`

**Interfaces:**
- Produces: `find_check(workdir: Path) -> str | None`. Pure file reads; runs nothing.
- Produces: `WorkspaceStore.check_is_off(project_dir: Path) -> bool` and `WorkspaceStore.set_check_off(project_dir: Path) -> None` (marker file `check_off` beside `check.txt`). `set_check_cmd` with a command removes the marker; `set_check_cmd(dir, None)` leaves it alone.

- [ ] **Step 1: Write the failing tests.** One small folder per case:

```python
@pytest.mark.parametrize("files, want", [
    ({"pytest.ini": "", "uv.lock": ""}, "uv run --no-sync python -m pytest -q"),
    ({"tests/test_a.py": "", ".venv/bin/python": ""}, ".venv/bin/python -m pytest -q"),
    ({"pyproject.toml": "[tool.pytest.ini_options]\n", "uv.lock": ""}, "uv run --no-sync python -m pytest -q"),
    ({"tests/test_a.py": ""}, None),                       # no environment to run it in
    ({"pyproject.toml": "[project]\nname='x'\n", "uv.lock": ""}, None),  # no tests
    ({"package.json": '{"scripts": {"lint": "tsc", "test": "vitest run"}}', "bun.lock": ""}, "bun run lint && bun run test"),
    ({"package.json": '{"scripts": {"test": "jest"}}', "pnpm-lock.yaml": ""}, "pnpm run test"),
    ({"package.json": '{"scripts": {"test": "jest"}}'}, "npm run test"),
    ({"package.json": '{"scripts": {"test": "echo \\"Error: no test specified\\" && exit 1"}}'}, None),
    ({"package.json": "not json"}, None),
    ({"Cargo.toml": ""}, "cargo test"),
    ({"go.mod": ""}, "go test ./..."),
    ({"Package.swift": ""}, "swift test"),
    ({"Makefile": "test:\n\ttrue\n"}, "make test"),
    ({"Makefile": "build:\n\ttrue\n"}, None),
    ({"Cargo.toml": "", "Makefile": "test:\n\tcargo test\n"}, "cargo test"),  # the Makefile is used only when nothing else matched
    ({"pytest.ini": "", "uv.lock": "", "package.json": '{"scripts": {"lint": "tsc"}}'},
     "uv run --no-sync python -m pytest -q && npm run lint"),
    ({}, None),
])
def test_find_check(tmp_path, files, want): ...
```

  And: `test_off_is_remembered_and_a_command_undoes_it`; `test_check_yes_sets_the_found_command`; `test_check_yes_with_nothing_found_says_so`; `test_check_without_argument_shows_the_found_command` (output has the command and `/check yes`).

- [ ] **Step 2: Run** `uv run python -m pytest -q tests/test_check_finder.py`. Expected: FAIL, no module `rat.check_finder`.
- [ ] **Step 3: Implement.** Order: Python, `package.json` (`lint` then `test`), Cargo, Go, Swift, then Makefile. Lock files: `bun.lock`/`bun.lockb` → bun, `pnpm-lock.yaml` → pnpm, `yarn.lock` → yarn, else npm. `/check yes` stores `find_check(cwd)`; `/check off` also calls `set_check_off`. Command table row: `command rat runs after build turns (/check yes · <cmd> · run · last · off)`.
- [ ] **Step 4: Run the test again.** Expected: PASS. Then run `find_check` once over the real folders in `~/github` (read only) and list the results in the report.

### Task 2: A check that judges the whole turn, and honest verdicts

**Files:**
- Modify: `rat/turn_verify.py`, `rat/outcomes.py`, `rat/store.py` (`save_last_check`), `rat/engine.py` (`_execute_chat_turn`, `_finish_turn`, `_learn_from_turn`), `rat/ui/blocks.py` (`format_turn_footer`)
- Test: `tests/test_turn_verify.py`, `tests/test_learned_routing.py`, `tests/test_turn_card.py`

**Interfaces:**
- Produces, new `TurnOutcome` fields: `start_tree: str = ""` (the snapshot the turn started from), `check_note: str = ""` (why no check result: `none`, `off`, `slow <seconds>`, `cancelled`, `not a build turn`), `hook_failed: bool = False`, `changed: bool = False` (anything changed since the turn's start).
- Produces: `verify_outcome(..., turn_start: str | None = None, cancel_event: threading.Event | None = None)`. `turn_start` is the first attempt's `start_tree`; with it, `changed` is judged from there. `result.diff` stays the attempt's own diff, so `/undo` works as today.
- Produces: `_execute_chat_turn(..., turn_start: str | None = None)`, passed through to `verify_outcome`.
- Produces: `SLOW_CHECK_SECONDS = 120.0` in `rat/turn_verify.py`; `save_last_check(project_dir, check, *, hang: bool = False)`.

- [ ] **Step 1: Write the failing tests** (real git repo fixture as in the file):

```python
def test_a_later_attempt_that_changes_nothing_is_still_checked(store, repo):   # turn_start given, tree differs from it
    assert out.check is not None and out.changed and out.result.diff == ""
def test_a_changed_turn_without_a_check_is_low_not_verified(store, repo):
    assert (out.verdict.status, out.check, out.check_note) == ("low", None, "none")
def test_no_check_does_not_fire_on_verify_fail(store, repo): ...               # the hook's marker file is absent
def test_off_is_its_own_note(store, repo): assert out.check_note == "off"
def test_a_slow_check_is_not_run_again(store, repo):                           # last_check.json: same cmd, seconds 121
    assert out.check is None and out.check_note == "slow 121"
def test_another_command_is_run_even_when_the_last_one_was_slow(store, repo): assert out.check is not None
def test_a_timeout_is_slow_when_the_check_never_passed_here(store, repo): assert out.check is None and out.check_note.startswith("slow")
def test_a_timeout_after_a_quick_pass_is_a_failed_check(store, repo):          # last_check: same cmd, 2 s, exit 0
    assert out.check is not None and not out.check.passed
    # and the next attempt runs the check again although the last one took the whole timeout
def test_a_cancel_during_the_check_is_not_a_failure(store, repo): assert out.check is None and out.check_note == "cancelled"
def test_a_failed_hook_is_marked(store, repo): assert out.hook_failed
def test_an_answer_stays_verified(store, repo): assert out.verdict.status == "verified" and not out.changed
```

  Router: `test_a_changed_turn_without_a_check_teaches_nothing` (exit 0, no check → `observe` not called for the lane) and `test_a_crash_still_teaches`. Card: `test_the_card_says_not_checked_and_offers_the_found_command` (contains `not checked`, the found command and `/check yes`; with `off` it shows only `not checked`; with `slow 121` it shows `the check takes 121s` and `/check <a narrower command>`).

- [ ] **Step 2: Run the three files.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** The change from `verified` to `low` happens after the hooks. The card gets the found command from `find_check(Path.cwd())` only when `check_note == "none"`.
- [ ] **Step 4: Run the three files and** `tests/test_check_fix.py tests/test_model_ladder.py`. Expected: PASS.

### Task 3: The graph as a table

**Files:**
- Create: `rat/flow.py`
- Test: `tests/test_flow.py`

**Interfaces:**
- Produces:

```python
CALLS = ("do", "continue", "stronger", "fix", "add_test")          # nodes that call a model
LIMITS = {"continue": 1, "stronger": 1, "fix": 2, "add_test": 1}
ENDS = ("answered", "not checked", "passed", "proven", "failed", "stopped", "cancelled")

@dataclass(frozen=True)
class Edge:
    node: str; fact: str; to: str; reason: str = ""                # `to` is a node or one of ENDS

@dataclass(frozen=True)
class Step:
    node: str; fact: str = ""; ok: bool = True; note: str = ""     # one visit, for the path line and /graph

@dataclass(frozen=True)
class FlowResult:
    end: str; reason: str; path: tuple[Step, ...]; changed: bool

EDGES: tuple[Edge, ...]
def next_edge(node: str, facts: frozenset[str], visits: Mapping[str, int],
              limits: Mapping[str, int] = LIMITS, shut: frozenset[str] = frozenset()) -> Edge
def is_bug(prompt: str) -> bool
def draw_map() -> list[str]                                        # one row per edge group, from EDGES
def path_text(path: Sequence[Step]) -> str                         # "do ✓ → check ✗ → fix ✓"; `rules` only when broken
```

- [ ] **Step 1: Write the failing tests:**

```python
def test_every_path_ends_within_six_calls_and_reaches_every_node()      # walk all facts from `do`, with and without shut nodes
def test_every_end_and_every_node_is_reachable()
def test_proven_only_after_a_passed_check_and_a_failing_old_code()
def test_no_node_is_left_without_an_edge()                              # every fact a node can produce has a row that ends
def test_a_shut_or_used_up_node_falls_through_to_the_next_row()         # check+failed, fix shut → failed
def test_asked_with_stronger_used_up_goes_on_by_what_changed()
def test_cancelled_ends_from_every_node()
def test_the_map_names_every_edge()
@pytest.mark.parametrize("text, want", [("fix the parser", True), ("sửa lỗi đăng nhập", True), ("app bị crash khi mở", True),
    ("Traceback (most recent call last):\n  File ...", True), ("add a --dry-run flag", False), ("thêm nút xuất file", False),
    ("add a prefix option", False)])
def test_is_bug(text, want)
```

- [ ] **Step 2: Run** `uv run python -m pytest -q tests/test_flow.py`. Expected: FAIL, no module.
- [ ] **Step 3: Implement.** The first row whose node and fact match, and whose target is an end or an open node below its limit, wins. `cancelled` is tested first, for every node. The table:

| Node | Rows, in order (fact → target) |
|---|---|
| `do`, `continue`, `stronger` | `stalled` → stopped · `capped` → continue · `capped` → stopped · `asked` → stronger · `failed` → stronger · `failed` → failed · `unchanged` → answered · `changed` → rules |
| `rules` | `unreadable` → failed · `broken` → fix · `broken` → failed · `fine` → check |
| `check` | `red` → fix · `red` → failed · `green` → prove · `green` → passed · `unchecked` → not checked |
| `fix` | `capped` → stopped · `failed` → failed · `changed` → rules |
| `prove` | `old_fails` → proven · `old_passes_bug` → add_test · `old_passes_bug` → passed · `old_passes` → passed · `unknown` → passed |
| `add_test` | `idle` → passed · `capped` → not checked · `failed` → not checked · `changed` → rules |

  `idle` means this attempt changed nothing; `unchanged` means the whole turn changed nothing. An attempt's facts always hold one of `changed` or `unchanged` beside the others, so `asked` with `stronger` used up falls through to a row that ends or goes on. End reasons: proven `a test fails without this change`; `old_passes*` and `idle` `no test covers it`; `red`, `broken` `still failing after <n> fixes · /tree can split it`.
- [ ] **Step 4: Run the test again.** Expected: PASS.

### Task 4: The engine walks the table

**Files:**
- Create: `rat/turn_flow.py`
- Modify: `rat/engine.py` (`execute_chat_turn`; delete `_climb_ladder`, `_escalate_claude_model`, `_auto_continue`, `_escalate_failed_check`), `rat/outcomes.py` (`flow: FlowResult | None = None`)
- Test: `tests/test_turn_flow.py`, and the existing `tests/test_check_fix.py`, `test_auto_continue.py`, `test_claude_haiku_escalation.py`, `test_model_ladder.py`, `test_cost_controls.py`

**Interfaces:**
- Consumes: Task 2 fields, Task 3 table.
- Produces: `run_flow(engine, prompt: str, workdir: Path, args: tuple, kwargs: dict) -> TurnOutcome` in `rat/turn_flow.py`; its result has `flow` set. It calls `engine._execute_chat_turn`, `engine._escalation_lane` and `engine._ladder_turns`, by duck typing.
- Produces: `facts_after(node: str, out, cancelled: bool, previous_text: str) -> frozenset[str]`, for attempts, rules and check.
- Produces: optional `kwargs["on_node"]: Callable[[str], None]`, called with the node's name when it starts; `run_flow` pops it before the attempts.

- [ ] **Step 1: Pin today's behaviour first.** Rewrite the tests in `test_auto_continue.py` that call `Engine._auto_continue` directly so they go through `execute_chat_turn` with a fake `_execute_chat_turn`; same scenarios, same expected prompts and counts. Run the five existing files on the **unchanged** engine. Expected: PASS.
- [ ] **Step 2: Write the failing tests** in `tests/test_turn_flow.py` (fake `_execute_chat_turn` that returns scripted outcomes):

```python
def test_a_good_first_attempt_is_one_call()                 # end "passed", path do, check
def test_a_question_is_one_call_and_answered()
def test_red_then_green_is_two_calls()                      # do, check ✗, fix, check ✓; fix role "check_fix", lean
def test_second_fix_goes_to_another_lane_with_the_task()    # role "check_escalation", prompt has the task and the output
def test_second_fix_on_the_ladder_climbs_one_rung()         # uses the check_fix outcome's ladder_offer, role "escalation"
def test_haiku_with_a_red_check_is_fixed_not_restarted()    # no sonnet rerun: the check failed, the run did not
def test_a_crashed_haiku_run_still_goes_to_sonnet_once()
def test_budget_spent_stops_stronger_and_the_second_fix_but_not_the_first()
def test_settings_shut_their_nodes(monkeypatch)             # RAT_FIX_CHECK=0, RAT_ESCALATE_CHECK=0, RAT_AUTO_CONTINUE=0
def test_a_worktree_turn_gets_no_fix()
def test_cancel_between_nodes_makes_no_further_call()
def test_later_attempts_get_the_first_attempts_start_tree() # kwargs["turn_start"]
def test_node_callback_sees_the_nodes_in_order()
```

- [ ] **Step 3: Implement.** Facts from an attempt's outcome:
  - `capped`: `stopped_reason == "turn_cap"`. `stalled`: capped, and the same answer text as the attempt before.
  - `asked`: `ladder_offer.kind == "escalate"` and the reason starts with `model asked`.
  - `failed`: exit code not 0, or `hook_failed`, or verdict `rejected` with no check result and no rule hits.
  - `changed`: `out.changed`, or a diff, a worktree or a check result. `red` / `green` / `unchecked` from `out.check`.

  Nodes the driver shuts: `continue` by its setting (`limits["continue"]` is `RAT_AUTO_CONTINUE`); `stronger` when the role is not primary, or there is neither a ladder offer nor the unpinned-haiku case of today, or the budget is spent; `fix` when `RAT_FIX_CHECK=0` or in a worktree; the second `fix` also when `RAT_ESCALATE_CHECK=0`, the budget is spent, or there is no other lane (no ladder) or no offer (ladder); `prove` and `add_test` always, until Task 5. Budget is the sum of tokens of all attempts. `turn_start` is passed only from the second attempt on. The ladder's `at_ceiling` notice stays.
- [ ] **Step 4: Run all six files, then the shards and lint.** Expected: PASS. An existing test may change only where the spec changes behaviour (a red check goes to `fix`, not to a stronger model); list each one in the report.

### Task 5: Proof on the old code

**Files:**
- Modify: `rat/turn_flow.py`, `rat/prompting.py` (`add_test_prompt() -> str`)
- Test: `tests/test_turn_flow.py`

**Interfaces:**
- Consumes: `prove_change(workdir, start_tree, cmd, timeout, cancel_event=..., name=...)` from `rat/proof.py`; `is_bug` from `rat/flow.py`.
- Produces: `PROVE_MAX_CHECK_SECONDS = 30.0` in `rat/turn_flow.py`.

- [ ] **Step 1: Write the failing tests** (a real git repo with a small Python file, a real check command, a fake agent that edits files):

```python
def test_a_fix_with_its_test_is_proven_in_one_call()
def test_a_bug_fix_without_a_test_gets_one_call_to_add_it()          # then proven; 2 calls
def test_a_feature_without_a_test_ends_passed_no_test_covers_it()    # 1 call
def test_add_test_that_still_proves_nothing_is_not_repeated()        # 2 calls, passed
def test_add_test_that_breaks_the_check_goes_to_fix()
def test_docs_only_changes_are_not_proven()                          # .md, .txt, .rst; reason "only docs changed", prove_change not called
def test_a_check_over_30_seconds_is_not_proven()                     # reason names the time
def test_cancel_during_the_proof_ends_cancelled()
def test_a_worktree_turn_is_not_proven()
def test_no_worktrees_are_left_behind()                              # git worktree list has one line
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Map `proven` → `old_fails`; `not_proven` → `old_passes_bug` or `old_passes`; `tests_only`, `no_change`, `unknown` → `unknown`, with that word as the reason. `add_test` keeps the lane and the thread, role `check_fix`, lean, prompt: `The change passes the project check, but the same check also passes on the old code. Add one test that fails without your change. Change only test files.`
- [ ] **Step 4: Run the file, then the shards.** Expected: PASS.

### Task 6: The path line, the dock, the flow log and `/graph`

**Files:**
- Modify: `rat/ui/blocks.py`, `rat/ui/dock.py` (`_run_meter`), `rat/runtime.py` (`_ActiveRun.node`, `ActiveRunSnapshot.node: str = ""`), `rat/application.py` (event `node`; `end`, `end_reason` and `path` in `serialize_outcome`), `rat/store.py`, `rat/turn_flow.py`, `rat/commands/cmd_changes.py`, `rat/commands/table.py`
- Test: `tests/test_flow_view.py`, `tests/test_turn_card.py`

**Interfaces:**
- Produces: `WorkspaceStore.append_flow(project_dir: Path, chat_id: str, flow: FlowResult, *, tokens: int, check_seconds: float | None) -> None` and `WorkspaceStore.last_flow(project_dir: Path, chat_id: str) -> dict | None`. One JSON line per turn in `flows.jsonl` in the project's session folder, with `at`, `chat`, `end`, `reason`, `changed`, `tokens`, `check_seconds` and `path` (`node`, `fact`, `ok`, `note`).
- Produces: `/graph` (last turn: one row per step with its reason) and `/graph map` (`draw_map()`).

- [ ] **Step 1: Write the failing tests:** `test_the_card_shows_path_and_ending_on_one_row` (width 100), `test_a_narrow_terminal_puts_the_ending_on_its_own_row` (width 60, no row over 60), `test_an_answer_shows_no_path`, `test_the_card_has_one_line_about_the_check` (no separate `✓ check` row or summary row beside the path), `test_a_failed_check_keeps_its_output_line`, `test_the_meter_names_the_node_after_do` (`check · 3m 10s`; nothing for `do`), `test_flow_round_trip_and_a_broken_line_is_skipped`, `test_last_flow_is_per_chat`, `test_graph_without_a_flow_says_so`, `test_graph_map_has_every_node`, `test_a_flow_that_cannot_be_written_does_not_fail_the_turn`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Colours: `proven` ok, `passed` text, `not checked` warn, `failed` danger. The offer of a found check from Task 2 moves onto the ending.
- [ ] **Step 4: Run both files, and** `tests/test_command_registry.py tests/test_default_commands.py tests/test_tui_features.py`. Expected: PASS.

### Task 7: Rules, and the `rules` node

**Files:**
- Create: `rat/rules.py`
- Modify: `rat/turn_verify.py`, `rat/outcomes.py` (`rule_hits: tuple[str, ...] = ()`, `rules_error: str = ""`), `rat/turn_flow.py`, `rat/prompting.py` (`rule_fix_prompt(hits: Sequence[str]) -> str`)
- Test: `tests/test_rules.py`, `tests/test_turn_flow.py`

**Interfaces:**
- Produces:

```python
@dataclass(frozen=True)
class Rule:
    kind: Literal["pattern", "import"]; files: str; match: str; message: str   # files: a glob on the path inside the project

class RulesError(Exception): ...
def load_rules(workdir: Path) -> list[Rule]              # .rat/rules.json; missing → []; unreadable or a bad rule → RulesError
def save_rules(workdir: Path, rules: Sequence[Rule]) -> None
def rule_errors(rule: Rule) -> list[str]                 # bad regex, empty message, unknown kind, matches the empty string
def hits_in_diff(rules: Sequence[Rule], diff: str) -> list[str]         # added lines only: "path:line: message"
def hits_in_project(rule: Rule, workdir: Path) -> list[str]
```

- [ ] **Step 1: Write the failing tests:** `test_only_added_lines_count`, `test_line_numbers_are_of_the_new_file`, `test_the_file_glob_limits_the_rule` (`src/**/*.py`), `test_an_import_rule_reads_python_and_js` (`import a.b`, `from a.b import c`, `from "a/b"`, `require("a/b")`; `a.bc` does not match `a.b`), `test_a_missing_file_is_no_rules`, `test_an_unreadable_file_is_an_error`, `test_a_regex_that_matches_everything_is_refused`, `test_rules_work_in_a_subfolder_project`, `test_a_very_long_line_is_skipped` (over 2,000 characters, so a slow regex cannot hang the turn).
  In `test_turn_flow.py`: `test_a_broken_rule_goes_to_fix_before_the_check_runs`, `test_a_violation_left_by_an_earlier_attempt_still_counts` (judged on the diff from `turn_start`), `test_an_unreadable_rules_file_ends_failed_without_a_call`, `test_rules_run_in_the_turns_worktree`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** In `verify_outcome`, rules run before the check on the turn's whole diff; a hit skips the check, rejects the verdict and fills `rule_hits`. `rules_error` gives the fact `unreadable`.
- [ ] **Step 4: Run both files, then the shards.** Expected: PASS.

### Task 8: `/correct`

**Files:**
- Create: `rat/commands/cmd_correct.py` (registered as the other command modules are)
- Modify: `rat/commands/table.py`
- Test: `tests/test_correct_command.py`

**Interfaces:**
- Consumes: Task 7 functions; `engine.execute_once(lane, prompt, workdir, use_worktree=False, mode="plan", model=...)`.
- Produces: `propose_rule(engine, workdir: Path, diff: str, correction: str) -> tuple[Rule | None, str]` (the rule, or why there is none).

- [ ] **Step 1: Write the failing tests** (fake `execute_once`): `test_a_proposed_rule_that_hits_the_diff_is_shown_and_saved_on_yes` (screen shows kind, files, match, message, hits in the diff, hits in the project), `test_no_keeps_nothing`, `test_a_rule_that_misses_the_diff_is_refused`, `test_a_correction_no_rule_can_express_is_refused_with_its_reason`, `test_a_reply_that_is_not_json_is_refused`, `test_without_a_turn_that_changed_files_no_call_is_made`, `test_list_and_rm`, `test_correct_without_text_shows_usage`, `test_one_call_only`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** The diff is the last turn in this chat that changed files (first 6,000 characters). The prompt asks for one JSON object: `{"kind", "files", "match", "message"}` or `{"cannot": "<reason>"}`. Lane and model: `claude` with the full Haiku name when it is installed, else the lane `choose_agent` picks. Confirm with `input("  Keep this rule? [y/N] ")`, as `/undo` does.
- [ ] **Step 4: Run the file, and** `tests/test_command_registry.py`. Expected: PASS.

### Task 9: Measure, document, try it for real

**Files:**
- Create: `tools/flow_report.py`
- Modify: `ARCHITECTURE.md` (a section "The turn graph", and the known limits), `docs/EXPERIMENTS.md`, `docs/CONFIG.md` (generated: `uv run python tools/gen_config_doc.py`)
- Test: `tests/test_flow_report.py`

- [ ] **Step 1: Write the failing test** `test_report_counts_from_flow_lines`: from six written lines the report gives the share of changed turns with a check, how many `fix` visits led to a green check, the endings, and the tokens per ending.
- [ ] **Step 2: Implement** the report. It reads every `flows.jsonl` and prints a table; no network.
- [ ] **Step 3: Write the docs.** Only what the code does.
- [ ] **Step 4: Run the shards, lint and** `uv run python tools/gen_config_doc.py --check`. Expected: `exit 0`, no findings.
- [ ] **Step 5: One real turn on Haiku** in a scratch repo with a failing case and a check: ask for the bug fix. Expected: the path ends `proven`. Record time and cost in `docs/EXPERIMENTS.md`.
