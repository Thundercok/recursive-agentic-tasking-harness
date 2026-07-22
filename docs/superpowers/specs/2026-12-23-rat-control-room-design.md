# RAT as a control room for many chats: design

Date: 2026-12-23. Status: approved in chat ("ok, viết plan đi"); the user has not answered what they look for in `/log`.

## Why

RAT is used as a control room for many chats running at once, across projects. The screen is built for one chat.
Colour and dock tweaks did not help ("not satisfied"). The work below targets what the user actually does and
complains about.

Evidence, 2026-12-03 to 2026-12-23 (`~/.local/state/rat/wakeup_input_history`, `runlog.jsonl`, `sessions/`):

- 3,237 inputs; 3,247 runs, 150 to 370 a day; run time median 17 s, p90 132 s.
- 62 chats active in the last 7 days, across 16 projects.
- Most inputs are short steering replies: `continue` 25, `ok` 22, `1` 29, `sure` 18, `go on` 15, `next` 12,
  `push`-like about 30. The median prompt is 41 characters.
- Most-typed commands: `/log` 150, `/archive` 79, `/reload` 74, `/agent` 44, `/quota` 41, `/allow` 31, `/why` 17.
- The user's own words: "fucckkk i lost tract of what chat i am in", "chats switching is lagging" (twice),
  "why does switching chats in rat still leaves a trail of text?", "and why as in /why, it's barely worked",
  "reloads is so destructive to the processes i am scared of using it", "it said 7 proc (/ps) but i cant trace it",
  "fuckkk i keep having to manually change models all time", "okay i am suck of havign to manually approve every
  model changes", "i switch chats rapidly, i often prompt and then switch to other chat".

What the code does today:

- Coming back to a chat clears the screen and cuts its last reply to the screen height, with
  "⋮ N earlier line(s) · /log for the whole reply" (`_tail_for_screen`, `ShellEventView.enter_session` in
  `rat/ui/events.py`). This is a likely reason for many of the 150 `/log` uses (to be checked in Phase 0).
- `^O` starts an external `fzf` process (`_fzf_pick` in `rat/commands/helpers.py`) with a list of chats from every project with a status word (working, unread, error, ready), lane,
  mode and turn count (`pick_and_switch_session` in `rat/commands/pickers.py`). It does not show what each chat
  said last or whether it asks you something, and you cannot answer from it.
- The chat name is in the header and the terminal title; both scroll or sit outside the eye line. The prompt
  shows only `mode·effort ❯` (since 5688682f).
- Turns run in threads inside the shell process (`ExecutionManager` in `rat/runtime.py`). `/reload` refuses while
  turns run, and `/reload force` cancels them (`_cmd_reload` in `rat/commands/cmd_session.py`). Long commands
  already survive a restart through the detached job supervisor in `rat/jobs.py`.
- `/why` explains only unsupported claims; for any other failed verdict it points to `/check` or `/replay`
  (`_cmd_why` in `rat/commands/cmd_changes.py`).
- `/ps` counts processes per chat (`rat/procs.py`) without saying what each one is.

## Goals

1. **Where am I.** The chat you are in is always visible next to where you type.
2. **What needs me.** One key shows every chat, across projects, that waits for you, with its last line, and you
   can answer `continue`, `ok`, `1` or a short reply without switching to it.
3. **No `/log` to read the reply you came back to.** Returning to a chat shows the whole last reply.
4. **Reload never stops work.** Restarting RAT (code change, crash, `/reload`) keeps every running turn going, and
   their results arrive in the right chat.
5. **No model babysitting.** RAT never waits for you to approve a model or lane change; it says what it chose in
   one line. `/agent` still pins.
6. **Fast switching, measured.** `^O` opens and a switch redraws within the budgets below, with 60 chats in 16
   projects.
7. **`/why` and `/ps` answer in one screen.** `/why` says why the last turn got its verdict, whatever the verdict;
   `/ps` names each process, its chat, its command and age, and can stop one.

## Non-goals

- Colours, the dock's layout, the header's look. They were changed today and are left as they are.
- The web desk.
- New routing or verification logic, beyond removing the waits in goal 5.

## Anti-goals (a failure even if it works)

- A full-screen or alternate-screen view, or anything that hides Terminal's scrollback. (A Textual TUI was removed
  in 171c7407 for this.)
- More status rows. Every status line stays one line at 80 columns.
- A new command where a key or an existing command does the job. No renames.
- Anything that only works in iTerm or tmux: the user runs only macOS Terminal.app, Option is not Meta there.

## Constraints

