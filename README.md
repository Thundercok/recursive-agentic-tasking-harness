# state-level-self-consistency

**Status: active design (spec-first).** Current design draft: [`docs/superpowers/specs/2026-12-01-state-level-self-consistency-design.md`](docs/superpowers/specs/2026-12-01-state-level-self-consistency-design.md) (State-Level Self-Consistency — SLSC — for Theory of Mind).

## Question

Can LLM reasoning be organised as an explicit, independently executed state-transition process, instead of mainly a
chain of language tokens, so that it uses fewer tokens and gives more consistent results? Natural language stays the
interface; the LLM drives an external runtime through a controlled feedback loop. Lower cost is **not** assumed: it is
one of the things to measure.

"SCCR" (State-Centric Computational Reasoning) is a working name, not an established term.

## Where to start

1. Read [`docs/brief.md`](docs/brief.md): fixed design decisions, draft formal model, open theoretical problems, the five deliverables in order, and papers to read first.
2. Read [`docs/superpowers/specs/2026-12-01-state-level-self-consistency-design.md`](docs/superpowers/specs/2026-12-01-state-level-self-consistency-design.md): current SLSC design for Theory of Mind.
3. **Phase 1 empirical motivation (`phase1_swe_harness/`):** archived Gemma 4 E4B SWE-harness experiments (`v1 → v40`, strict held-out regrading, Kaggle LB `0.06 / 0.03`) showing why trajectory-centric prompt/budget/verification tuning hits a hard `wrong_logic` ceiling.

Order of work: literature review → Formal Specification v0.1 → formal properties → minimal Python prototype →
experiment protocol. Spec before code, so the repo does not grow faster than it can be understood.
