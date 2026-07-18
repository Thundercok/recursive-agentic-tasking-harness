# RAT resource policy

Scope: `rat`. Routing, quota, and run-log code only. No dashboard changes.

## Chat turn path (before this change)

1. `WakeupEngine.choose_agent` (engine.py; the routing itself now lives in `routing.py`)
   - Pinned lane: used as given.
   - Short general question: local model (ollama), no quota.
   - Otherwise: first healthy lane in `default_order` (agy-claude, agy-gemini, agy-orch, claude, ollama).
2. `_execute_chat_turn` builds the prompt:
   - Stateful lane with a live conversation id: only the missed turns.
   - Otherwise: recent turns (capped by `history_chars`), rolling summary, session state, repo radar.
3. `execute_once` → `_execute_once`: adapter run, verification, run-log row, agy quota spend.
4. Escalation: a low-confidence local answer goes to one cloud lane.
5. Project check: if it fails, one `check_fix` retry that resends the output and diff.
6. Turn saved; rolling summary folded in the background.

## Where tokens go

- Non-resumed lanes resend recent history every turn.
- Check-fix retry resends check output and diff.
- Escalation rebuilds the full prompt for the cloud lane.
- `/split` always makes two calls, one premium planning call and one edit call.
- Stale quota readings were trusted as current, so routine work could still land on a lane whose limit had reset.
- Each routing decision rescanned every Antigravity transcript (about 137 ms per scan, several scans per decision).
- Fallback rolling summary dropped the oldest lines first, so early decisions could be lost.

## What changed

| Item | Change | File |
|---|---|---|
| Task tier | `light` / `routine` / `complex`, from the intent classifier plus complexity cues | `resource_policy.py` |
| Quota trust | `fresh` / `estimated` / `stale` / `unknown` / `unlimited`; claude snapshot stale after 12h, agy after 7d | `resource_policy.py`, `probe.py` |
| Routing | Stale readings are passed over on light and routine tasks; they remain a fallback. Complex tasks are unchanged. Pinned lanes are unchanged. | `routing.py` |
| Run log | Per-call rows: turn id, role, route reason, tier, quota trust, actual vs estimated tokens, completion. Old rows still load. | `runlog.py`, `engine.py` |
| Report | `rat efficiency` (or `python -m rat efficiency`): calls, turns, escalations, retries, actual vs estimated tokens, completion, recent route reasons | `efficiency.py`, `cli.py` |
| Compaction | Decision and constraint lines are pinned in their own budget in the fallback summary | `rolling_summary.py` |
| Quota scan | Transcript scan memoized for 30s; calibration always uses a fresh scan | `quota_store.py` |

Turn off the stale-quota skip with `RAT_RESOURCE_POLICY=0`.

## Measured

- Routing benchmark (7 representative prompts, stale Claude snapshot, calls stubbed): premium routes 5 → 2 with the policy on. Complex tasks still go to Claude.
- Quota scan: 5 calls 722 ms → 144 ms with the memo.
- Test suite: 1970 pass. Failing: `test_ui_translucent_toolbar…`, `test_context_and_missed_turns_prompts` (a reply-style prefix leaks into the prompt), and `test_reranker_real_db_latency` (depends on the local document index).

## Not measured

- Provider token counts, cost, and latency before and after. These need live runs, which were not done.
- Answer quality on routine tasks sent to local models. The policy does not check this.

## Behaviour change to check

- Claude's snapshot is written only when Claude Code reports usage. If it is older than 12h, routine tasks skip Claude for the local model until a fresh reading arrives.
- agy's figure is an estimate. It is only passed over after 7 days since calibration.

## Routing additions (2026-12-13)

| Item | Change | File |
|---|---|---|
| Sticky lane | Unpinned turns stay on the stateful lane that holds the chat's conversation while it is healthy and allowed by the policy above. Off with `RAT_STICKY_ROUTING=0`. | `routing.py` |
| Cheap light | A light question with no local model goes to `agy-cheap` when an agy lane is healthy. Off with `RAT_CHEAP_LIGHT=0`. | `routing.py` |
| Learned router | Bandit over the lanes the policy allows, per tier. `shadow` by default (logs only); `learned` routes. See `learned_router.py` docstring. | `learned_router.py`, `routing.py` |
| Routing log | `notes` column: lanes passed over and the learned router's pick. | `routing_log.py` |

Not measured: tokens saved by any of these on real turns.

