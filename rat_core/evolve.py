"""Disciplined RRSI-style self-improvement diagnostics (`wakeup evolve`).

Reads append-only `runlog.jsonl` + saved chat turns (`sessions/*/*.jsonl`), detects
real failure modes (user corrections, unverified claims, wasted cloud tokens on light Q&A),
and optionally asks local Ollama (0 cloud quota) to draft a single minimal patch proposal.
Never silently edits code without regression tests and user approval.
"""
from __future__ import annotations

import json
import shutil
import subprocess
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from rat_core.config import WakeupConfig, load_config
from rat_core.engine import classify_intent
from rat_core.runlog import read_entries
from rat_core.vitals import is_correction


@dataclass(frozen=True)
class EvolveReport:
    total_runs: int
    by_agent: dict[str, dict[str, float | int]]
    corrected_examples: list[tuple[str, str, str]]  # (agent, prev_prompt, correction_text)
    wasted_cloud_turns: list[tuple[str, str, int]]  # (agent, prompt, tokens)
    recommendations: list[str]


def analyze_runs(cfg: WakeupConfig | None = None) -> EvolveReport:
    c = cfg or load_config()
    entries = read_entries(c.runlog_file)

    stats: dict[str, dict[str, float | int]] = {}
    buckets: dict[str, list] = defaultdict(list)
    for e in entries:
        buckets[e.agent].append(e)

    for ag, items in buckets.items():
        n = len(items)
        verified = sum(1 for x in items if x.verdict == "verified")
        rejected = sum(1 for x in items if x.verdict == "rejected")
        toks = [x.tokens for x in items if isinstance(x.tokens, int) and x.tokens > 0]
        stats[ag] = {
            "runs": n,
            "verified_pct": round(100.0 * verified / max(1, n), 1),
            "rejected": rejected,
            "avg_seconds": round(sum(x.seconds for x in items) / max(1, n), 1),
            "avg_tokens": int(sum(toks) / len(toks)) if toks else 0,
        }

    corrected: list[tuple[str, str, str]] = []
    wasted_cloud: list[tuple[str, str, int]] = []

    if c.sessions_dir.is_dir():
        for fp in c.sessions_dir.rglob("*.jsonl"):
            prev_prompt = ""
            prev_agent = ""
            for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines():
                if not ln.strip():
                    continue
                try:
                    d = json.loads(ln)
                except json.JSONDecodeError:
                    continue
                if not isinstance(d, dict):
                    continue
                prompt = str(d.get("prompt") or "")
                agent = str(d.get("agent") or "")
                tok = d.get("tokens")
                if prev_prompt and is_correction(prompt):
                    corrected.append((prev_agent or agent, prev_prompt[:100], prompt[:100]))
                if (
                    agent in ("agy-claude", "agy-gemini", "claude", "claude_code")
                    and isinstance(tok, int)
                    and tok >= 20_000
                    and classify_intent(prompt) == "local"
                ):
                    wasted_cloud.append((agent, prompt[:80], tok))
                prev_prompt = prompt
                prev_agent = agent

    recs: list[str] = []
    if wasted_cloud:
        total_w = sum(t for _, _, t in wasted_cloud)
        recs.append(
            f"{len(wasted_cloud)} light Q&A turns burned ~{total_w // 1000}k cloud tokens -> keep auto-triage ON (0 quota via ollama)."
        )
    if corrected:
        ollama_corr = [x for x in corrected if x[0] == "ollama"]
        if ollama_corr:
            recs.append(
                f"{len(ollama_corr)} user corrections followed `ollama` -> tighten `_REPO_SIGNAL_RE` in engine.py for those task types."
            )
        cloud_corr = [x for x in corrected if x[0] != "ollama"]
        if cloud_corr:
            recs.append(
                f"{len(cloud_corr)} user corrections followed cloud runs -> consider earlier `/handoff` or adding project rules."
            )
    for ag, st in stats.items():
        if int(st["rejected"]) >= 2:
            recs.append(f"`{ag}` had {st['rejected']} rejected runs -> inspect raw logs under {c.raw_dir}.")
    if not recs:
        recs.append("No systematic failure patterns detected yet. Keep collecting real runs.")

    return EvolveReport(
        total_runs=len(entries),
        by_agent=stats,
        corrected_examples=corrected[-10:],
        wasted_cloud_turns=wasted_cloud[-10:],
        recommendations=recs,
    )


def draft_proposal_with_ollama(report: EvolveReport, cfg: WakeupConfig | None = None) -> Path | None:
    """Ask local Ollama (0 cloud quota) to draft 1 concrete minimal harness improvement proposal."""
    c = cfg or load_config()
    if not shutil.which("ollama"):
        return None
    summary_payload = json.dumps(
        {
            "total_runs": report.total_runs,
            "by_agent": report.by_agent,
            "corrected_examples": report.corrected_examples[-5:],
            "wasted_cloud_turns": report.wasted_cloud_turns[-5:],
            "recommendations": report.recommendations,
        },
        indent=2,
        ensure_ascii=False,
    )
    prompt = (
        "You are an RRSI harness engineer. Given these real execution diagnostics from `wakeup`,\n"
        "propose EXACTLY ONE small, testable improvement (routing rule, triage regex, or prompt guardrail)\n"
        "plus 1 concrete pytest regression test to verify it. Be concise (<200 words).\n\n"
        f"{summary_payload}"
    )
    proc = subprocess.run(
        ["ollama", "run", c.local_model, prompt],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=45.0,
        check=False,
    )
    if proc.returncode != 0 or not proc.stdout.strip():
        return None
    prop_dir = c.state_dir / "proposals"
    prop_dir.mkdir(parents=True, exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out = prop_dir / f"evolve_{ts}.md"
    out.write_text(proc.stdout.strip() + "\n", encoding="utf-8")
    return out
