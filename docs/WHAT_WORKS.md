# What works and what doesn't (v1 → v40)

A taxonomy of every intervention tried on the E4B agent, graded by how strong the evidence is.
Raw numbers are in [`EXPERIMENT_LOG.md`](EXPERIMENT_LOG.md) (v16 on) and the README (v1–v15).

## Evidence levels

| Level | Meaning | How much to trust it |
|---|---|---|
| **LB** | Public Kaggle score (~58 tasks, 1 task ≈ 0.017) | Highest, but identical bytes move 1–2 tasks |
| **Paired** | Same VM, same wave, against a control arm | Good if the gap is ≥ 5/40 or repeats across waves |
| **Single** | One run, no same-VM control | Weak: the same v14 code scored 7/40 and 13/40 |
| **Mechanism** | The targeted failure count moved (empty, TO, wrong file…) | Real, but says nothing about passes |
| **External** | Public notebooks or other teams | Useful as a prior, not as proof for this setup |

## The one pattern that explains most results

Failures form a funnel, and the stages are ordered:

```
empty patch / timeout  →  wrong file  →  breaks import  →  runtime exception  →  wrong logic  →  PASS
```

Most interventions fix one stage and push the task into the next one, so the pass count stays the same.
The final stage, wrong logic, is the largest bucket at 12–19 tasks of 40. No pre-submit check can catch it, because
these patches fail only the **new hidden tests**, never the existing ones.
Two further ceilings sit on top of the funnel:

- **17/40 issues are only a PR title** (under 400 characters, no code, and a link the offline sandbox cannot open). Every arm solves 0–1 of them.
- **Only the 4–5 import-breaking failures per arm** fail tests that already exist, so pre-submit testing can catch at most those.

## 1. Works

| Intervention | Evidence | Result |
|---|---|---|
| **v14 Budget-Fit core**: 0 skills, 28 calls / 5 min, `think=1024`, `include_thoughts=false`, `max_out=2560` | **LB** | 0.06, our best. Every variant built on it has scored lower on LB (3 of 3) |
| **Bounded thinking at 1024** vs 0 / 512 / 2048 / 4096 | Single (16 tasks) | 1024 > 0 > 512; 4096 causes runaway loops. Contested by the v30 114-task screen (think 0: 16 vs think 4096: 10, no 1024 arm) |
| **Output cap `max_out=2560`** | Mechanism | Removes the 8,192-token runaway loops. Raising it to 4096 (v18a) gained nothing |
| **Worst-case budget ≤ 12h** (28c/5m → 10.25h) | Rule | 60 calls / 8 min variants (v9a/b) risk running past the limit. One public 31B bundle got no score for this reason |
| **Exact, spelled-out commands in prompts** | Mechanism | E4B runs the commands a prompt literally gives, and skips vague asks like "write a repro" or "check git diff" |
| **Switching to 31B** | Single + External | 20–23/40 locally vs 7–14 for E4B; public 0.18. The biggest lever by far, but it **does not count for the small-model prize** |

## 2. Fixes its target failure, but adds no passes

These are real mechanism-level wins. Keep them in mind as building blocks, but none of them earned a LB slot alone.

