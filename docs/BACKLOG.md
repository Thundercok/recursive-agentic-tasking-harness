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

## Enter does the next thing (parked 2026-12-25)
After a turn, RAT shows one faint line with the next step it expects ("push to main"). Enter does it, typing replaces it, and it stays empty when unsure.
- The guess comes from the user's own past messages, on this machine, for 0 tokens. Git steps run locally.
- First test: a small word model on 2,687 past replies was right 55% of the time in its surest 5% (22% by chance). It saw only the agent's text, not the check result or the diff.
- Small first step: `detect_local_action` in `rat/token_diet.py` knows `git push` but not "push" or "yes, push", which cost an agent turn.
