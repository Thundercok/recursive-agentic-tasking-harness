"""Deterministic v0 raw-evidence verifier for rat_core.

Never trusts an agent's self-report. Checks:
  (a) Claimed tests were actually executed and passed in raw stdout/stderr (no failures/errors).
  (b) Claimed file paths actually appear in the git diff.
  (c) Numbers cited in reported_claims appear verbatim in the raw logs.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Literal

from rat_core.adapters.base import AgentResult

VerdictStatus = Literal["verified", "low", "rejected"]

_TEST_CLAIM_RE = re.compile(r"\b(all\s+tests?\s+pass\w*|tests?\s+pass\w*|pytest\s+pass\w*)\b", re.IGNORECASE)
# Test-runner summary lines only (pytest "3 passed", unittest "OK"); bare words in prose do not count.
_TEST_PASS_RAW_RE = re.compile(r"\b\d+\s+passed\b|^OK(?:\s+\(.*\))?\s*$", re.MULTILINE)
_TEST_FAIL_RAW_RE = re.compile(
    r"\b\d+\s+(?:failed|errors?)\b|^FAILED\b|^FAIL:|^ERROR:|^=+ (?:FAILURES|ERRORS) =+|^AssertionError\b",
    re.MULTILINE,
)
_FILE_REF_RE = re.compile(r"\b([A-Za-z0-9_./-]+\.(?:py|md|json|yaml|yml|toml|txt|sh))\b")
_FILE_EDIT_CLAIM_RE = re.compile(
    r"\b(edit(?:ed|ing)?|modif(?:ied|y)|updat(?:ed|e)|wrot?e|creat(?:ed|e)|chang(?:ed|e)|"
    r"fix(?:ed)?|patch(?:ed)?|delet(?:ed|e)|remov(?:ed|e)|sav(?:ed|e)|added\s+to|implemented\s+in)\b",
    re.IGNORECASE,
)
_NUMBER_RE = re.compile(r"(?<![A-Za-z0-9_./-])(\d+(?:\.\d+)?)(?![A-Za-z0-9_./-])")
_DIFF_FILE_RE = re.compile(r"^(?:\+\+\+\s+b/|diff --git a/\S+\s+b/)(.+)$", re.MULTILINE)


@dataclass
class VerificationReport:
    status: VerdictStatus
    unsupported_claims: list[str] = field(default_factory=list)
    checks: dict[str, bool] = field(default_factory=dict)
    claims_checked: int = 0

    @property
    def summary(self) -> str:
        """Plain statement of what "status" does and does not prove."""
        if self.status == "rejected":
            return "rejected: non-zero exit code or contradicted test claim"
        if self.status == "low":
            return f"{len(self.unsupported_claims)} claim(s) not supported by evidence"
        return f"exit 0, {self.claims_checked} claim(s) matched evidence; correctness not independently verified"


def _extract_diff_files(diff_text: str) -> set[str]:
    files: set[str] = set()
    for m in _DIFF_FILE_RE.finditer(diff_text):
        p = m.group(1).strip()
        if p and p != "/dev/null":
            files.add(p)
    return files


def verify_result(result: AgentResult) -> VerificationReport:
    """Verify an AgentResult strictly against raw stdout/stderr and git diff."""
    raw_log = f"{result.stdout}\n{result.stderr}"
    diff_files = _extract_diff_files(result.diff)
    unsupported: list[str] = []

    tests_checked = True
    files_checked = True
    numbers_checked = True

    has_raw_test_pass = bool(_TEST_PASS_RAW_RE.search(raw_log))
    has_raw_test_fail = bool(_TEST_FAIL_RAW_RE.search(raw_log)) or (result.exit_code != 0)

    for claim in result.reported_claims:
        # (a) Test-pass claim check
        if _TEST_CLAIM_RE.search(claim):
            if has_raw_test_fail:
                tests_checked = False
                unsupported.append(f"test_claim_contradicted: {claim}")
            elif not has_raw_test_pass:
                unsupported.append(f"test_claim_no_evidence: {claim}")

        # (b) Claimed modified file paths must exist in git diff (ignore read-only explanations)
        if _FILE_EDIT_CLAIM_RE.search(claim):
            for fref in _FILE_REF_RE.findall(claim):
                if not any(df == fref or df.endswith("/" + fref) or fref.endswith("/" + df) for df in diff_files):
                    files_checked = False
                    unsupported.append(f"file_not_in_diff({fref}): {claim}")

        # (c) Numbers in claim must appear in raw logs
        for num in _NUMBER_RE.findall(claim):
            if not re.search(rf"(?<![0-9.]){re.escape(num)}(?![0-9.])", raw_log):
                numbers_checked = False
                unsupported.append(f"number_not_in_raw_log({num}): {claim}")

    if unsupported:
        status: VerdictStatus = "rejected" if (not tests_checked or result.exit_code != 0) else "low"
    elif result.exit_code != 0:
        status = "rejected"
    else:
        status = "verified"

    return VerificationReport(
        status=status,
        unsupported_claims=unsupported,
        claims_checked=len(result.reported_claims),
        checks={
            "tests_passed_in_raw": tests_checked,
            "files_in_diff": files_checked,
            "numbers_in_raw": numbers_checked,
        },
    )