| Intervention | Variant | What moved | Why passes didn't follow |
|---|---|---|---|
| 8-minute time cap | v22, v36 (LB 0.03) | Timeouts 16 → 6 (Colab); 2–4/24 on Kaggle L4x4 | **LB 0.03**: Kaggle L4x4 is fast (med ~3 min), so time cap was not the bottleneck |
| 40 tool calls | v38 (W12 on Kaggle L4x4) | Empty 6 → 1 | Extra patches became `import_broken` (5 → 7) and `wrong_file` (6 → 9); stayed at 2/24 strict HO |
| Zero thinking (`think=0`, 40 calls) | v39 (W12 on Kaggle L4x4) | 2.3× faster (med 86s), TO 4 → 1, `import_broken` 7 → 4 | Localization worsened (`wrong_file` 12 vs 6); tied at 2/24 strict HO |
| 2-stage agent (edit → live repro + submit) | v25 | Empty 4 → 1, TO 13 → 8, +2 paired | **LB 0.03 twice**: the local win did not transfer. Pooled over W9+W10 it ties v27 (18 vs 17/80) |
| SUBMIT GATE prompt paragraph | v18d | Fewest empty in W2 | LB 0.03 |
| Diff guard on the final submitter | v26b | Fixed the blind empty-submit bug (empty 8 → 4) | Only ties the 2-stage parent |
| `locate-code` skill | v28 | Wrong file 13 → 8 | Right file, still wrong logic: +1 pass |
| `edit_file` recovery rule | v29 | Edit loops 12 → 6, stage-1 edit failure rate 48% → 29% | −1 vs v25. The gain came from re-reading exact lines; the model ran `git diff --` once in 40 tasks |
| Import gate (real import instead of `py_compile`) | v23a | Empty 6 → 3 | Import crashes 5 → 4: barely moved |
| `verify-patch` skill | v13, v8a, v27 | v13: 10/16 vs 9/16, empty 2 → 0 | v8a LB 0.03. In v27 import crashes went **up** (3 → 6): the model kept bad patches after a soft `STATIC_OK_CHECK_TESTS` |
| `{problem_description}` pinned at the end of the system prompt | v23b, v24 | v23b +3 on v18d, fastest | On v14 (v24) it tied, with fewer held-out passes |

## 3. Noise: no measurable effect either way

| Intervention | Variant | Result |
|---|---|---|
| Code-intel tools | v18c, v19b | 11 and 13/40, tie with control |
| `max_out` 4096 | v18a | 8/40, no gain |
| Small prompt rewrites | v17a, v20a (edit by call 8) | Inside panel noise; v20a/b/c never got a full run |

## 4. Hurts

| Intervention | Variant | Result | Why |
|---|---|---|---|
| **LoRA distilled from 31B** | v16, v18b, v19a, v21a, plus ≥2 public teams | v21a: 23 timeouts, 10/40 | The adapter copies 31B's long exploration and runs out of calls or time |
| On-policy LoRA at `think=0` | v15 | 8/16 vs 9/16 | Never beat bounded thinking |
| Fresh-context critic stage | v17b | 8/40, 0 held-out, 16 TO | The critic re-explores from scratch and burns the time budget |
| Blind `think=0` third stage | v26 | Empty 5 → 8 | It submits `patch_size=0` on mid-turn handoffs |
| Uncapped thinking (4096) | v9-era | Runaway loops | Worse than `think=0` |
| Large surgical prompt rewrite | v17a | 7/40 vs 14 | Lost the exact-command structure that E4B follows |

## 5. Evaluation methods

| Works | Doesn't |
|---|---|
| Same-VM control arm in every wave | Comparing runs from different VMs |
| Pooling two waves before calling a winner (it caught v27's +3 as noise) | Trusting a single wave, even a +3 |
| Regrading every patch with gold tests (the raw harness disagreed on 9 of 40 in one 31B run) | The harness's own `resolved` count |
| Counting failure classes to see *what* moved | Pass count alone |
| Treating the LB as the only decisive eval | Treating the local panel as an LB proxy. v18d and v25 won locally and lost on LB |
| Grading whole test files, as Kaggle does (strict `grade_patch`) | The old `-k` grader, which ran only the new tests and passed 39 patches that broke other tests in the same file |
| Ranking on held-out (6–10%, on the LB scale) | Ranking on the combined 40, where dev (about 40%, near-saturated) holds about 3/4 of the passes |
| Grading the gold patch the same way, to tell a broken venv from an agent bug | Trusting the Colab harness `resolved`: 59 of its fails pass the whole file locally |

## What this implies

1. On E4B, **adding things to v14 did not pay off on LB.** Under strict scoring, every single-trajectory E4B variant (v14, v18d, v25, v36, v37, v38, v39)
   lands in the same 1–3/24 held-out band (~4–12%), and all four LB submissions (v14 = 0.06; v18d, v25, v36 = 0.03) sit within ~1 SD of that same ceiling.
2. Agent structure, skills and gates can only reach the top of the funnel. The bottom, wrong logic on underspecified issues, is a model-capability limit.
3. The one lever with a large effect is the model size, which is outside the small-model track.
