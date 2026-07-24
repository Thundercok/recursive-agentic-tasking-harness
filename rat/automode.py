"""`auto` mode: pick build / plan / architect / ask for one prompt, so the user never switches by hand.

Safe by design: anything that could edit (an action verb, a code block, an unclear prompt) resolves to `build`.
Read-only modes are chosen only for a clear question, plan request or design request.
"""
from __future__ import annotations

import re

from rat.order import parse_order

AUTO = "auto"

_ACTION_RE = re.compile(
    r"\b(fix|add|implement|change|refactor|write|create|build|make|run|commit|push|update|remove|delete|rename|"
    r"move|install|migrate|patch|apply|edit|replace|rewrite|wire|hook|enable|disable|do it|go ahead|ship|merge)\b",
    re.I,
)
_PLAN_RE = re.compile(
    r"\b(plan|roadmap|step[- ]by[- ]step|how would (?:you|we) (?:implement|approach|do)|propose (?:a|an) (?:fix|approach|plan))\b",
    re.I,
)
_ARCH_RE = re.compile(
    r"\b(architect\w*|design (?:of|for|a|the)|trade-?offs?|system design|interfaces?|which (?:approach|pattern)|"
    r"pros and cons|should we use)\b",
    re.I,
)
_QUESTION_RE = re.compile(
    r"^\s*(what|why|how|where|when|who|which|is|are|does|do|can|could|should|explain|show|list|find|tell me|"
    r"describe|summari[sz]e|walk me through)\b",
    re.I,
)


def resolve_mode(prompt: str, mode: str | None) -> str:
    """Return a concrete mode. Any mode except `auto` is returned unchanged."""
    m = (mode or "build").strip().lower()
    if m != AUTO:
        return m
    text = (prompt or "").strip()
    if not text or "```" in text or parse_order(text):  # an order goes on with work, whatever its finish line says
        return "build"
    if _ACTION_RE.search(text):
        return "build"
    if _PLAN_RE.search(text):
        return "plan"
    if _ARCH_RE.search(text):
        return "architect"
    if text.endswith("?") or _QUESTION_RE.match(text):
        return "ask"
    return "build"
