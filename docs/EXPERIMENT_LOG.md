# Experiment log (v16 → v35)

Start here when you look back. This page records what each variant changed, how it scored and what we concluded.
The README covers v13 and v14 and the harness itself. For the short version, sorted into what works and what doesn't, see [`WHAT_WORKS.md`](WHAT_WORKS.md).

## How to read the numbers

- **40-task panel**: 16 dev tasks plus 24 held-out tasks from fastapi, requests and rich. The 31B reruns below used separate Colab A100 runs.
  Each patch is regraded locally with the gold tests by `tools/regrade_results.py`.
- **The panel is noisy.** The same v14 zip scored 7/40 on one VM and 13/40 on another.
  Treat any gap under about 5 tasks as noise. Only compare arms that ran **on the same VM in the same wave** (the "control" column).
- **The public LB** has about 58 hidden tasks, so 1 task ≈ 0.017. A LB score is roughly a quarter to a third of the local pass rate.
- **Results before 2026-12-01 were graded leniently** (only the new tests, via `-k`), which adds 1–3 passes per E4B run.
  Read **held-out** first: it sits on the LB scale, while dev runs about 40% and holds about 3/4 of all passes.
  See [Why the local panel disagrees with the LB](#why-the-local-panel-disagrees-with-the-lb-2026-12-01).
- Columns: `pass` = true passes out of 40, `HO` = held-out passes out of 24, `empty` = no patch at all,
  `TO` = hit the time cap, `med` = median agent seconds per task.

## Kaggle LB submissions

| Ref | Variant | What it is | Public LB |
|---|---|---|---|
| 58746557 | v8a | think=1024 + verify-patch skill | 0.03 |
| 58817076 | v14 | pure 0-skill Budget-Fit, 28 calls / 5 min, think=1024 | **0.06** |
| 58896800 | v18d | v14 + SUBMIT GATE prompt paragraph | 0.03 |
| 59002868 | v25 | 2-stage SequentialAgent on exact v14 (Stage 1 no submit_patch → Stage 2 shared-context live repro & submit) | 0.03 |
| 59065298 | v25 | Second v25 upload, after 59002868 had already completed at 0.03 | 0.03 |
| 59165751 | v36 | exact v14 with only `max_time_minutes` 5 → 8 (prompt still paces for 5 min) | pending (submitted 2026-11-30) |

## Current candidate

`v32_31b_selective_locate` is the current local panel leader at 23/40 (8/24 held-out; 15/16 dev), but remains a single unpaired run and did not actually invoke its locator skill. v34 scored 21/40 and did not beat v32. No new submission is recommended until a repeat or a paired follow-up confirms a gain.

`v31_31b_budget_fit_reference` reproduces the public Budget-Fit single-agent configuration whose observed public score was 0.18 (the 31B model, 28 calls, 8-minute per-task cap, and 4,096-token thinking budget). The 0.18 is an external historical result, not a score from this repo's account; identical runs varied, so it is a strong reference to evaluate rather than a guaranteed score. The four agent files were copied byte-for-byte from the cited public notebook, with an added attribution notice. Bundle: `dist/v31_31b_budget_fit_reference.zip`.

`v32_31b_selective_locate` is a single-factor follow-up to v31: it keeps the same model, sampling, tools, budget, and core prompt, and adds the v28 `locate-code` skill with a conditional invocation rule. Its first Colab A100 panel scored 23/40 on clean gold regrade (heldout 8/24; dev 15/16), versus v31's separate run at 20/40 (6/24; 14/16). This is an unpaired single-run difference; gaps under about five tasks are within this panel's observed noise. The run log shows `run_skill_script` was never called, so this run did not test the locator feature. Bundle: `dist/v32_31b_selective_locate.zip`.

`v33_31b_short_issue_locate` is v31 plus a required first-action locator call for short issues with no actionable filepath or symbol. It invoked `run_skill_script` on two short Rich issues, confirming that the stricter rule executes. Clean gold regrade was 20/40 (heldout 5/24; dev 15/16), equal to v31 and below the one v32 run. Both locator-triggered tasks failed gold regrade; `rich_3506` passed in the separate v32 run, so this is not evidence that locator hurts either. The feature was exercised, but it produced no demonstrated score gain. Bundle: `dist/v33_31b_short_issue_locate.zip`.

`v35_31b_required_locate` starts from v32 and changes only its conditional locator guidance to require one first-action locator call for short, underspecified issues. This directly tests whether enforcing the skill invocation (which happened zero times in the v32 run) improves its result. Bundle: `dist/v35_31b_required_locate.zip`.

`v30_e4b_zero_think_broad_screen` remains an E4B ablation candidate. The later 114-task screen recorded 16 resolved at zero thinking versus 10 at 4,096, but had no 1,024 arm; that result does not establish an improvement over v14. Bundle: `dist/v30_e4b_zero_think_broad_screen.zip`.

## GPU evaluation (2026-11-29)

Ran v31 on a Colab A100 40 GB against the fixed 40-task panel (24 held-out + 16 dev), using the public 31B QAT model. The raw harness recorded 13 resolved, 2 empty patches, and 5 eight-minute timeouts. After regrading every produced patch against the gold `test_patch` in clean local checkouts, v31 passed **20/40**: **6/24 held-out and 14/16 dev**. The fixed v14 reference set is 14/40 (5/24 held-out, 9/16 dev); v31 gained 8 tasks and lost 2. This is encouraging but is one seed and a local panel, not a Kaggle score; the raw harness and clean-checkout regrade disagree on 9 task outcomes (20 vs 13 passes overall). Mean agent time was 259.2s, median 242.5s, with 5 timeouts under the 8-minute cap. Results are in `results/gpu_v31/v31_gpu_40task/`.

Ran v32 on a fresh Colab A100 40 GB against the fixed 40-task panel. The raw harness recorded **15 resolved**, 3 empty patches, 0 errors, mean 260.9s, median 247.1s, and 0 eight-minute timeouts. Clean gold regrade passed **23/40**: **8/24 held-out and 15/16 dev**. Against v31's separate run, this is +3 total: v32 gained `fastapi_14361`, `fastapi_9753`, `rich_3064`, and `rich_3506`, and lost `fastapi_14605` (19 common passes). Because the locator was never invoked (`run_skill_script` count 0), this result is an unreplicated run-to-run comparison and does not validate the skill change. Results are in `results/gpu_v32/v32_gpu_40task/`.

Ran v33 on another fresh Colab A100 40 GB against the same panel. The raw harness recorded **14 resolved**, 2 empty patches, 3 errors/timeouts, mean 240.3s and median 219.9s. Clean gold regrade passed **20/40**: **5/24 held-out and 15/16 dev**. It tied v31's total, with one fewer held-out pass and one more dev pass. Against the v32 run it gained `fastapi_14485` and `requests_7427`, and lost `fastapi_12942`, `fastapi_14459`, `requests_7205`, `rich_3064`, and `rich_3506` (18 common passes). The locator ran on two short Rich issues (`rich_3506`, `rich_3935`); both failed gold regrade. These are separate A100 runs, not same-wave paired arms, so the score differences do not establish a causal effect. Kaggle submission 59065298 remained pending at the final check; v33 was not submitted. Results are in `results/gpu_v33/v33_gpu_40task/`.

Ran v34 on a fresh Colab A100 40 GB against the same panel. Raw harness: **14 resolved**, 4 empty patches, 3 errors/timeouts; mean 230.8s, median 216.8s. Clean gold regrade passed **21/40** (**6/24 held-out, 15/16 dev**). This is +1 over v31/v33 but below v32 by 2 overall and 2 held-out; unpaired run differences under five remain within observed panel noise. Against v32, v34 gained `fastapi_14485` and `fastapi_14605`, but lost `fastapi_12942`, `fastapi_14459`, `fastapi_9753`, and `rich_3064` (19 common passes). The result does not justify a submission. Kaggle submission 59065298 remained pending; v34 was not submitted. Results are in `results/gpu_v34/v34_gpu_40task/`.

The small-model LB on 2026-11-26 had 0.12 ×2, 0.10 ×34, 0.08 ×196 and 0.06 ×414.

## Variant tree

Every variant changes **one thing** relative to its parent.

```
v14 (0-skill Budget-Fit, 28c/5m, think=1024, max_out=2560)
├── v18a  max_output_tokens 4096
├── v18b  + on-policy LoRA adapter
├── v18c  + code-intel tools
├── v24   {problem_description} pinned at the end of the system prompt (no SUBMIT GATE)
├── v25   2-stage SequentialAgent on exact v14 (Stage 1 no submit_patch -> Stage 2 shared-context live repro & submit)
│   ├── v26   3-stage SequentialAgent on exact v25 (Stage 2 repro verifier without submit_patch -> Stage 3 blind think=0 submitter)
│   ├── v26b  v26 + diff-guarded Stage 3 (never calls submit_patch on empty diff) + Stage 2 heredoc fallback
│   └── v27   v25 + verify-patch v6.3 skill in Stage 2 (AST + symtable undefined-name diff + import diff + baseline-diff pytest)
│       ├── v28   v27 + locate-code skill in Stage 1 (IDF + AST span & matching test locator)
│       └── v29   v27 + edit_file failure recovery rule in both stages (git diff first, re-read exact lines, max 2 edit_file then heredoc)
└── v18d  + SUBMIT GATE paragraph            ← submitted (LB 0.03)
    ├── v19a  + on-policy LoRA adapter
    ├── v19b  + code-intel tools
    ├── v20a  EDIT EARLY (first edit by call 8)
    ├── v20b  thinking_budget 512
    ├── v20c  targeted pytest timeout 45s
    ├── v21a  + LoRA trained on the kit's native 31B trajectories (built on the VM by colab/lora_pipeline.sh)
    ├── v22   max_time_minutes 8 (was 5)
    ├── v23a  submit-gate check: real module import instead of py_compile
    └── v23b  {problem_description} pinned at the end of the system prompt
v13 (README) ── v16  + on-policy LoRA adapter
v17a  surgical Budget-Fit prompt rewrite     v17b  2-stage sequential agent with a fresh critic
```

## Results by wave

| Wave | Variant | pass /40 | HO /24 | empty | TO | med s | Control on same VM | Verdict |
|---|---|---|---|---|---|---|---|---|
| v17 | v17a surgical prompt | 7 | 1 | 4 | 10 | 226 | v14 14/40 | worse |
| v17 | v17b seq2 fresh critic | 8 | 0 | 6 | 16 | 263 | v14 14/40 | worse, slower |
| W1 | v18a max_out 4096 | 8 | 2 | 8 | 13 | 151 | – | no gain |
| W1 | v18b LoRA | 11 | 3 | 2 | 14 | 194 | – | noise |
| W1 | v18c code-intel | 11 | 2 | 5 | 13 | 169 | – | noise |
| W2 | **v18d submit gate** | **11** | 3 | **1** | 10 | 158 | v14 7/40 | best of W2, fewest empty → **submitted** |
| W3 | v19a v18d+LoRA | 11 | 2 | 5 | 16 | 228 | v14 13/40 | no gain |
| W3 | v19b v18d+code-intel | 13 | 2 | 2 | 9 | 155 | v14 13/40 | tie |
| W5 | v21a native 31B LoRA | 10 | 2 | 7 | 23 | 309 | – | worse: copies 31B's long exploration, times out |
| W4b | v22 8-minute cap | 8 | 2 | 2 | **6** | 224 | v18d 9/40 | fewer timeouts, but the extra patches are wrong |
| W5b | v23a import gate | 10 | 2 | **3** | 12 | 234 | v18d 9/40 | tie (+1, noise); `import_broken` 4 vs 5 (did not stop crashes), halved empty (3 vs 6) |
| W5b | v23b pinned issue | **12** | **3** | 6 | **11** | **165** | v18d 9/40 | best of W5 (+3, fastest, fewest TO); still built on v18d (LB 0.03) |
| W6 | v24 v14+pinned issue | 10 | 1 | 5 | 11 | **174** | v14 10/40 | tie (10 vs 10); faster (174s vs 210s) but lower HO (1 vs 2) and more runtime_exc (10 vs 7) — not worth a LB slot |
| W7 | **v25 seq2 v14+repro** | **11** | **2** | **1** | **8** | 166 | v14 9/40 | **best structural win**: +2 pass (11/23 informative, first-ever `fastapi_14297` pass), 4x fewer empty (1 vs 4), -5 TO (8 vs 13), -3 runtime_exc (6 vs 9) |
| W8 | v26 seq3 blind submitter | 7 | 2 | 8 | 10 | 230 | v25 10/40 | worse: blind `think=0` Stage 3 submits `patch_size=0` on mid-turn text handoffs (`empty` 8 vs 5), blocking harness nudges; first-ever `fastapi_14616` pass |
| W8b | **v26b seq3 diff-guarded** | **11** | **2** | **4** | 12 | 218 | v25 10/40 | diff-guard fixed the blind-submit bug (+4 pass over v26, halved empty 8 → 4, dev 9/16 vs 8/16), edging v25 by +1 (inside noise; slower 218s vs 191s) |
| W9 | v27 seq2 + verify-patch v6.3 | **10** | 1 | **3** | 13 | 240 | v25 7/40 | +3 over a weak control (v25 scored 7 here vs 10–11 before), fewest empty; but slowest (240s), most TO, and `import_broken` went **up** 3 → 6 (model kept patches after `STATIC_OK_CHECK_TESTS`) |
| W9 | v28 v27 + locate-code | 8 | **2** | 5 | 12 | 205 | v25 7/40 | `wrong_file` 13 → **8** (locator works), `import_broken` 2; but extra wrong-logic patches on the right file, so only +1 pass |
| W10 | v29 v27 + edit recovery | 10 | 2 | 4 | 14 | 208 | v25 11/40 | Stage 1 edit loops halved (tasks with >=3 failed `edit_file`: 6 vs 12; S1 fail rate 29% vs 48%), +3 over v27 (6 vs 3 paired) but -1 vs v25 |
| W10 | v27 repeat | 7 | 1 | 3 | 14 | 172 | v25 11/40 | **the W9 +3 was noise**: v27 fell 10 → 7 on unchanged code; pooled W9+W10 v27 17/80 vs v25 18/80 |

v16 and v20a/b/c were built but have no 40-task result. Their wave was lost to Colab VM failures.

## Why patches fail (Wave 4b–Wave 7, regraded locally)

| Failure class | W4b v22 | W4b v18d | W5 v23a | W5 v23b | W5 v18d | W6 v24 | W6 v14 | W7 v25 | W7 v14 |
|---|---|---|---|---|---|---|---|---|---|
| PASS | 8 | 9 | 10 | **12** | 9 | 10 | 10 | **11** | 9 |
| patch breaks import (collection `NameError`/`ImportError`) | 5 | 4 | 4 | 4 | 5 | **2** | 3 | 5 | 5 |
| runtime exception in the patched code | 7 | 6 | 6 | 6 | 7 | 10 | 7 | **6** | 9 |
| wrong logic (tests run, assertions fail) | 18 | 15 | 17 | **12** | 13 | 13 | 16 | 17 | 13 |
| empty patch | 2 | 6 | **3** | 6 | 6 | 5 | 4 | **1** | 4 |

Wave 9 (same VM, `tools/analyze_failures.py`):

| Failure class | W9 v25 | W9 v27 | W9 v28 |
|---|---|---|---|
| PASS | 7 | **10** | 8 |
| patch breaks import | 3 | 6 | **2** |
| runtime exception in the patched code | 6 | **4** | 6 |
| wrong logic | 18 | **17** | 19 |
| empty patch | 6 | **3** | 5 |
| edited the wrong file | 13 | 13 | **8** |
| existing test fails | 3 | 7 | 3 |

Why `edit_file` fails (W9, all three arms, ~200 `old_string not found` errors): 118 `old_string` partly or mostly invented,
31 re-applying an edit that was already applied, 13 editing a region already changed (stale read), 48 lines that exist but
not contiguously or escaped. About half of all Stage 1 `edit_file` calls fail, and the rate swings 41 → 77 per 40 tasks
on an identical Stage 1, which is a large part of the panel noise. v29's recovery rule cut it to 19 failures, but the model
almost never ran the `git diff --` step (1 call in 40 tasks): the gain came from re-reading exact lines.

In the crashing cases the traces show the agent ran **only `py_compile`** and then submitted. It skipped the
repro step that the SUBMIT GATE asks for. E4B reliably runs the exact commands a prompt spells out, and
it skips vague asks like "write a repro". v23a tests whether swapping in a stronger exact command helps.

### Where the ceiling is (`tools/analyze_failures.py`)

- **17 of the 40 panel issues are just a PR title** under 400 characters with no code, such as "fix for padding width"
  or "empty with end", plus a GitHub link the offline sandbox cannot open. Neither arm passes them (0–1 of 17).
  The git history up to `base_commit` has no clue either. About 40% of the tasks are underspecified for any E4B agent.
- 10–12 failures per arm edit the **wrong file**, mostly on those short issues. Example: "padding width" goes to `padding.py`,
  but the fix belongs in `table.py`.
- **Only the import-breaking failures (4–5 per arm) fail tests that already exist.** Every runtime-exception and
  wrong-logic failure fails only the *new* hidden tests, so running more of the existing tests before submitting cannot catch them.
  The import gate (v23a) is the only cheap pre-submit check with something to catch.

## Why the local panel disagrees with the LB (2026-12-01)

Across every graded run, our local grader and the real `swegemma` harness on Colab (`colab_resolved`) disagreed on
134 task outcomes: 107 that only our grader passed and 27 that only the harness passed. To break down the 107,
each patch was regraded the way Kaggle's verifier does it:
protected test/config hunks stripped, **every test file the `test_patch` touches run in full**, and no failures allowed.
The gold patch was graded the same way, to tell broken local environments apart from agent bugs.

| Of the 107 "only our grader passed" | Count | Meaning |
|---|---|---|
| Real regression | 39 (30 dev, 9 held-out) | The patch fixes the issue but breaks another test in the same file. Our `-k` filter hid it; Kaggle fails it |
| Strict pass | 59 | Passes the whole file locally; the Colab harness `resolved=False` was an environment false negative |
| Still ambiguous | 9 | Tests that need the network (`requests_7328`) or a matching pygments version (`rich_3064`, `rich_3296`) |

Pooled over every run with strict scoring (fake passes removed):

| Variant | Runs | Lenient /40 | Strict /40 | Strict HO /24 | Strict dev /16 | LB |
|---|---|---|---|---|---|---|
| v14 | 4 | 9.8 | 8.2 | 1.75 (7.3%) | 6.5 (41%) | 0.06 |
| v18d | 3 | 9.7 | 8.3 | 2.33 (9.7%) | 6.0 (38%) | 0.03 |
| v25 | 4 | 9.8 | 8.5 | 1.50 (6.3%) | 7.0 (44%) | 0.03 |

What this means:

1. **The three submitted variants are the same agent as far as either benchmark can tell.** Locally they tie at 8.2–8.5.
   On the LB, 0.06 vs 0.03 is about 2 tasks out of 58, about 1 SD (√(0.05·0.95/58) ≈ 0.029).
   The earlier "won locally, lost on LB" readings were single-wave noise on one side and LB noise on the other.
2. **Held-out is the LB proxy; dev is not.** The held-out strict pass rate (6–10%) is on the LB scale. Dev (about 40%) is near-saturated by
   tasks the variants were tuned on, and it holds about 3/4 of all passes, so it dominates the combined count.
3. **The lenient grader rewarded regressions.** For example, `rich_3894` "passed" in most waves while it broke
   `test_can_handle_special_characters_in_docstrings` in the same file.
4. **Resolution needs far more tasks than we have.** Telling a 1-task LB difference apart would need hundreds of held-out task-runs.
   Treat any single LB move of ±0.03 (including v36's) as noise unless it reaches ≥ 0.10.

Fix (`tools/local_m1_eval.py`): `grade_patch` is now strict by default. It strips protected hunks, runs whole test files with
`-W default` (Kaggle's own `pytest.ini` overrides fastapi's `filterwarnings=error`), and forgives only the tests that
also fail with the gold patch locally (`gold_env_failures`, cached per task). The requests venv gained `pytest-httpbin`
and `trustme`, and every venv gained `pytest-timeout`; without them, whole requests and fastapi files errored.
`strict=False` keeps the old `-k` grader for comparisons. `regrade_results.py` now ranks by held-out first.

Checks of the new grader:

- **Gold sanity**: 40/40 gold patches pass on the 40-task panel. Four tasks have environment-only failures that are forgiven: `requests_7328` and `requests_7505` (4 network timeout tests each), `rich_3064` (2) and `rich_3296` (8, pygments).
  `rich_4075` (`tests/test_console.py`) failed once while the venvs were rebuilding, then passed 3/3, so treat it as flaky.
- **Wave 10 strict regrade** (`results/colab_v29/w10_40task_results/true_graded_strict.json`): v29 10/40, v25 **9/40** (was 11), v27 7/40.
  All three arms tie on held-out at 2/24. v25 lost `fastapi_14605` and `rich_3894` (real regressions), and two arms gained `requests_7328`
  (the old grader failed it on network-only tests), as the study predicted.

## Lessons so far

1. **LoRA distillation from 31B does not work on E4B** (v16, v18b, v19a, v21a, and at least two public teams).
   The adapter learns the long 31B exploration style and runs out of calls or time.
2. **More time is not the bottleneck.** An 8-minute cap cut timeouts from 16 to 6 but did not add passes.
   The bottleneck is patch quality.
3. **Prompt tweaks sit inside the panel noise.** Only structural changes are worth a LB slot.
4. **Fewer empty patches is the most LB-relevant local signal.** That is why v18d was submitted.

## Running a wave

```bash
# creates an L4 VM, uploads creds and agents, runs setup detached, launches the eval,
# polls it, downloads and regrades the results, then always stops the VM
colab/bootstrap_vm.sh <session> <work_dir> <results_root> <agents.tar.gz> <out_name>:<launch.py>
```

Guards that each fixed a real failure:

- Build tars with `COPYFILE_DISABLE=1` so macOS `._*` files don't make the harness reject every task.
- Wrap every `colab exec` in a timeout. Run setup detached and poll it with short execs, because long streaming execs die with "Connection was lost".
- Retry every upload and exec, and check its output.
- Only declare a VM lost after 3 failed checks in a row. A single 503 can say "terminated" while the VM is fine.
- **Kaggle OAuth rotates the refresh token.** Never run a local `kaggle` command while `~/.kaggle/vm_setup.lock` exists,
  or the VM's copy of the creds dies with a 403.

`tools/regrade_results.py <results_dir>` regrades the patches with the gold tests and compares them with v14.
`tools/gold_sanity.py` checks that the gold patches pass in the local grader.

### Strict regrade of every saved run (2026-12-01)

`tools/strict_regrade_all.py` regraded all 961 unique saved patches (1,464 task-runs, 0 grader errors) with the strict grader.
Means are per run on the 24 held-out tasks; the 31B rows are single runs.

| Arm (E4B unless noted) | Runs | Held-out /24 | Strict /40 |
|---|---|---|---|
| 31B v31–v34 | 1 each | 6–9 | 21–24 |
| v23b (v18d + pinned issue) | 1 | 3 | 11 |
| v18d (LB 0.03) | 3 | 2.33 | 8.3 |
| v14 (LB 0.06) | 5 | 2.20 | 7.4 |
| v29, v28, v27, v18a/b/c, v19a, v21a, v23a | 1–2 | 2 | 7.5–10 |
| v25 (LB 0.03 ×2) | 4 | 1.75 | 8.75 |
| v24, v26b, v22 (8 min), v17a | 1 | 1 | 6–9 |

Every E4B arm lands at 1–3 held-out passes (~4–12%). That is one or two tasks apart, inside run-to-run noise (v14 alone
spans 7–13/40 combined). No E4B variant separates from v14 on the strict panel, so the local benchmark cannot pick the
last two submissions; only the LB can.

### Wave 11 on Kaggle L4x4: v36 vs v37 (2026-12-01)

First wave on Kaggle's own image and GPUs (`notebooks/kaggle/w11`, built by `tools/make_kaggle_wave.py`), 24 held-out
tasks, concurrency 2, 44 minutes of wall time per arm.

| Arm | Strict held-out | Harness resolved | Empty | 8-min timeouts | Median agent s | Mean calls |
|---|---|---|---|---|---|---|
| v36 (v14, 8-min cap) | **2/24** (`fastapi_9753`, `requests_7315`) | 1 | 2 | 2 | 195 | 16.2 |
| v37 (v36 + pinned issue + one-word exit) | **1/24** (`requests_7315`) | 0 | 2 | 2 | 181 | 16.6 |

- v37 is not better. The one-task gap is noise, but it gives no reason to spend a slot on v37.
- On the LB hardware tasks are fast: median about 3 minutes, and only 2 of 24 reach even the 8-minute cap. The Colab
  waves timed out 13–16 of 40 at 5 minutes. So the Kaggle machines are not slower, and a timeout is a model loop, not
  slow hardware.
- Both arms sit at the same 1–3/24 band as every other E4B arm under strict grading.

### Wave 12 on Kaggle L4x4: v36 vs v38 (40 calls) vs v39 (40 calls, think=0) (2026-12-01)

Second wave on Kaggle L4x4 (`notebooks/kaggle/w12`, 24 held-out tasks, concurrency 2). Tests whether raising `max_calls` (28 → 40) or turning off thinking (`think=0`, 40 calls) breaks out of the 1–3/24 E4B band.

| Arm | Strict held-out | Harness resolved | Empty | 8-min timeouts | Median agent s | Mean calls | `import_broken` | `wrong_file` | `same_region` |
|---|---|---|---|---|---|---|---|---|---|
| v36 (control: 28c, think=1024) | **1/24** (`fastapi_9753`) | 1 | 6 | 4 | 194.6 | 17.5 | 5 | 6 | 9 |
| v38 (v36 + 40 calls) | **2/24** (`fastapi_9753`, `requests_7315`) | 1 | **1** | 4 | 268.7 | 19.1 | 7 | 9 | **11** |
| v39 (v38 + think=0) | **2/24** (`fastapi_9753`, `requests_7315`) | 1 | 3 | **1** | **86.1** | 18.3 | **4** | 12 | 7 |

- **No new task solved**: both `v38` and `v39` only pass the exact same two tasks `v36` passed in W11 (`fastapi_9753`, `requests_7315`), and all three arms score **0/14** on short held-out issues.
- **40 calls (`v38`) reduces empty patches (`6 → 1`), not errors**: the extra patches turned into `import_broken` (`5 → 7`), `wrong_file` (`6 → 9`), and `wrong_logic` (`11 → 12`), while slowing median time (`195s → 269s`).
- **`think=0` (`v39`) is 2.3× faster with fewer timeouts (`4 → 1`) and fewer broken imports (`7 → 4`)**, tying `v38` at `2/24`, but localization worsens (`wrong_file` `12`, `same_region` `7`).
- Neither `v38` nor `v39` separates from `v14`/`v36` on the strict held-out panel. Results in `results/kaggle_w12/w12/`.