- Terminal.app, 80 columns, translucent black profile; inline prompt_toolkit 3.0.53; Python 3.12.
- No new UI framework, no new runtime dependency, no new `RAT_*` variable unless a phase needs one.
- The user's working rules: one phase at a time, a gate at each phase end with raw output, one small commit per step,
  no AI co-author trailer, never weaken a test, delete the old path when a new one replaces it, numbers only with
  the command and rows they came from, ask before any paid run.

## Approaches for goal 4 (the only large choice)

| | What | Trade-off |
|---|---|---|
| A | Keep turns in-process; `/reload` waits for idle or warns better | Cheap; does not fix "scared of reload" or a crash |
| **B (picked)** | Run each turn under a detached supervisor, as `rat/jobs.py` does for long commands. The turn writes its events to a file; the shell tails the files of the chats it shows and picks up finished turns after a restart | Medium-large. Reuses the job pattern. A second Terminal window can watch the same chats for free |
| C | A daemon with a socket API; the shell becomes a client | Largest; a long-running server to keep alive; more than the problem needs |

B is picked: it fixes reload and crash safety with a pattern the repo already uses and trusts.

## Approaches for goal 3

| | What | Trade-off |
|---|---|---|
| **A (picked)** | Print the whole last reply on return, up to 400 lines, then the prompt; Terminal's scrollback holds it | Simple; long replies scroll, which the user can do in Terminal |
| B | Open long replies in a pager | A second screen mode; pagers hide scrollback |

## The design, as the user meets it

**Prompt** (goal 1): `tool-lm · login fix ❯ ` — project and chat title, clipped to 28 columns together, in a colour
fixed per chat. Mode and effort show only when not the defaults (`plan · tool-lm · login fix ❯`). The terminal
title starts with the chat title, so Terminal's tab shows it first.

**^O** (goal 2): the existing list, sorted: asks you, failed, finished unread, working, idle. Each row is one line:
`state word · project / title · last line of the reply`. Typing filters, as today. Keys: Enter opens; `^X` archives
(as today); Tab opens a one-line reply box under the list and sends what you type (`continue`, `1`, `push`…) to that
chat without leaving the current one; a working chat queues it. The list is drawn by RAT's own inline picker
(`rat/picker.py`), not by `fzf`, so the keys are ours and no process starts on `^O`; the `fzf` path for `^O` is
deleted.

**Coming back** (goal 3): screen cleared as today, then `▸ your last prompt`, the whole reply, and the one-line
footer. The "/log for the whole reply" note goes away; `/log` stays for older turns.

**Reload** (goal 4): `/reload` restarts at once, at any time. Running turns keep running; the dock still shows
`● N working`. `/reload force` goes away (nothing to force). `/sleep` (park) keeps working.

**Models** (goal 5): each place that waits for a yes on a model or lane change is listed in Phase 0, then made
automatic with a one-line note in the turn footer, e.g. `⇄ sonnet → opus: check failed twice`.

**/why** (goal 6, 7): one screen: verdict, the reason in words, the evidence (failing check's last lines, exit code
and timeout, or the unsupported claims), and the one command that would fix it. **/ps**: one line per process:
`pid · chat · command · age`, and `/ps stop <pid>`.

## Budgets for goal 6

Measured by a test with a fake store of 60 chats in 16 projects, on this Mac:

- `^O` list ready to type: p95 under 150 ms.
- Switch from Enter to the prompt being drawn: p95 under 100 ms, excluding the reply's own rendering.

## How we know it worked

Two weeks after the last phase, from the same history and runlog files:

- `/log` per day at most half of today's (150 in 20 days is 7.5 a day).
- `/agent` per day at most half of today's (44 in 20 days).
- `/reload force` never typed; no turn with verdict `cancelled` caused by a reload.
- The two budgets above pass in the test suite.

## Calls made during the builder check

- `^O` moves from `fzf` to `rat/picker.py`: `fzf` owns its keys (no room for Tab-to-reply) and starting it is a
  likely part of the switching lag. `1`-`9` in the list were dropped: they clash with typing to filter; the reply box
  takes `1`.
- Goal 4: the supervisor runs the whole turn as today's thread does, including writing the turn to the store and the
  runlog, under the store's existing file locks. The shell only shows events and delivers finished turns, as
  `ExecutionManager.deliver_finished_jobs` does for jobs. A turn that finishes while no shell runs is shown at the
  next start.
- Chains the shell drives (auto-continue, `/tree`, handoff) stay in the shell; while no shell runs they pause after
  the current turn and go on at the next start.
- `^C` on a detached turn stops its process group, as `jobs.cancel` does.
- Open, answered by measurement in Phase 0 rather than by the user: what `/log` is used for.

## Left to the builder

- Colour per chat: pick from the existing accent palette by a stable hash of the chat key.
- The event file format for goal 4: JSON lines, one per runtime event, next to the job records.
- Exact sort ties in `^O`: most recent first.
