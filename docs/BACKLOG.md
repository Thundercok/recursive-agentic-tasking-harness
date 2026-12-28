# Backlog

## Settings screen (in progress — read-only `/settings` exists)
One interactive screen for what is now spread over `/model`, `/agent`, `/effort`, mode and env switches.
- Edit in place with arrow keys; no commands to remember.
- Plain words, no prompt-engineering terms.
- Entry: `/settings` and a key from the chat picker.

## Web search for the local lane (parked 2026-12-25)
The local model answers questions that need current facts from Google's AI answer plus sources, and "expand 2" reads one source.
- Parked because it saves little: 37 of 3,264 runs (Dec 3-24) used the web, 1.06% of all tokens.
- Route if picked up: Gemini API with Google Search grounding. Not scraping: Google's terms and robots.txt rule it out.
- Free tier on 2026-12-25: 500 searches a day on Gemini 2.5 Flash-Lite, only for accounts that used Gemini 2.5 before.

## Work in seasons with a night shift (parked 2026-12-25)
Three-week seasons with one main project; up to 3 orders in the evening, agents work overnight without pushing, one review in the morning.
- Parked because the token risk is too high.
- Pick up when the weekly quota regularly has some left before its reset.

## Enter does the next thing (built 2026-12-29)
On an empty prompt the grey line shows the one next thing and Enter does it. Typing replaces it. The rules are in `rat/next_action.py`.
- Most urgent first: fix a red check, commit this chat's files when the check is green, push a branch that is only ahead, go to a chat that needs you. Otherwise the normal line, and Enter does nothing.
- It reads state (check result, git, unread chats), never the agent's text. The parked version guessed from that text: a small word model on 2,687 past replies was right 55% of the time in its surest 5% (22% by chance).
- Only the fix costs tokens. A push takes two Enters: the first writes `!git push`.
- It offers no commit when the check did not run on exactly these files, or when a file also holds a hand edit or another chat's work.
- It offers no push when the upstream has another name than the branch (`huy/x` on `origin/main`): a plain `git push` refuses that.
- The web app's Run button shows the same thing when its box is empty (`rat/desk_next.py`, `/api/rat/next`). It looks through every repo, the open one first, and skips a branch whose last commit is over a day old.
- Not done: "yes, push" typed as words is still a turn unless `rat/claude_log.py` has learned it.
