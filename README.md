# Agent Harness Workspace

A research workspace for agent harnesses, evaluation workflows, and competition experiments. Tracks are kept separate and labelled by status; this is not one finished product.

## Current tracks

### Physical Engineering's Last Exam — frozen

The preserved work is in `pe_last_exam/`, built around the Google Research PLE benchmark. It began from the PLE materials and a `custom-openai` harness scaffold in `my_harness/`.

The work explored provider integration, reliable task execution, evaluation fidelity, and separating the harness contract from model-specific configuration. The repository retains this work as an experiment record, not an active or validated competition submission.

### Generalist Gaming Agent — paused

The Kaggle GGA work is retained as a research brief and backlog in [docs/GGA_RESEARCH_BRIEF.md](docs/GGA_RESEARCH_BRIEF.md). Its leaderboard figures are dated observations, not current standings.

### SWE harness experiments — archived

`phase1_swe_harness/` preserves the Gemma 4 E4B experiment series (`v1 → v40`), prompt variants, held-out evaluation, execution tooling, and failure analysis. These are historical records, not the active harness.

### State-centric reasoning — moved

SLSC / SCCR research moved to [structured-multi-step-reasoning](https://github.com/Thundercok/structured-multi-step-reasoning). Continue that work there rather than maintaining a second copy.

## Repository map

```text
wip-agent-harness/
├── pe_last_exam/          # Frozen PLE harness work
├── docs/                  # GGA research brief
└── phase1_swe_harness/    # Archived SWE experiments
```

The exact contents evolve. For historical variants, use the version-specific README, prompt, experiment log, and recorded run outputs.

## Working principles

- Record the model, provider, harness version, task split, budget, and evaluation command for each run.
- Separate development-set iteration from held-out evaluation.
- Label hypotheses, failed attempts, and incomplete runs explicitly.
- Do not describe a scaffold or research brief as a working end-to-end system.

## Related repositories

- [Structured Multi-Step Reasoning](https://github.com/Thundercok/structured-multi-step-reasoning) — SLSC / SCCR research.
- [RAT — Recursive Agentic Tasking](https://github.com/Thundercok/recursive-agentic-tasking) — the separate agent harness.
- [Agent-P](https://github.com/Thundercok/agent-p) — the separate native macOS assistant.
