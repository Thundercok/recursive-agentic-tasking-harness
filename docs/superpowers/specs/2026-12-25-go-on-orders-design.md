# RAT go-on orders: design

Date: 2026-12-25. Status: approved. Three details changed while planning: the quota floor, turns in
their own copy, and merges without a commit.

## In one line

Press `0` instead of `1`: RAT keeps going on the same request until it is done, inside limits you see first, and comes
back with one result.

## What we know

From 2,232 typed turns in RAT's chat logs (18 days in December 2026, without the 21st and 22nd).

| Your message was | Messages | Tokens | Can an order take it over? |
|---|---|---|---|
| A new request, a correction, anything typed | 55.0% | 58.1% | no |
| A pick that needs your yes (push, commit, merge, delete, install) | 14.7% | 13.0% | no |
| RAT's own pick, a safe step of the same request | 11.1% | 10.3% | **yes** |
| A bare "ok" or "go", no options offered | 5.5% | 6.1% | **mostly** |
| RAT's own pick after "what next?" | 5.0% | 5.0% | no, that is new work |
| Another option than RAT's | 3.9% | 2.5% | no |
| Only "commit" or "push" | 2.0% | 1.8% | no |
| An answer only you have ("I rebooted it") | 1.8% | 2.4% | no |
| A pick to stop | 1.1% | 0.9% | no |

- **The most this can save is about 1 message in 6** (370 of 2,232). The rows are sorted by word lists, so they are
  close, not exact.
- The gain is in the long requests. 73 code requests took 4 or more messages; together they hold 442 messages.
- When RAT marked a safe pick, you took it 57% of the time. Taking it always would be wrong 4 times in 10.
- You type few commands: `/run`, `/build` and `/tree` once in 3,239 inputs, all three together. You answered with an offered option 851
  times. So an order has to start from the question box, not from a command.
- `/turbo` already takes the marked pick. You used it once, for 4 minutes on 9 December. In that time it told an agent
  "Yes, I did it and it still fails" in your name, about something you had not done.

## Goals

1. A long request needs fewer messages from you, for no more tokens.
2. RAT never says something in your name.
3. Nothing is pushed, merged, deleted, installed, sent or paid for without your yes.
4. A turn without an order works exactly as it does today.

## Non-goals

Starting orders by itself; packing several requests into one order (measured: only 61 of 258 could have been written in
advance); overnight runs; a new command; commits and pushes run by RAT; changes to `/tree`, `/split` or `/bg`.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **1 (recommended)** | One more node in the turn graph. RAT repeats your order; the agent, which understands its own question, goes on or asks again | Costs one wasted call when the agent does have to ask again |
| 2 | Repair `/turbo`: keep taking the marked pick, add word lists and limits | Less code, but it still answers in your name, and word lists miss cases like "I rebooted it, so read the board ID". It also runs only in the chat on screen |
| 3 | Only tell agents to ask less, in the text sent with every prompt | Almost no code, but it changes every turn, with no limit and no way to see it working |

## Design

### Starting one

When a reply ends with a question whose marked pick is a safe step, the hint gets one more key:

```
┃ ▶ YOU DECIDE
┃ Build it as planned?
┃ 1 Yes, build it  ← recommended
┃ 2 Change the plan first
┃ press 1–2 to answer · 0 goes on by itself · or type a reply
```

`0` sends nothing yet. It writes the order into the prompt, where you can change it; Enter sends it:

```
go on until done, max 300k
```

- "done" can be any finish line: `go on until /quota shows the reset time, max 200k`.
- Typed by hand it works too, in any chat. Without `max`, the limit is 300k tokens.
- 300k, because 75% of code requests used 262k or less and 90% used 432k or less.
- `0` is free: options use 1 to 9, and no saved message starts as a lone 0.
- `0` is not offered when the pick needs your yes, only you can answer it, it means "stop", or none is marked.

**The goal** is your last typed request, found by walking back over picks and go-aheads. After "what next?" the goal is
the marked pick itself.

### What the agent is told, once

> You have an order. Goal: {goal}. It is finished when: {finish}.
> Take the next steps yourself, without asking, as long as they serve this goal and only read, edit or test files of
> this project. Ask only when a step needs the user's yes (push, commit, merge, delete, install, restart, send, spend),
> when only the user can know or do it, or when the choice changes what the user will see.
> Put new ideas in one line after the result and do not start them. When nothing is left, give the result and ask
> nothing.

### The graph

In an order, the endings `answered`, `passed`, `proven` and `not checked` lead to a new node, `ask`. It is code and
costs nothing. The first row that applies wins.

