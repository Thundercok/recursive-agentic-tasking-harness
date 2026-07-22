# Backlog

## Settings screen (not started)
One screen for what is now spread over `/model`, `/agent`, `/effort`, mode and env switches.
- Show per chat: pinned lane, model, effort, mode, ladder, auto-continue (`RAT_AUTO_CONTINUE`).
- Edit in place with arrow keys; no commands to remember.
- Plain words, no prompt-engineering terms.
- Entry: `/settings` and a key from the chat picker.

## Chat switching
- Chat picker (^O) shows each chat's last lane and model.
- Ask before sending when the pinned lane differs from the lane the chat last ran on.

## Reply labels
- Put "answered by <lane · model>" above streamed replies too (needs the lane before the first token).

## Other ideas
- Show a line when a turn auto-continued after a cap.
- Test for `_auto_continue` (cap, cancel, stall).
