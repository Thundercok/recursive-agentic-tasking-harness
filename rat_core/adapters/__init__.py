"""Adapter registry for multi-agent composition."""
from __future__ import annotations

from rat_core.adapters.agy import AgyAdapter
from rat_core.adapters.base import AgentAdapter, AgentResult, Budget
from rat_core.adapters.claude_code import ClaudeCodeAdapter
from rat_core.adapters.codex import CodexAdapter
from rat_core.adapters.gemini import GeminiAdapter
from rat_core.adapters.ollama import OllamaAdapter

DEFAULT_AGY_CLAUDE_MODEL = "claude-sonnet-5-5-medium"
DEFAULT_AGY_GEMINI_MODEL = "gemini-4-carbon-medium"
DEFAULT_AGY_CHEAP_MODEL = "gemini-4-hydrogen-low"
DEFAULT_AGY_CHEAP_CLAUDE_MODEL = "claude-sonnet-5-5-low"

ADAPTER_ALIASES: dict[str, type[AgentAdapter]] = {
    "agy": AgyAdapter,
    "agy-claude": AgyAdapter,
    "agy-gemini": AgyAdapter,
    "agy-cheap": AgyAdapter,
    "antigravity": AgyAdapter,
    "claude": ClaudeCodeAdapter,
    "claude_code": ClaudeCodeAdapter,
    "gemini": GeminiAdapter,
    "ollama": OllamaAdapter,
    "local": OllamaAdapter,
    "codex": CodexAdapter,
}


def get_adapter(
    name: str,
    model: str | None = None,
    conversation_id: str | None = None,
) -> AgentAdapter:
    key = name.strip().lower()
    if key == "agy-claude":
        return AgyAdapter(
            model=model or DEFAULT_AGY_CLAUDE_MODEL,
            name_override="agy-claude",
            conversation_id=conversation_id,
        )
    if key == "agy-gemini":
        return AgyAdapter(
            model=model or DEFAULT_AGY_GEMINI_MODEL,
            name_override="agy-gemini",
            conversation_id=conversation_id,
        )
    if key == "agy-cheap":
        return AgyAdapter(
            model=model or DEFAULT_AGY_CHEAP_MODEL,
            name_override="agy-cheap",
            conversation_id=conversation_id,
        )
    cls = ADAPTER_ALIASES.get(key)
    if cls is None:
        known = ", ".join(sorted({"agy-claude", "agy-gemini", "agy-cheap", "claude", "gemini", "ollama", "codex"}))
        raise ValueError(f"Unknown agent `{name}`. Known agents: {known}")
    if cls is AgyAdapter:
        return AgyAdapter(model=model, conversation_id=conversation_id)
    if model is not None:
        if cls is OllamaAdapter:
            return OllamaAdapter(model=model)
        if cls in (ClaudeCodeAdapter, GeminiAdapter):
            return cls(model=model)  # type: ignore[call-arg]
    return cls()


__all__ = [
    "ADAPTER_ALIASES",
    "AgentAdapter",
    "AgentResult",
    "AgyAdapter",
    "Budget",
    "ClaudeCodeAdapter",
    "CodexAdapter",
    "GeminiAdapter",
    "OllamaAdapter",
    "get_adapter",
]
