"""What a prompt is about (local question vs repo work), attachments it names, and how sure a local answer is.

Plain text logic, no processes: the engine routes on `classify_intent` and escalates on `assess_local_confidence`.
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Literal

from rat.token_diet import expand_surgical_attachments

IntentKind = Literal["local", "repo"]

_GREETING_RE = re.compile(
    r"^(?:hi|hello|hey|yo|sup|ping|thanks|thank\s+you|thx|xin\s+chào|chào(?:\s+bạn)?|cảm\s+ơn|cam\s+on)[!?.]*$",
    re.IGNORECASE,
)
_CONCEPT_QA_RE = re.compile(
    r"^(?:what\s+is|what\s+are|explain|how\s+does|how\s+do|why\s+does|difference\s+between|define|giải\s+thích)\b|"
    r"\b(?:là\s+gì|khác\s+nhau\s+thế\s+nào)\b",
    re.IGNORECASE,
)
_LIGHT_LOCAL_RE = re.compile(
    r"^(?:summarize|summarise|translate|rephrase|draft\s+(?:a\s+)?commit|commit\s+message|regex\s+for|tóm\s+tắt|dịch)\b",
    re.IGNORECASE,
)
_REPO_REF_RE = re.compile(
    r"\.[a-z]{1,5}\b|/|\\|`|\b(?:this|that|it|here|our|my|repo|repository|project|codebase|file|files|pytest|traceback)\b",
    re.IGNORECASE,
)


# Questions about the user's own work, though they name no file: "summarize README", "draft a commit message", "why
# does the build fail", "explain the login function". The local model sees no files, no diff and no git log.
_PROJECT_NOUN_RE = re.compile(
    r"\b(?:readme|changelog|diff|staged|commits?|branch|changes)\b"
    r"|\b(?:the|our|these|those|failing|last)\s+(?:[\w-]+\s+){0,2}?"
    r"(?:bugs?|errors?|build|tests?|functions?|methods?|class(?:es)?|modules?|code|parser|server|app|endpoint|"
    r"middleware|config|schema|api|database|query|script|component|handler|logic)\b"
    # Vietnamese: this, function, class, error, changes, code snippet, source code, project
    r"|\b(?:này|hàm|lớp|lỗi|thay\s+đổi|đoạn\s+code|mã\s+nguồn|dự\s+án)\b",
    re.IGNORECASE,
)


def classify_intent(prompt: str) -> IntentKind:
    """Return "local" for standalone general/concept questions, otherwise "repo".

    Action commands ("fix it", "run tests", "do that") and any repo/context references
    stay on the coding agent so conversation state and tools are never split.
    """
    text = prompt.strip()
    if not text:
        return "local"
    if _GREETING_RE.match(text):
        return "local"
    if "\n" in text or len(text) >= 240 or _REPO_REF_RE.search(text) or _PROJECT_NOUN_RE.search(text):
        return "repo"
    if _CONCEPT_QA_RE.search(text) or _LIGHT_LOCAL_RE.search(text):
        return "local"
    return "repo"


def expand_file_attachments(
    prompt: str,
    workdir: Path,
    max_bytes_per_file: int = 24_000,
    max_files: int = 4,
) -> tuple[str, list[tuple[Path, int, bool]]]:
    """Resolve `@rel/path[:start-end][#symbol]` or dragged `/abs/path` tokens."""
    res = expand_surgical_attachments(prompt, workdir, max_bytes_per_file=max_bytes_per_file, max_files=max_files)
    return res.expanded_prompt, res.attached


_UNCERTAINTY_RE = re.compile(
    r"\b(i'?m not sure|i am not sure|i cannot access|i don'?t have access|cannot see your files|"
    r"can'?t access local|please provide the file|without seeing the code|i may be wrong|"
    r"không chắc|không có quyền truy cập|không thể đọc file|bạn gửi file)\b",
    re.IGNORECASE,
)
_WORD_TOK_RE = re.compile(r"[a-zA-Z0-9_./-]{3,}")


def assess_local_confidence(
    prompt: str,
    response: str,
    other_responses: list[str] | None = None,
) -> tuple[Literal["verified", "low"], str]:
    """SLSC-style epistemic check on local Ollama output(s): returns ('verified'|'low', reason)."""
    text = (response or "").strip()
    if len(text) < 12:
        return "low", "empty/too-short local output"
    if _UNCERTAINTY_RE.search(text):
        return "low", "local agent signaled missing context/uncertainty"
    if other_responses:
        base_toks = set(_WORD_TOK_RE.findall(text.lower()))
        if not base_toks:
            return "low", "no substantive tokens"
        overlaps: list[float] = []
        for other in other_responses:
            ot = set(_WORD_TOK_RE.findall((other or "").lower()))
            union = base_toks | ot
            overlaps.append(len(base_toks & ot) / max(1, len(union)))
        avg_ov = sum(overlaps) / len(overlaps)
        if avg_ov < 0.28:
            return "low", f"local self-consistency low ({avg_ov:.0%} overlap)"
        return "verified", f"local consensus ({avg_ov:.0%} overlap)"
    return "verified", "local confident"
