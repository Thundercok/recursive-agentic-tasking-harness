# RAT Overhaul v2: Automatic Token Diet & Inverse Trust Pyramid

Date: 2026-12-26. Status: **approved for phased execution.** Plan: [2026-12-26-overhaul-v2.md](../plans/2026-12-26-overhaul-v2.md). Supersedes [2026-12-24-overhaul-design.md](2026-12-24-overhaul-design.md).

## In one line

Cut silent prompt/cache-write leaks and make verification, context-bomb protection, rule crystallization, and go-on orders fire **automatically during normal chatting**—with zero new commands or habits to remember—then finish the Dec 24 structural cuts.

## Why v2 (Forensic Audit, 2026-12-26)

Measured on `~/.local/state/rat` (`3,264` runs, `4.04 GB` raw logs), `~/.claude/projects` (`209` non-Desktop CLI/RAT Claude sessions), `~/.claude/CLAUDE.md`, and `tools/scoreboard.py`:

| # | Measured Finding | Number | Root Cause |
|---|---|---|---|
| 1 | Resumed-turn context & radar deduplication across turns | **0% hit rate** since `4caf175a` | `_RESUMED_CONTEXT_HASHES` and `_RESUMED_RADAR_TARGETS` in `rat/prompt_cache.py` live in process RAM, while `rat/turn_host.py` spawns a **new OS process** per turn. Unchanged instructions, ledger, and radar slices are re-written at **40× cache-write cost** every turn. |
| 2 | Share of prompt characters that are RAT wrapper blocks (`3,264` raw runs) | **52.6%** (`6.40M` / `12.16M` chars) | `REPLY STYLE` (1,505×), `REPO RADAR` (680×), `Conversation context` (590×), `GLOBAL INSTRUCTIONS` (487×), `PROJECT INSTRUCTIONS` (127×). Reply/attribution rules are triple-duplicated across `~/.claude/CLAUDE.md`, `~/.rat/instructions.md`, and `DEFAULT_REPLY_STYLE`. |
| 3 | Global `~/.claude/CLAUDE.md` appended on every Claude turn | **8,119 chars (~2.2k tok)** | ~5,400 chars is a 24-row directory table (15 archived repos) injected even when Claude starts inside a specific repo's `workdir`. |
| 4 | `HELPER_AGENTS` (`scout`, `runner`) invocations vs raw tool dumps (`209` sessions) | **0 subagent calls**; **475** tool outputs > 10 KB (max **603 KB**) | `--agents` in `claude_code.py` pays ~280 system tokens/session and is never called; meanwhile `Bash` (`2,309` calls) and unwindowed `Read` dump giant files straight into main cache-write context. |
| 5 | Real projects running `/check` or `.rat/rules.json` | **1 of 20** real projects checked (`0.0%` of 427 code turns); **0** `rules.json` | `blocks.py` prints `/check yes` and waits for a command; `/correct` waits for a command. In `3,239` logged inputs, 54 of 90 commands were never typed once, while offered `1`/`2` options were picked **851 times**. |
| 6 | Unfinished Dec 24 overhaul targets (`scoreboard.py`) | `92` listed cmds, `24`-module cycle, `70` silent excepts, `4.04 GB` raw logs | Phases 0–1 partially landed (`da26091b`); Phases 2–5 still open. |

## Core Design Rule: Zero-Habit Automation

**If a feature requires remembering a slash command, adoption will be 0%.**
Following Lauren Tan's (`@poteto`) *Inverse Trust Pyramid* (`pstack` / *All Code Is Slop*) adapted to RAT's actual usage logs:
- **No new slash commands** (listed commands drop from `92 → 42`).
- **Prose is last resort (`/no-prose`)**: cut global prompt debt and stop re-injecting static/speculative blocks into warm threads.
- **Deterministic guards act first and report in one line**: checks, context-bomb blocks, and correction-to-rule proposals trigger from ordinary chat turns.

## The Four Automatic Mechanisms

### 1. Persistent Resume Dedup & `/no-prose` (Phase 1)
- **Disk-backed per-conversation dedup**: `rat/prompt_cache.py` persists `state` + `instructions` hashes and `seen_radar_targets` per `conv_key` under `<state_dir>/cache_dedup/<sha16>.json` (atomic write, cleaned by `rat clean`). `turn_host` loads and updates it so Turn 2+ never re-sends unchanged instructions, ledger state, or previously sent radar symbols.
- **Quiet radar on warm resumed threads**: Once a stateful thread (`resumed_thread == True`) is established in a repo, skip speculative `build_repo_radar` unless `assess_topic_shift` is `True` (explicit `@file` attachments still work as always).
- **Single-source reply/attribution rules & scoped project catalog**: Move the 24-row project catalog from `~/.claude/CLAUDE.md` to `~/Documents/Github/CLAUDE.md` (with backup + user approval at Gate 1), trimming global `~/.claude/CLAUDE.md` from `8.1 KB` to `< 1.5 KB`. When running on the `claude` lane with `~/.claude/CLAUDE.md` loaded, omit duplicate `DEFAULT_REPLY_STYLE` framing.

