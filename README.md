# Agent Harness Workspace

A research workspace for agent harnesses, evaluation workflows, and competition experiments. The repository contains multiple tracks at different stages; they are intentionally not presented as one finished product.

## Current tracks

### 1. Physical Engineering's Last Exam — active

The current focus is the `pe_last_exam/` track: a harness built around the Google Research PLE benchmark. The repository began from the PLE materials and a `custom-openai` harness scaffold in `my_harness/`.

The immediate engineering questions are provider integration, reliable task execution, evaluation fidelity, and keeping the harness contract separate from model-specific configuration. Authentication and provider setup are environment-specific; do not commit API keys or local credentials.

### 2. Generalist Gaming Agent — paused

The Kaggle GGA work is retained as a research brief and backlog. Competition analysis, baseline observations, candidate bottlenecks, and a resume checklist are in [docs/GGA_RESEARCH_BRIEF.md](docs/GGA_RESEARCH_BRIEF.md). Treat its reported leaderboard figures as dated observations, not current leaderboard state.

### 3. SWE harness experiments — archived

`phase1_swe_harness/` preserves the Gemma 4 E4B experiment series (`v1 → v40`), including prompt variants, held-out evaluation, Kaggle L4 execution tooling, and failure analysis. These artifacts are historical experiment records, not the active harness implementation.

### 4. State-centric reasoning — moved

The SLSC / SCCR design and research materials were moved to [structured-multi-step-reasoning](https://github.com/Thundercok/structured-multi-step-reasoning), under `slsc/`. Continue that work there rather than creating a second source of truth here.

## Repository map

```text
wip-agent-harness/
├── pe_last_exam/          # Active PLE harness work
├── docs/
│   └── GGA_RESEARCH_BRIEF.md
└── phase1_swe_harness/    # Archived SWE-harness experiments
```

The exact contents evolve as experiments are added. For historical variants, use the version-specific README, prompt, and experiment log alongside the recorded run outputs.

## Working principles

- Keep provider credentials in local environment files and out of Git.
- Record model, provider, harness version, task split, budget, and evaluation command for each run.
- Separate development-set iteration from held-out evaluation.
- Label hypotheses, failed attempts, and incomplete runs explicitly.
- Do not describe a scaffold or research brief as a working end-to-end system.

## Related repositories

- [Structured Multi-Step Reasoning](https://github.com/Thundercok/structured-multi-step-reasoning) — SLSC / SCCR research.
- [Deterministic Local Assistant (RAT)](https://github.com/Thundercok/deterministic-local-assistant) — separate local assistant and multi-agent workbench.
