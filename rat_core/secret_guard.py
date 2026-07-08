"""Spot API keys and tokens in typed input, so they reach neither the agent nor the prompt history.

Known shapes are found anywhere in the text. A lone long random-looking token (no spaces, mixed case and
digits, not hex, not a path) counts too, under the generic name API_KEY.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

_EDGE = r"(?<![A-Za-z0-9_\-.])"
_KNOWN: list[tuple[str, str, str]] = [  # (env name, label, pattern)
    ("ANTHROPIC_API_KEY", "an Anthropic API key", r"sk-ant-[A-Za-z0-9_\-]{20,}"),
    ("OPENAI_API_KEY", "an OpenAI API key", r"sk-(?!ant-)[A-Za-z0-9_\-]{20,}"),
    ("GEMINI_API_KEY", "a Google AI Studio key", r"AQ\.[A-Za-z0-9_\-]{30,}"),
    ("GEMINI_API_KEY", "a Google API key", r"AIza[0-9A-Za-z_\-]{35}"),
    ("GITHUB_TOKEN", "a GitHub token", r"(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})"),
    ("HF_TOKEN", "a Hugging Face token", r"hf_[A-Za-z0-9]{30,}"),
    ("GROQ_API_KEY", "a Groq API key", r"gsk_[A-Za-z0-9]{30,}"),
    ("AWS_ACCESS_KEY_ID", "an AWS access key", r"AKIA[0-9A-Z]{16}"),
    ("SLACK_TOKEN", "a Slack token", r"xox[abprs]-[A-Za-z0-9\-]{20,}"),
]
_KNOWN_RE = [(name, label, re.compile(_EDGE + pat)) for name, label, pat in _KNOWN]
_GENERIC_RE = re.compile(r"[A-Za-z0-9._\-+=]{32,}")
_HEX_RE = re.compile(r"[0-9a-fA-F\-]+")


@dataclass(frozen=True)
class Found:
    value: str
    name: str  # suggested env var name
    label: str  # "a Google AI Studio key"


def _generic(text: str) -> Found | None:
    t = text.strip()
    if not _GENERIC_RE.fullmatch(t) or _HEX_RE.fullmatch(t):
        return None
    if not (re.search(r"[a-z]", t) and re.search(r"[A-Z]", t) and re.search(r"\d", t)):
        return None
    return Found(t, "API_KEY", "an API key or token")


def find_secrets(text: str) -> list[Found]:
    found: list[Found] = []
    seen: set[str] = set()
    for name, label, rx in _KNOWN_RE:
        for m in rx.finditer(text or ""):
            if m.group(0) not in seen:
                seen.add(m.group(0))
                found.append(Found(m.group(0), name, label))
    if not found:
        g = _generic(text or "")
        if g:
            found.append(g)
    return found


def redact(text: str, found: list[Found]) -> str:
    for f in found:
        text = text.replace(f.value, f"[{f.name}]")
    return text
