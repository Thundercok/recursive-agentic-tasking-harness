# Calm turns: design

Date: 2026-12-24. Status: approved in chat ("Run with it").

## Why

The control-room work (2026-12-23) fixed finding and switching chats. What each chat prints is still noisy. The user
called recent sessions "messy asf" (2026-12-22). That this is about reading busy chats is our reading, not their words.

Seen with `tools/screencap/cap.py` at 80 columns:

- Entering a command while the `/` menu is open leaves about 8 empty rows above its output (`hug_input` in
  `rat/ui/prompter.py` keeps the menu's height in the last draw). `/ps ` with the menu closed leaves none.
- The prompt label takes 38 of 80 columns.
- Two lines of shortcut-change notes print at start; the second is cut.
- The model is named before the reply and again in the footer; the footer adds a row per file, check and warning.

## Goals

1. **Ending:** at most two lines (verdict; files), plus one line only when something failed, was blocked or needs the
   user. Several such things share that line, most urgent first.
2. **Details:** tokens, cache and routing reason leave the footer and are shown by `/why`.
3. **Prompt:** chat title only (plus mode and effort under today's rule). The project is first on the dock line.
4. **Start:** header, then prompt. Shortcut notes live in `/help`.
5. **Command output:** no blank hole; `/help`, `/quota`, `/ps` and `/settings` share one layout.

```
━━ ▸ fix the login test
The test used an expired token. I refresh it in setup now.

✓ claude · sonnet · 42s · check passed
✎ 1 auth.py +12 -3 · 2 test_auth.py +8 · /diff /undo

login fix ❯ _
 tool-lm │ 62k of 180k │ claude 7d 65% 5h 100%
```

## Non-goals

The web desk, colours, `^O`, `/tree`'s live view, routing and verification logic, command names.

## Anti-goals

Full-screen views; status text that wraps at 80 columns; new commands or settings; losing a fact: whatever leaves the
footer must be readable in `/why` or `/diff`.

## Constraints

macOS Terminal.app, inline prompt_toolkit, scrollback kept, no new dependency. Tests are updated only where they assert
the old look, never weakened. No commit unless asked.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **1 (picked)** | Reshape the existing drawing functions in place | Small and testable; the code stays spread over `rat/ui` |
| 2 | A new rendering layer for all output | Cleaner, but rewrites working code for the same screen |
| 3 | A full-screen app | Total control; already built and removed once, and it hides scrollback |

The user approved the design as a whole; approach 1 is our call.

## Our calls

- `/open N` keeps working: numbers on the files line match. Files that do not fit become `+N more`.
- A failed check always shows its command and exit code on the third line.
- A changed lane or model (`⇄ was …`) stays on the verdict line: it affects what the user does next.
- An unapplied worktree is named on the files line with `/apply`, since those changes are not in the user's tree yet.

## Left to the builder

Helper names, exact clipping order, and the shared layout's spacing.
