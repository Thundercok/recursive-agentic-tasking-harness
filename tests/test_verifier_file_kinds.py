"""An edit claim about a TypeScript, Go, Rust... file is checked against the diff, not only .py/.md/.json ones."""
from __future__ import annotations

import pytest

from rat.adapters.base import AgentResult
from rat.verifier import verify_result


def _res(claim: str, diff: str = "") -> AgentResult:
    return AgentResult(stdout="", stderr="", exit_code=0, diff=diff, reported_claims=[claim])


@pytest.mark.parametrize("path", ["src/app.ts", "web/App.tsx", "cmd/main.go", "src/lib.rs", "pkg/Main.java", "a/b.js"])
def test_edit_claim_without_diff_is_flagged(path: str):
    v = verify_result(_res(f"Updated {path} to handle empty input."))
    assert v.status == "low"
    assert any(f"file_not_in_diff({path})" in c for c in v.unsupported_claims)


def test_edit_claim_with_diff_passes():
    diff = "diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-a\n+b\n"
    assert verify_result(_res("Updated src/app.ts.", diff)).status == "verified"


@pytest.mark.parametrize("claim", ["Updated the Next.js config notes.", "Fixed a Node.js deprecation warning."])
def test_framework_names_are_not_files(claim: str):
    assert verify_result(_res(claim)).status == "verified"