### 2. Deterministic Context-Bomb Shield (`rat/context_guard.py`) (Phase 1)
- Flip `HELPER_AGENTS` (`RAT_CLAUDE_HELPERS`) to **off by default** (`RAT_CLAUDE_HELPERS=1` opts back in), saving ~280 system tokens per non-Haiku Claude session.
- Attach a zero-dependency `PreToolUse` command hook (`python -m rat.context_guard`) via `--settings <state_dir>/claude_guard.json` on `ClaudeCodeAdapter` (`lean_mode=True`):
  - **`Read`**: blocks unwindowed (`offset` and `limit` both unset) reads of files `> 64 KB` (or `> 32 KB` for `.jsonl` and lockfiles `uv.lock`, `bun.lock`, `package-lock.json`, `Cargo.lock`, `pnpm-lock.yaml`, `yarn.lock`) with exit code `2` and a 1-line stderr message telling the model to pass `offset`/`limit` or `Grep` first.
  - **`Bash`**: blocks direct unpiped whole-file dumps (`cat <file>`) of existing files `> 64 KB` with exit code `2`. Never blocks test runners, git, python, compilers, `rg`/`grep`, or piped commands (`0%` false-positive target on normal workflows).

### 3. Auto-Check & Ambient Correction → `1`-Key Rule Crystallizer (Phase 2)
- **Auto-Check (opt-out, not opt-in)**: In `rat/turn_verify.py::_project_check`, when a `build` turn changes files in a repo with no saved `check.txt` and not `check_is_off(workdir)`, call `runnable_check(workdir)` (`find_check` filtered by executable presence on `PATH`/disk). When found, save it (`set_check_cmd`) and run it immediately. Pre-existing red tests are already handled by `_old_failure` (`0` wasted fix tokens); checks consistently `> 120 s` auto-skip; `/check off` disables per project.
- **Ambient Correction → Rule Proposal**:
  - Pure detector `is_correction_prompt(prompt: str) -> bool` in `rat/rules.py` (`0` tokens, `< 240` chars, matches clear negative/correction cues in English or Vietnamese such as `"don't "`, `"do not "`, `"never "`, `"stop "`, `"must not "`, `"avoid "`, `"no more "`, `"đừng "`, `"không được "`, `"cấm "`).
  - When a chat has a previous turn with a non-empty code diff (`bad_diff`), the user's new prompt satisfies `is_correction_prompt(prompt)`, and the new turn finishes cleanly (`exit_code == 0`), `run_turn` calls `propose_rule(engine, workdir, bad_diff, prompt)` **only if** `hits_in_project(rule, workdir) == []` (zero hits remaining in the fixed working tree = zero false positives).
  - If a valid zero-false-positive `Rule` is returned, `TurnFinishedEvent` carries `proposed_rule: Rule | None = None`. Before the next prompt in that session (same pattern as `pending_allow` in `rat/shell.py`), `inline_select_async` offers a 1-key local choice (`Keep rule in .rat/rules.json` vs `Just this once`) costing **0** extra agent tokens.

### 4. Go-On Orders (`0` Key) (Phase 3)
- Integrate the already-approved [2026-12-25-go-on-orders-design.md](2026-12-25-go-on-orders-design.md) (`rat/order.py` + `ask`/`go_on` nodes in `rat/flow.py` and `rat/turn_flow.py`, max 3 go-ons, 300k token cap, never speaks in the user's name) as Phase 3 of this single unified plan.

### 5. Finish Dec 24 Cuts, Disk Speedups & Structural Guards (Phases 4 & 5)
- **Phase 4 (Cut & Lighter)**: Listed commands `92 → ≤ 42` (10 unused commands removed with helpful 0-token hints), persistent disk radar index (`<state_dir>/radar/`, turn-start overhead p90 `< 300 ms`), deduplicated `> 256 KB` diffs (`raw/diff-<sha12>.patch`), and `rat clean [--days 14] [--yes]` bringing `4.04 GB` raw logs under `1 GB`.
- **Phase 5 (Structure & Data Gate)**: Import cycles `24 → 0`, silent broad `except`s `70 → 0`, long functions `≤ 9` (pinned by `tests/test_structure.py`), router check-outcome labels (`routing_log.py`), and keep/delete decisions from measured numbers.

## Scoreboard Targets

| Metric (`tools/scoreboard.py`) | 2026-12-26 Baseline | Target | Phase |
|---|---:|---:|---|
| Resumed-turn prompt dedup across `turn_host` | 0% | 100% | 1 |
| Global `~/.claude/CLAUDE.md` size | 8,119 chars | < 1,500 chars | 1 |
| Code-changing turns that ran a check (`checked_pct`) | 0.0% | ≥ 80% | 2 |
| Active repos with `.rat/rules.json` | 0 | grows organically via 1-key confirm | 2 |
| Commands listed | 92 | ≤ 42 | 4 |
| Raw logs on disk | 4.042 GB | < 1.0 GB | 4 |
| RAT pre-agent overhead, p90 | not logged | < 300 ms | 4 |
| Largest import cycle, modules | 24 | 0 | 5 |
| Silent broad `except` blocks | 70 | 0 | 5 |
| Functions over 150 lines | 12 | ≤ 9 | 5 |

## Non-goals & Anti-goals

- **No second open track**: work happens one phase at a time on a dedicated branch (`overhaul-v2`), gated by raw test + `scoreboard.py` output and human/reviewer sign-off before merging to `main`.
- **No new runtime dependencies**, **no new slash commands**, **no new `RAT_*` environment variables** (reuse existing switches).
- **Never weaken an existing test** to make a task pass.
