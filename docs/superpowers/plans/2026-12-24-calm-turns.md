# Calm turns Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every turn ends in at most three lines, the prompt is short, the start screen is quiet, and command output shares one layout.

**Architecture:** Reshape the drawing functions already in `rat/ui` and `rat/commands`. One new small module, `rat/ui/layout.py`, holds the shared command layout. Facts that leave the footer are read back by `/why` from the turn record and the run log.

**Tech Stack:** Python 3.12, prompt_toolkit, pytest.

**Spec:** `docs/superpowers/specs/2026-12-24-calm-turns-design.md`

## Global Constraints

- macOS Terminal.app, inline, scrollback kept, no new dependency, command or setting.
- Every status line fits in `cols - 1` at 80 columns.
- Tests change only where they assert the old look.
- No commit unless the user asks (their rule, so the tasks have no commit step).

## Review Focus

- A long or CJK file name: the files line is clipped, `/diff` and `/undo` still show. (Task 3)
- Failed check, blocked tool and unverified claims together: one line, failed check first, the rest counted. (Task 3)
- An alert on the dock at 80 columns: still one line with alert and quota. (Task 2)
- A turn saved before the run log had routing fields: `/why` leaves the row out, never crashes. (Task 4)
- The model changes mid-turn: the second answer still says who wrote it. (Task 3)

---

### Task 1: No blank hole, quiet start

**Files:** Modify `rat/ui/prompter.py`, `rat/shell.py`, `rat/commands/table.py`, `rat/commands/cmd_settings.py`. Test `tests/test_calm_turns.py`.

- [ ] Test: with a completion open, `hug_input`'s window height minimum is the menu height; once `session.app.is_done` it is 0.
- [ ] Test: `/help` output contains `edit as in your shell` and `^T`; `rat.shell` has no `_notice_once`.
- [ ] Run, see both fail; implement (the height lambda also checks `session.app.is_done`; notices and `_notice_once` deleted); run, pass.

### Task 2: Short prompt, project on the dock

**Files:** Modify `rat/ui/prompter.py`, `rat/ui/dock.py`. Test `tests/test_shell_screen.py`.

**Interfaces:** `prompt_label(title: str, mode: str, effort: str | None, *, key: str) -> str`; `dock_line` accepts kind `"project"`; drop order `route, ctx, project, chats`.

- [ ] Test: `prompt_label("login fix", "auto", "medium", key="k")` is `login fix ❯ `; a long title stays within 32 columns.
- [ ] Test: `dock_line` with project, alert, chats, ctx and quota at 80 columns is one line that keeps the alert and the quota.
- [ ] Test: the compact context text is `62k of 180k`, without the cache figure.
- [ ] Run, fail; implement; run, pass.

### Task 3: Turn endings

**Files:** Modify `rat/ui/blocks.py`, `rat/ui/events.py`. Test `tests/test_turn_card.py`, `tests/test_turn_footer_route.py`, `tests/test_backlog_ux.py`.

**Interfaces:** `format_turn_footer(out, width=None, prev=None) -> str` keeps its signature. Line 1 verdict, line 2 files, line 3 notice.

- [ ] Test: verified turn with a passed check and two files is exactly `✓ claude · sonnet · 42s · check passed` and `✎ 1 auth.py +12 -3 · 2 test_auth.py +8 · /diff /undo`.
- [ ] Test: tokens, cache and route reason are absent; effort shows only when not `medium`.
- [ ] Test: failed check + blocked + claims gives three lines, each at most 79 columns at width 80, the notice starting with the check.
- [ ] Test: nine files give `+N more`; a 200-column CJK name still leaves `/diff /undo`.
- [ ] Test: no `answered by` for one model; shown once when the model changes mid-turn.
- [ ] Run, fail; implement; run, pass.

Notice order: check failed, stopped by rat, paused at cap, blocked, unverified, low summary, reply asks, escalation note, fresh agent chat, subchat.

### Task 4: `/why` holds the details

**Files:** Modify `rat/commands/cmd_changes.py`. Test `tests/test_calm_turns.py`.

- [ ] Test: a turn with 18,000 tokens, 9,000 cached and a run log row with a route reason prints `18k`, `50% cached` and the reason, both with and without claims.
- [ ] Test: blocked actions are listed; a turn with no run log row prints no `routed` row and does not raise.
- [ ] Run, fail; implement; run, pass.

### Task 5: One command layout

**Files:** Create `rat/ui/layout.py`. Modify `rat/commands/cmd_settings.py`, `rat/quota_screen.py`. Test `tests/test_calm_turns.py`.

**Interfaces:** `screen(title: str, rows: list[tuple[str, str]], *, note: str = "", hint: str = "", cols: int | None = None) -> str`: a bold title with a muted note, rows as an aligned accent name and a value, a muted hint; two-space indent, every line fitted to `cols - 1`.

- [ ] Test: names align, nothing passes `cols - 1`, the hint is last.
- [ ] Test: `/help`, `/settings`, `/ps` and `/quota` each start with their indented title and have no rule lines.
- [ ] Run, fail; implement; run, pass.

### Task 6: Check it all

- [ ] Full suite in parallel parts, ruff, and the import-cycle count against the baseline.
- [ ] `tools/screencap/cap.py` at 80 columns for start, `/help`, `/quota`, `/settings`, `/ps`; compare with the captures taken before.