| `ask` finds | Next |
|---|---|
| no question | end: `done` |
| "what next?" | end: `done`, and the question is shown as today |
| no marked pick, or one that needs your yes, that only you can answer, or that means "stop" | end: `needs you` |
| the last go-on changed no file, and it asks again | end: `needs you` |
| the order's tokens are spent, or the agent's quota is under RAT's floor (`quota_floor_pct`, 15% unless changed) | end: `stopped` |
| go-ons left (3 per order) | `go_on` |
| none left | end: `needs you` |

`go_on` is a model call with the same rows as `do`. Its prompt never answers the question:

> The order already covers safe steps. If your own pick only reads, edits or tests this project and serves the goal, do
> it now. If it needs the user's yes, or only the user can know it, ask again and do nothing else.

- `failed`, `stopped` and `cancelled` end the order as they end a turn today.
- Rules, check and proof judge the whole change since the order began, not only the last step.
- Each go-on gets fresh limits for `fix`, `continue`, `stronger` and `add_test`. The order's token limit is over all of
  them and replaces the 400k loop limit.
- The limit is read between calls, so the last call can go past it.
- A turn that runs in its own copy of the project, or in a read-only mode, never goes on by itself: a go-on would lose
  the edits, or could not make any. It ends as `needs you` and says why.

### What stops a push

The text above is a request. These are enforced:

1. **Push is blocked** in the processes of an order's agent, through git settings in their environment
   (`pushInsteadOf` for `https://`, `ssh://` and `git@`). Tried on 25 December: the push fails, a fetch still works,
   nothing in the repo changes. Folder remotes stay open, because tests push to temporary ones.
2. **After every step RAT looks at git.** A new merge commit, or a branch or tag that is gone, ends the order as
   `stopped` and names it.

Not covered: a merge that only moves the branch forward and makes no commit; a repo with its own push address (`pushurl`; none of your projects has one), `gh` calls that merge or
delete on GitHub, and deleting files git ignores, which `/undo` cannot bring back. A normal turn has the same gaps.

### While it runs, and the end

- The running line shows `order 1/3 · 84k of 300k`. `^C` stops the whole order. Closing RAT does not.
- The end is one card, with the path as today: `do ✓ → check ✓ → go_on ✓ → check ✓ → prove ✓  done: proven`.
- `done` is the agent's word, so what RAT proved always stands next to it: `proven`, `check passed`, `not checked` or
  `no file changed`.
- `/undo` reverts everything the order changed. `/graph` shows every step.

### `/turbo` goes

The order replaces it, and it is the one part of RAT that answers in your name. Blocked tools are asked about with
`/allow`, as now. That is one command fewer.

## Order of work

1. First Task 5 of the [overhaul plan](../plans/2026-12-24-overhaul.md): every active project has a check. Without
   it most orders would end `not checked`.
2. The order: message, agent text, `ask` and `go_on`, limits, push block, git look.
3. The `0` key, the running line, the end card. `/turbo` goes.
4. `tools/flow_report.py` shows orders apart: messages, tokens, how they ended.

## Testing

- The path test of `rat/flow.py` walks every path with an order and shows that no path passes 3 go-ons.
- Without an order, every existing path gives the same ending as before.
- A stand-in agent that claims nothing, one that asks to push, one that asks twice, one that runs past the limit.
- A real `git push` to a web address from an agent process fails; one to a temporary folder works.
- The `/turbo` case above: the question "Did you enable Full Disk Access?" ends as `needs you`.
- No text RAT sends in an order starts with "Yes" or says "I".

## Keep it or delete it

Judged on the first 10 real orders, after the weekly quota resets on Monday 28 December. No paid test runs.

| | Code requests with 3 or more messages, today | Keep if the 10 orders show |
|---|---|---|
| Messages per request, median | 4 | 3 or fewer |
| Tokens per request, median | 233k | no more |
| Orders you undid or corrected | not measured | 2 or fewer |

If any row fails, or there are not 10 orders within 14 days, delete it. Ten is few: they can show a large effect, not a
small one.

## Risks

- **Unwanted work.** You often want something other than RAT's pick. That is why it starts only with your key, stays
  inside one goal, and `/undo` takes it all back.
- **An agent that stops asking when it should.** It would guess instead. The third row of the test is there to catch it.
- **Token use.** An order skips some re-reading of the chat, but the work costs the same. No saving is promised.

## Left to the builder

- Choose model and tier for a go-on from the goal, not from RAT's own text, or the ladder takes it for a light task.
- A chat budget (`/budget`) that runs out during an order ends it as `stopped`, not as an error.
- An order's agent never gets a process started earlier (the warm `agy` pool): it would miss the push block.
- The word lists cover English and Vietnamese and live in one place, next to `rat/ask.py`.
- Agent texts of an order must not count as corrections or as new topics.

## Changed since the chat

- It starts with a key in the question box, not with a written order, because you never type such commands.
- RAT repeats the order instead of taking the pick for you, because of what `/turbo` did.
- The aim was "half as many messages". The logs allow about 1 in 6 overall, so the test is now 4 messages down to 3.
