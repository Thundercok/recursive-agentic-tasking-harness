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
    r"move|install|migrate|patch|apply|edit|replace|rewrite|wire|hook|enable|disable|do it|go ahead|ship|merge|"
    r"sửa|vá|thêm|tạo|viết|cập\s+nhật|xoá|xóa|đổi\s+tên|chạy|cài|gộp|tách|dọn|triển\s+khai|làm\s+đi|quất)\b",
    re.I,
)
_PLAN_RE = re.compile(
    r"\b(plan|roadmap|step[- ]by[- ]step|how would (?:you|we) (?:implement|approach|do)|propose (?:a|an) (?:fix|approach|plan)|"
    r"lên\s+kế\s+hoạch|kế\s+hoạch|lộ\s+trình|từng\s+bước|chia\s+bước)\b",
    re.I,
)
_ARCH_RE = re.compile(
    r"\b(architect\w*|design (?:of|for|a|the)|trade-?offs?|system design|interfaces?|which (?:approach|pattern)|"
    r"pros and cons|should we use|"
    r"kiến\s+trúc|thiết\s+kế\s+hệ\s+thống|đánh\s+đổi|ưu\s+nhược(?:\s+điểm)?|nên\s+dùng\s+hướng\s+nào)\b",
    re.I,
)
_QUESTION_RE = re.compile(
    r"^\s*(what|why|how|where|when|who|which|is|are|does|do|can|could|should|explain|show|list|find|tell me|"
    r"describe|summari[sz]e|walk me through|"
    r"tại\s+sao|vì\s+sao|sao\s+lại|làm\s+sao|như\s+thế\s+nào|ở\s+đâu|khi\s+nào|cái\s+gì|giải\s+thích|"
    r"tóm\s+tắt|cho\s+(?:tôi|mình)\s+(?:hỏi|biết|xem))\b"
    r"|\b(?:là\s+gì|nghĩ\s+sao|như\s+thế\s+nào|đúng\s+không|phải\s+không)\s*\??$",
    re.I,
)


_DO_NOW_RE = re.compile(
    r"\b(?:then|and\s+then|rồi|sau\s+đó)\s+(?:fix|add|implement|change|edit|apply|run|sửa|vá|làm|viết|chạy|triển\s+khai)\b"
    r"|\b(?:làm\s+luôn|sửa\s+luôn|code\s+luôn|quất\s+luôn)\b",
    re.I,
)
_EXPLICIT_PLAN_RE = re.compile(
    r"^\s*(?:give\s+me\s+a\s+|write\s+a\s+|make\s+a\s+|propose\s+(?:a|an)\s+)?(?:step[- ]by[- ]step\s+)?plan\b"
    r"|\b(?:step[- ]by[- ]step\s+plan|lên\s+kế\s+hoạch|lập\s+kế\s+hoạch)\b",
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
    if _EXPLICIT_PLAN_RE.search(text) and not _DO_NOW_RE.search(text):
        return "plan"
    if _ACTION_RE.search(text):
        return "build"
    if _PLAN_RE.search(text):
        return "plan"
    if _ARCH_RE.search(text):
        return "architect"
    if text.endswith("?") or _QUESTION_RE.search(text):
        return "ask"
    return "build"
