"""Docs that said what the code does not do (overhaul round 2, item 5.3)."""
from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _read(rel: str) -> str:
    return (ROOT / rel).read_text(encoding="utf-8")


def _desk_calls(fragment: str) -> bool:
    return any(fragment in p.read_text(encoding="utf-8") for p in (ROOT / "src").rglob("*.ts*")
               if ".test." not in p.name)


def test_the_docs_promise_no_tree_control_the_desk_does_not_have():
    if _desk_calls("/api/rat-core/trees"):
        return  # a Desk page uses the tree routes now: the docs may say so
    for doc in ("README.md", "ARCHITECTURE.md"):
        text = _read(doc)
        assert "Live `/tree` control" not in text, doc
        assert "`/tree` live view" not in text, doc
        assert "Pause and cancel from the Web Desk" not in text, doc


def test_the_docs_say_rat_does_not_call_agent_p():
    import subprocess

    code = subprocess.run(["git", "grep", "-il", "-e", "agent-p", "-e", "agentp", "--", "rat"], cwd=ROOT,
                          capture_output=True, text=True).stdout.split()
    # the old instruction and hooks file names, the old folders the watcher skips, a project name in an example:
    # no route of Agent-P is called
    assert set(code) <= {"rat/prompt_cache.py", "rat/hooks.py", "rat/watcher.py", "rat/across.py"}, code
    assert "can optionally call its local model-backed routes" not in _read("ARCHITECTURE.md")
    assert "RAT does not call it" in _read("ARCHITECTURE.md")


def test_the_stopped_run_estimate_is_described_as_the_code_makes_it():
    from rat import pricing

    text = _read("docs/EXPERIMENTS.md")
    assert "until 250 newer runs" not in text
    assert "OUTPUT_TOKENS_FIXED" in text and hasattr(pricing, "OUTPUT_TOKENS_FIXED")
    assert f"until {pricing.MIN_PRICED} such runs" in text
