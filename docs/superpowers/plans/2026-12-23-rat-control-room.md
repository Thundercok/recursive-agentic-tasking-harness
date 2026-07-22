# RAT control room Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make RAT's inline shell work as a control room for many chats: always show where you are, show and answer what needs you from `^O`, show the whole reply on return, keep turns alive across `/reload`, and measure switching.

**Architecture:** Phases 1 to 4 change the shell's drawing and commands (`rat/ui/*`, `rat/commands/*`, `rat/picker.py`). Phase 5 moves each turn into a detached host process, as `rat/jobs.py` already does for long commands; the shell tails an event file per turn into the existing `ExecutionManager.event_queue`.

**Tech Stack:** Python 3.12, prompt_toolkit 3.0.53 (inline only), pytest.

**Spec:** `docs/superpowers/specs/2026-12-23-rat-control-room-design.md`

## Global Constraints

- macOS Terminal.app, 80 columns; Option is not Meta; no iTerm/tmux-only features.
- Inline prompt_toolkit only: never `full_screen=True`, never the alternate screen, never `\033[3J`.
- Every status line is one line at 80 columns.
- No new UI framework, no new dependency, no new `RAT_*` variable unless a task below names it. No renames.
- One phase at a time. At each phase gate: stop, paste raw command output and 80-column captures, wait for the user's go-ahead.
- One small commit per task, with the repo's git identity and no AI co-author trailer.
- Never weaken, skip or delete a test to make it pass; if a test is outdated, say why, then update it.
- When a new path replaces an old one, delete the old one in the same task.
- Numbers only with the command and rows they came from; "not run" when not run. No paid run without the user's yes.
- Test command: `.venv/bin/python -m pytest -q -p no:cacheprovider`; full suite before each commit.

## Review Focus

1. **A chat title with wide (CJK/Vietnamese) or very long text in the prompt.** Expect: clipped by columns, never wraps at 80. Test in Task 1.1.
2. **`^O` with 0 other chats, or a chat whose last reply is empty or only an ask block.** Expect: the row shows the question, or `(no reply yet)`. Test in Task 2.1.
3. **Tab-reply to a chat that is working.** Expect: queued, the row shows `1 queued`, the current chat is unchanged. Test in Task 2.2.
4. **`/reload` while a turn host is mid-write of its event file.** Expect: the new shell skips the partial last line and reads it once complete; nothing is shown twice. Test in Task 5.2.
5. **A turn host killed with SIGKILL.** Expect: at the next poll the chat shows `✕ failed: turn process ended without a result` once, and the chat is usable. Test in Task 5.4.

---

## Phase 0: measure first (no product change)

### Task 0.1: Capture tool in the repo

