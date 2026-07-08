# Experiments and routes taken

What we tried, what failed, and why. Add a row when a route is dropped, so nobody repeats it.
Cost figures are from `~/.local/state/rat/runlog.jsonl`, Dec 8–15 2026 (765 priced Claude runs, **$131.99**).

## Failed or dropped

| Date | Route | Result | Why it failed | Now |
|:---|:---|:---|:---|:---|
| 12-15 | Backfill `cost_usd` from the result event's `total_cost_usd` | Showed **$1,218** vs a true $132 | `total_cost_usd` is cumulative for the whole process, so a persistent session counts every earlier turn again | `model_usage_since_last_result` (per run); `rat/cost_backfill.py::result_cost` |
| 12-15 | Judge cost by the runlog `tokens` field | Misleading | Mixes cache writes with output; `est_tokens` sums to 0.49M against 29M actual, so the 16k `max_tokens` budget gates nothing | Log dollars (`cost_usd`), read with `/cost` |
| 12-15 | Leave the `claude` lane with no model | 75 runs on Opus cost **$62** | RAT passed no `--model`, and `--setting-sources project,local` hides the user's own default, so the CLI fell back to Opus | Lane default is `sonnet`; Opus is opt-in (`rat/lanes.py`) |
| 12-15 | Model ladder on Hydrogen low / Carbon medium / Carbon high | Replaced | Carbon is never worth its cost; Hydrogen only wins at the cheap, low-score end | Neon low / medium / high on `agy-gemini` |
| 12-15 | Hard stop at about 30 model calls, then ask | **Not built** | See "Long turns" below: the long runs are not stuck, and an ask gets answered "go on" | Needs an automatic action, not a question |
| earlier | `/tree` real task: "Extend `common` with `http.server` JSON helpers" | Root failed | `max_replans=1` was used up by one leaf failure; the tree never went deeper than one level; the replan split 4 ways | Nested-split tests added (`tests/test_recursive.py`); the real task is **not re-run yet** |

## Long turns: what the data says

58 runs with 31 or more model calls are 8% of runs and about **half the spend** ($68.50 of $132).

- Not the prompt: median prompt is about 590 characters for the top 10% of runs and 540 for the rest.
- Not thrashing: median share of exact-repeat tool calls is 0%, and the median tool-error share is 0%.
- Real work: 25 of 58 verified with a diff, but the not-verified rate climbs from 28% (1–5 calls) to 44% (31+).
- The cost is re-reading context: about 29 calls per top run, each re-reading about 35k tokens (about 1M cache-read tokens per run).
- Bash is 80% of the tool calls, and about 43% of those are `grep`, `sed`, `cat` or `ls` used as a file explorer.
- One project, `tempotec-v1-multitool`, is $87 of the $132.
- Unpinned runs (then Opus) are 65% of the 31+ call runs.

## Routes not yet tried

- **Mask old tool output** in long runs. JetBrains Research and TUM report this roughly halves agent cost and can match LLM summarization ([paper](https://arxiv.org/abs/2508.21433)). A recent paper says masking every step breaks prefix caching, and masking in batches keeps 95–98% prefix reuse (reported in an abstract; not verified by us).
- **Steer the shell exploration:** nudge Bash `grep`/`sed`/`cat` toward the Read and Grep tools, whose output is smaller.
- **Start long tasks on a fresh context**, since cost is re-reading, not new text. Needs a check against cache-write cost: a cache write that is never read back costs more than no caching.
- **Find out why `tempotec-v1-multitool` loops so much.**
- **Subagent cost:** no source we found measures whether helpers lower or raise cache cost. Measure from the usage block.

## Design rule

If a guard asks "continue?", the answer will be "go on". A guard has to act without a question (mask, trim, switch to a cheaper model, or start fresh) and only report afterwards.
