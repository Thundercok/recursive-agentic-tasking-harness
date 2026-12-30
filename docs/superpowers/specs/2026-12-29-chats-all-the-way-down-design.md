# Everything is a chat, and chats go down

Date: 2026-12-29. The user's concept; they chose that RAT itself opens the smaller chats, inside a shared cap.

**Why:** months of work without one giant chat. A child starts with its job and the project's notes, so every chat stays small.

## What happens

1. The agent sees that a job has parts. It runs `python -m rat.children open -- '<job>' '<job>'` and ends its turn. RAT tells it how in the
   prompt, the way it does for `rat job`.
2. Each job is a real chat under this one. It is in `^O`, indented, and can be opened, read and answered.
3. The children of a project run one at a time in the project's own folder. Two at once would need worktrees and a merge.
4. A child may open its own children. The chat the user types in is level 1; level 3 is the last.
5. A child that asks the user something waits for the answer. The parent keeps waiting too.
6. When all children of a chat have ended, that chat gets one message with their results and goes on by itself.

## Limits

- 6 children per chat, 12 per request, and one token cap for all of them together (`RAT_LOOP_TOKEN_BUDGET`, 400,000).
- At the cap, children that have not started are skipped, and the parent is told so.
- A new message from the user starts a new request with a fresh cap. RAT's own wake-up message does not.
- `^C` on a parent drops its children that have not started.
- Children left waiting for over an hour after RAT was closed are dropped, not started by surprise.

## Approaches

- **Grow the subchats (chosen).** They are chats already: a store, a place in `^O`, a parent link. They lack depth, a way for the agent to
  open one, and the wake-up, which `rat job` has.
- **Turn `/tree` steps into chats.** A step is a goal in a saved plan, two levels deep, with its own runner. Most of it would be rewritten.
- **Let the agent use its own subagents.** No work for RAT, but they are not chats: nothing to open, read or answer, and only Claude has them.

## Not in this version

- `/tree` still has its own steps. Moving it onto these chats is the next step.
- Children do not run at the same time.
- ~~Chats started from the web desk do not open children.~~ Since 2026-12-30 they do: `rat/desk_children.py` runs them.