**Files:**
- Create: `tools/screencap/vt.py`, `tools/screencap/cap.py` (moved from this session's scratchpad: a small VT100 screen and a pty driver that runs `.venv/bin/python -m rat` with a temp `RAT_STATE_DIR` and prints the screen in a box)
- Test: `tests/test_screencap.py`

- [ ] **Step 1:** Write `test_vt_keeps_escape_split_across_reads`: feed `"\x1b[3"` then `"1mX"`; assert cell (0,0) is `X`. (The scratch version printed `79C` when a sequence was split across reads.)
- [ ] **Step 2:** Run it; expect FAIL on the scratch copy.
- [ ] **Step 3:** In `Screen.feed(data: str) -> None`, keep an unfinished escape in `self._pending` and prepend it to the next call.
- [ ] **Step 4:** Run; expect PASS. Run `/usr/bin/python3 tools/screencap/cap.py 80 24 idle`; expect a boxed 80x24 screen.
- [ ] **Step 5:** Commit `tools: screen capture for gate screenshots (pty + small VT100)`.

### Task 0.2: Usage report

**Files:**
- Create: `tools/ui_usage.py`
- Test: `tests/test_ui_usage.py`

**Interfaces:**
- Produces: `summarize(history: Path, runlog: Path, since: str) -> dict` with keys `per_day` (`{"/log": float, "/agent": float, "/reload force": float}`), `before_log` (Counter of the input typed just before each `/log`), `reload_cancelled` (count of runlog rows with verdict `cancelled` within 5 s after a `/reload`).

- [ ] **Step 1:** Write `test_counts_from_a_tiny_history`: a history file with two days, `/log` three times and `/agent` once; assert `per_day["/log"] == 1.5`, `per_day["/agent"] == 0.5`, `before_log["/c"] == 1`.
- [ ] **Step 2:** Run; FAIL (no module).
- [ ] **Step 3:** Implement. History entries start with `# <timestamp>`, lines with `+`.
- [ ] **Step 4:** Run; PASS. Run `.venv/bin/python tools/ui_usage.py --since 2026-12-03`; expect `/log` 7.5 a day (150 in 20 days), matching the spec.
- [ ] **Step 5:** Commit `tools: ui_usage report for the control-room success measures`.

### Task 0.3: Switching budgets as tests

**Files:**
- Create: `tests/test_switch_budget.py`

**Interfaces:**
- Produces: fixture `big_store(tmp_path) -> CommandContext` with 60 chats in 16 projects, each with 3 turns.

- [ ] **Step 1:** Write `test_chat_list_is_ready_fast`: `SessionManager.list_all_sessions` (the data `^O` lists) 20 times; assert p95 under 0.150 s. Phase 0 changes no product code, so `chat_items` is factored out in Task 2.1, which then times it here.
- [ ] **Step 2:** Write `test_switch_redraw_is_fast`: `ctx.view.enter_session(...)` into a non-current chat with output to a `StringIO`, 20 times; assert p95 under 0.100 s.
- [ ] **Step 3:** Run both and record the p95 values. If one fails, mark it `xfail(strict=True, reason="budget not met yet; Phase 2 fixes")` and say so in the gate. This is the baseline, not a weakened test.
- [ ] **Step 4:** Commit `test: switching budgets from the control-room design (60 chats, 16 projects)`.

### Task 0.4: Check each complaint against today's build

No code unless a check finds a live problem. For each line, write the result in the gate report:

- [ ] "trail of text" on switch: capture `^O` → other chat → back with `tools/screencap/cap.py 80 24 trail <keys>`.
- [ ] "/why barely works": run `/why` after a `low`, a `rejected` (check failed) and a `verified` turn in a fixture chat; paste output.
- [ ] "7 proc but cant trace": run `/ps` with one running job; paste output (today it already lists pid · age · chat · command).
- [ ] "manually approve every model change": `grep -rn "input(\|confirm" rat/ | grep -i "model\|lane\|agent\|ladder"`; read each hit. `rat/model_ladder.py` says nothing asks any more; confirm or list what still waits.
- [ ] What `/log` is used for: `tools/ui_usage.py` `before_log`; plus `grep -c "⋮ .* earlier line" ~/.local/state/rat/rat.log` if the cut is logged.

### Gate 0

Paste: `tools/ui_usage.py` output, both budget timings, the four checks, and a list of which goals are already met. Stop for the user's go-ahead. Goals already met drop out of later phases.

---

## Phase 1: where am I, and the whole reply on return

### Task 1.1: The prompt names the chat

**Files:**
- Modify: `rat/ui/prompter.py` (`prompt_label`, `_prompt_ansi`), `rat/ui/dock.py` (title strings near `set_terminal_title`)
- Test: `tests/test_shell_screen.py`

**Interfaces:**
- Produces: `prompt_label(project: str, title: str, mode: str, effort: str | None, *, key: str) -> str` — `key` is the session key, used for the colour.
- Produces: `chat_colour(key: str) -> str` in `rat/ui/theme.py`: one of `C_ACCENT, C_OK, C_WARN, C_ARCH, C_ASK` chosen by `zlib.crc32(key) % 5`.

- [ ] **Step 1:** Tests:
  - `prompt_label("tool-lm", "login fix", "auto", "medium", key="k")` plain text is `"tool-lm · login fix ❯ "`.
  - With mode `plan`: `"plan · tool-lm · login fix ❯ "`.
  - Defaults are mode `auto`/`build` and effort `medium`/empty: neither is shown.
  - Project + title clipped together to 28 columns by display width; with a Vietnamese title of 60 characters, `_vis_len(plain) <= 32`.
  - `chat_colour("k") == chat_colour("k")`.
- [ ] **Step 2:** Run; FAIL.
- [ ] **Step 3:** Implement; clip with `_fit_plain` from `rat/ui/blocks.py`. The terminal title becomes `"<chat title> · <project> · RAT"` with the existing working/unread suffixes after it.
- [ ] **Step 4:** Update `test_prompt_is_mode_and_effort_only` (outdated: the prompt now names the chat, per the spec's goal 1). Run the full suite; PASS.
- [ ] **Step 5:** Commit `shell: the prompt names the chat (project · title ❯), coloured per chat; the tab title starts with the chat`.

### Task 1.2: Return shows the whole last reply

**Files:**
- Modify: `rat/ui/events.py` (`_tail_for_screen`, `enter_session`)
- Test: `tests/test_switch_shows_reply.py`

- [ ] **Step 1:** Test `test_return_prints_whole_reply`: a chat whose last reply has 120 lines; switch away and back with output to `StringIO`; assert all 120 lines are present and `"/log for the whole reply"` is absent.
- [ ] **Step 2:** Test `test_return_cuts_only_past_400_lines`: 500 lines → the first printed line is `⋮ 100 earlier line(s) · /log`.
- [ ] **Step 3:** Run; FAIL.
- [ ] **Step 4:** Implement `_tail_for_screen(rendered: str, max_lines: int = 400) -> str` (no longer by screen rows).
- [ ] **Step 5:** Run the full suite; PASS. Commit `shell: coming back to a chat shows its whole last reply (cut only past 400 lines)`.

### Task 1.3: The start line fits one line

Gate 0 found `  ↳ last (claude_code): … (/log history)` wrapping at 80 columns.

**Files:**
- Modify: the function that prints the `↳ last` line at launch (`grep -rn "↳ last" rat/`)
- Test: `tests/test_shell_screen.py`

- [ ] **Step 1:** Test `test_start_line_is_one_line_at_80`: a chat whose last reply's first line is 200 characters; the printed `↳ last` line's plain width is at most 79 and it ends with the `/log` hint.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Clip the reply text, not the hint, with `_fit_plain`. **Step 4:** Full suite; PASS. Commit `shell: the start line's last-reply preview fits one line`.

### Gate 1

Captures at 80x24: idle, after `^O` to another chat, back again. The suite result. Stop.

---

## Phase 2: `^O` is the control room

### Task 2.0: Old huge diffs leave the chat files

Gate 0: before the 2 MB diff cap (`MAX_DIFF_BYTES` in `rat/worktree.py`, since 2026-12-21) a turn could store its whole diff:
`beauty-ai-consultant/default.jsonl` is 157 MB for 4 turns, `structured-multi-step-reasoning/c-f77fd1.jsonl` 102 MB. Reading
them made a switch take up to 997 ms and `^O` up to 723 ms.

**Files:**
- Modify: `rat/store.py` (`append_turn` and a new `slim_chat_file`), `rat/__main__.py` (`python -m rat slim-chats`)
- Test: `tests/test_slim_chats.py`

**Interfaces:**
- Produces: `WorkspaceStore.slim_chat_file(path: Path, max_diff: int = MAX_DIFF_BYTES) -> int` — moves each turn's `diff` over `max_diff` bytes to `raw/diff-<chat>-<n>.patch`, keeps the first `max_diff` bytes in the turn with a last line `[diff cut: whole diff in <path>]`, rewrites the file atomically under the chat's lock, returns the bytes saved.
- `append_turn` applies the same cut, so no path writes a bigger diff.

- [ ] **Step 1:** Tests:
  - A chat file with a 5 MB diff turn and two small turns: after `slim_chat_file`, the file is under 2.1 MB, the three turns load with the same prompts and responses, the `.patch` file holds the whole diff byte for byte.
  - Running it twice saves 0 bytes the second time.
  - `append_turn` with a 5 MB diff stores the cut form.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement. **Step 4:** Full suite; PASS.
- [ ] **Step 5:** Run `python -m rat slim-chats --dry-run` on the real state and paste the list; run it for real only after the user's yes (it rewrites their chat files; a backup copy goes to `backups/` first).
- [ ] **Step 6:** Commit `store: diffs over 2 MB live in raw/ patches, not in the chat file; slim-chats moves the old ones`.

### Task 2.1: Native list, sorted, with last lines

**Files:**
- Modify: `rat/commands/pickers.py` (`pick_and_switch_session`, `chat_items`), `rat/session.py` (`SessionSummary`)
- Test: `tests/test_control_room.py`

**Interfaces:**
- Produces: `SessionSummary.last_line: str` (first non-empty plain line of the last reply, or the pending ask's question) and `status` gains `"asks"`.
- Produces: `chat_items(ctx) -> list[tuple[str, str]]` in `rat/commands/pickers.py` (factored out of `pick_and_switch_session`; `tests/test_switch_budget.py` switches to timing it), sorted asks, error, unread, working, ready; ties most recent first.

- [ ] **Step 1:** Tests:
  - Order for five chats, one per status: `["asks", "error", "unread", "working", "ready"]`.
  - Each row's plain text is at most 79 columns and matches `"<word> · <project> / <title> · <last line>"`.
  - An empty reply shows `(no reply yet)`.
  - An ask-only reply shows the question.
- [ ] **Step 2:** Run; FAIL.
- [ ] **Step 3:** Implement. `pick_and_switch_session` calls `inline_select_async`. The `^O` caller of `_fzf_pick` goes away; `_fzf_pick` stays only if other pickers still use it.
- [ ] **Step 4:** Run the full suite and `tests/test_switch_budget.py`; PASS. Remove the Task 0.3 `xfail` if the budget now passes.
- [ ] **Step 5:** Commit `^O: RAT's own inline list, needs-you first, with each chat's last line; no fzf process`.

### Task 2.2: Tab replies without switching

**Files:**
- Modify: `rat/commands/pickers.py`
- Test: `tests/test_control_room.py`

- [ ] **Step 1:** Tests:
  - Tab on an idle chat B, type `continue`, Enter: `runtime.submit(B_dir, B_id, "continue")` was called, `ctx.chat_id` is unchanged.
  - Tab on a working chat: submit returns `"queued"` and the row shows `1 queued`.
- [ ] **Step 2:** Run; FAIL.
- [ ] **Step 3:** Implement: pass `expect_keys=("ctrl-x", "tab")` to `inline_select_async`; on `"tab"` the list closes, a one-line inline `PromptSession` asks `reply to <title> ❯ `, `ctx.runtime.submit(...)` sends it, and `^O` reopens with the same row highlighted. An empty line cancels.
- [ ] **Step 4:** Run the full suite; PASS. Commit `^O: Tab sends a short reply to the highlighted chat without switching`.

### Gate 2

Captures at 80x24: `^O` with 6 chats in 3 states, and the Tab box. Budget timings before and after. Stop.

---

## Phase 3: `/why` and `/ps` answer in one screen

### Task 3.1: `/why` for every verdict

**Files:**
- Modify: `rat/commands/cmd_changes.py` (`_cmd_why`)
- Test: `tests/test_why.py`

**Interfaces:**
- Consumes: the turn record's `verdict`, `unsupported_claims`, `check_passed` and `raw_path`; the runlog row whose `raw_log_paths` holds that `raw_path` (`reject_reason`, `seconds`, `budget`).
- Gate 0: 333 of 369 rejected turns have no claim and `check_passed` unset, so the reason is only in the runlog's `reject_reason` (185 × `agent was killed (SIGKILL)`, 3 × `agent exited with code 1`).

- [ ] **Step 1:** Tests, one per case:
  - `rejected` with `reject_reason` "agent was killed (SIGKILL)" and `seconds` ≥ `budget.max_seconds`: shows `stopped at the time cap (300 s)`, `→ /retry`; below the cap: `killed (SIGKILL) after N s`.
  - `rejected` with "agent exited with code 1": shows `exit code 1` and the raw log's last 8 lines, `→ /replay`.
  - `rejected` with `check_passed=False`: shows `check failed`, `→ /check last`.
  - No runlog row found: says so in one line, `→ /replay`.
  - `low` with claims: as today.
  - `verified`: `verified: <evidence line>`.
  - Every output is at most 24 lines at 80 columns.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement. **Step 4:** Full suite; PASS. Commit `/why: says why for every verdict, with the evidence and one fix, in one screen`.

### Task 3.2: `/ps stop <pid>`

**Files:**
- Modify: `rat/commands/cmd_settings.py` (`_cmd_ps`)
- Test: `tests/test_ps.py`

Gate 0: the idle dock's `1 proc` was RAT's own quota probe (`claude -p ok`, `rat/agy_usage.py`) and the MCP servers it starts; `/ps` showed them as chat `-` and each row wrapped.

- [ ] **Step 1:** Tests:
  - The quota probe's process tree is listed as `quota probe` (not `-`), and the dock's proc count leaves it out.
  - Every `/ps` row is one line at 80 columns (the command is clipped).
  - `/ps stop <pid>` of a RAT-owned child process (a `sleep 30` started through `lifeline`) ends it and prints `stopped <pid> (<chat>)`.
  - A pid RAT does not own is refused with `not a RAT process`.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement with `os.killpg` on the owned process group, as `jobs.cancel` does. **Step 4:** Full suite; PASS. Commit `/ps: names RAT's own quota probe, keeps rows to one line, and stop <pid> ends a process RAT started`.

### Gate 3

`/why` output for the four verdict kinds and `/ps` with a stop. Stop.

---

## Phase 4: no model babysitting — closed at Gate 0

Nothing to build. The asking ladder is gone: the last runlog row with route reason `approved for this turn` is 2026-12-22 09:53 UTC
(253 such rows on 2026-12-21 and 22), and the only `[y/N]` prompts left are commit, revert, apply, allow and retry.
The two-week check still counts `/agent`.

---

## Phase 5: turns survive `/reload` and crashes

Gate 0: 0 of 185 killed runs fell within 30 s after a `/reload` (today `/reload` refuses while turns run). This phase is for reloading at
any time without fear and surviving a crash, not for a measured loss. It stays last; at Gate 4's place the user decides whether to start it.

### Task 5.1: Event file format

**Files:**
- Create: `rat/turn_events.py`
- Test: `tests/test_turn_events.py`

**Interfaces:**
- Produces: `EventWriter(path: Path)` with `.emit(ev: RuntimeEvent) -> None`; it appends one JSON line and flushes.
- Produces: `EventReader(path: Path)` with `.read_new() -> list[RuntimeEvent]`; it keeps its byte offset and returns only whole lines.
- Produces: `to_json(ev) -> dict` and `from_json(d) -> RuntimeEvent` for every dataclass in `rat/runtime.py`'s `RuntimeEvent` union, including `TurnFinishedEvent` with its `TurnOutcome`.

- [ ] **Step 1:** Tests:
  - Each event type round-trips.
  - A partial last line is not returned until it is complete (Review Focus 4).
  - A second reader from offset 0 gets everything once.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement. **Step 4:** PASS. Commit `turn events: one JSON line per runtime event, read incrementally`.

### Task 5.2: Turn host process

**Files:**
- Create: `rat/turn_host.py`
- Modify: `rat/runtime.py` (move the body of `submit`'s `_worker` into `run_turn(spec: TurnSpec, emit: Callable[[RuntimeEvent], None], cancel: threading.Event, steer: queue.Queue[str] | None) -> None`, used by both the thread path and the host)
- Modify: `rat/__main__.py` (`python -m rat turn-host <spec.json>`)
- Test: `tests/test_turn_host.py`

**Interfaces:**
- Produces: `TurnSpec` (dataclass, JSON-serialisable): `project_dir, chat_id, prompt, config, use_worktree, split, bypass_diet, bypass_budget, events_path, steer_path, pid_path`.
- Produces: `start_host(spec: TurnSpec) -> int` (pid). It starts detached, in its own process group, as `jobs.start` does.

- [ ] **Step 1:** Test with the fake `claude` script that `tests/test_claude_unsaved_session.py::_exe` writes (move `_exe` to `tests/conftest.py` as fixture `fake_claude`): `start_host(spec)` writes `TurnStarted…TurnFinished` to `events_path`; the store has the turn appended once.
- [ ] **Step 2:** Test steering: a line appended to `steer_path` reaches the agent's steer queue.
- [ ] **Step 3:** Run; FAIL. **Step 4:** Implement. **Step 5:** Full suite (the in-thread path still in use); PASS. Commit `turn host: run_turn shared by the thread path and a detached host process`.

### Task 5.3: The shell runs turns in hosts and tails them

**Files:**
- Modify: `rat/runtime.py` (`submit` starts a host; a poller thread feeds `EventReader.read_new()` into `event_queue`; `cancel` uses `os.killpg`; `is_running` reads the pid file)
- Test: `tests/test_runtime_host.py`

- [ ] **Step 1:** Tests:
  - A submitted turn's events reach `event_queue` in order.
  - `^C`/cancel ends the host's group within 2 s.
  - Two chats run at once.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement and delete the thread path from `submit` (replaced). **Step 4:** Full suite; PASS. Commit `runtime: every turn runs in a detached host; the shell tails its events`.

### Task 5.4: Reload and crash keep turns

**Files:**
- Modify: `rat/runtime.py` (at start, adopt hosts whose pid files are alive; deliver finished event files once, by renaming them as `jobs.claim_finished` does), `rat/commands/cmd_session.py` (`_cmd_reload`)
- Test: `tests/test_reload_keeps_turns.py`

- [ ] **Step 1:** Tests:
  - Start a turn, drop the `ExecutionManager`, build a new one: it reports the chat working and then delivers the result once.
  - SIGKILL the host: the next poll shows `✕ failed: turn process ended without a result` once (Review Focus 5).
  - `/reload` with turns running restarts without cancelling them.
  - `/reload force` is gone and prints the usual unknown-argument help.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement; delete the refusal and the `force` branch. **Step 4:** Full suite; PASS. Commit `reload: restarts at any time; running turns carry on and report back to their chat`.

### Gate 5

A capture of `/reload` during a running turn, before and after, at 80x24. The test output. `tools/ui_usage.py` gives the baseline for the two-week check. Stop.

---

## After the last gate

Two weeks later, run `.venv/bin/python tools/ui_usage.py --since <last gate date>` and compare with the spec's targets:

- `/log` at most 3.57 a day (half of 7.14, measured at Gate 0 over 21 days).
- `/agent` at most 1.05 a day (half of 2.1).
- `/reload force` 0.
- `runs killed … within 30s after a /reload` stays 0.
