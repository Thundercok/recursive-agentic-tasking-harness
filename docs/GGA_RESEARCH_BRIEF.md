# Generalist Gaming Agent (GGA) — Research Brief & Backlog

> **Status:** Paused in backlog (2026-12-02). Ready to resume whenever prioritized.
> **Competition:** Kaggle Research Competition — *Generalist Gaming Agent* (GARC), deadline `2027-03-01 23:59 UTC`.

## 1. Competition Spec & Evaluation Contract

- **Scope:** 32 unfamiliar real-time browser games across 10 genres (**4 public practice games** + **28 hidden games**; **Private LB = hidden games only**).
- **Hardware & Limits:** Kaggle **RTX Pro 6000** (offline, internet off). Server startup ≤ 15 min, per-decision timeout ≤ 90 s, episode length = **10 min/game** (600 s).
- **Interface:** `Agent.step(obs, tools) -> Action` (`click`, `move`, `press_key`, `sequence` up to 200 steps / 10 s, `skip`). `obs` includes current screenshot, brief/controls, and up to 8 `history` frames since the previous step.
- **Scoring:** Per game normalized to `[0, 1]` against human reference (`0` = no progress, `1` = human baseline).
- **Public Practice Games (`games.json`):**
  1. `asteroid_capitalist` (Action, ref `5760` dollars): WASD + aim/fire mouse.
  2. `blarglike` (Adventure, turn-based dungeon, ref `902`): arrow keys, 1 grid step per press, battery management.
  3. `cavebots` (Strategy/RTS, ref `600 s` survival): left-click dig, right-click move Core, hover + Q/W/E/R build.
  4. `off_line` (Racing/reflex, ref `781`): Space start, arrow keys to follow green line, collect blue / avoid orange.

## 2. Public SOTA Baseline (`kozykappa/gga-lb-0-360`, LB 0.360)

- **Stack:** `Qwen3.8-Flash-Next` (125B MoE, 6B active) via SGLang + MTP drafter (`dfranzen/pennyroyal-v253`, `albucino` drafter).
- **Architecture:** Decoupled **Fast Actor** (thinking off, ~0.25–0.4 s/step, 0–999 magenta grid overlay, auto-cropped game canvas) + **Async Background Thinking Coach** (~15 s cadence, reasoning enabled ~1500 tokens, sees 3 frames: `t-8s`, `t-3s`, `NOW`).
- **Key Tricks Already in SOTA:**
  - Correct 1-step lag credit assignment for input feedback (`screen change %` + `where` bounding box on 0–999 grid).
  - Timed program execution (`COMMIT_MAX_S = 1.5s`) via `skip` replies so multi-step combos finish unless a big scene change occurs.
  - Coach `ACT` fallback when screen is frozen for ≥ 3 replies.
- **Evaluation Warning:** Public LB's 4 sample games are saturated by scripted pixel solvers (`huikang/gga-public-solver`). **Never optimize on scripted solvers** — disable them during local dev so all ablations measure the **general agent** honestly.

## 3. Three Structural Bottlenecks to Target First

1. **Coach Amnesia (`self.notes` overwrite every 15 s):**
   - Coach overwrites `self.notes` with a single 220-char `LEARNED` line every cycle, erasing verified controls/UI coordinates learned earlier in a 10-minute episode.
   - *Intervention:* Replace free-text overwrite with a deterministic **Verified Control & UI State Ledger** (`key/coord -> pixel_change_rate, avg_where, n_tries, verified_effect`) updated by code, never overwritten by LLM text.
2. **Velocity-Blind Actor (single static `NOW` frame):**
   - Actor sees only 1 static frame (`NOW`), so it cannot perceive bullet/enemy/vehicle velocity in Action/Shooter/Racing games.
   - *Intervention:* Render a subtle **motion trail / frame-diff ghost** from `obs.history` directly onto the `NOW` image (**0 extra image tokens**, zero latency cost).
3. **No Reward-Stagnation Detection (`SCORE_STALLED`):**
   - Current stuck detector only triggers on frozen screens (`FROZEN_EPS`). An agent moving around aimlessly without increasing score never triggers a strategy shift.
   - *Intervention:* Parse numeric `SCORE` delta over a 45 s window; if screen moves but `Δscore == 0`, inject `SCORE_STALLED` to force the Coach to switch tactics.

## 4. Next Steps When Resuming

1. Re-download competition data (`kaggle competitions download -c generalist-gaming-agent -p data/gga`) and verify local Playwright/Chromium runner on the 4 public games.
2. Implement a clean local eval harness running the **general agent only** (no scripted solvers) across all 4 public games with fixed seeds.
3. Run single-variable ablations for Bottlenecks #1, #2, and #3 in order, then benchmark on Kaggle RTX Pro 6000.
