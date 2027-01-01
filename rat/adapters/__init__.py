"""Adapter registry for multi-agent composition."""
from __future__ import annotations

from rat.adapters.agy import AgyAdapter
from rat.adapters.base import AgentAdapter, AgentResult, Budget
from rat.adapters.claude_code import ClaudeCodeAdapter
from rat.adapters.codex import CodexAdapter
from rat.adapters.gemini import GeminiAdapter
from rat.adapters.ollama import OllamaAdapter
from rat.lanes import LANES, lane

DEFAULT_AGY_CLAUDE_MODEL = lane("agy-claude").default_model
DEFAULT_AGY_GEMINI_MODEL = lane("agy-gemini").default_model
DEFAULT_AGY_ORCH_MODEL = lane("agy-orch").default_model
DEFAULT_AGY_CHEAP_MODEL = lane("agy-cheap").default_model
DEFAULT_CLAUDE_MODEL = lane("claude").default_model   # Opus is opt-in: the CLI default would be Opus
DEFAULT_AGY_CHEAP_CLAUDE_MODEL = lane("agy-cheap").models[0]

ADAPTER_ALIASES: dict[str, type[AgentAdapter]] = {
    "agy": AgyAdapter,
    "agy-claude": AgyAdapter,
    "agy-gemini": AgyAdapter,
    "agy-orch": AgyAdapter,
    "orchestrator": AgyAdapter,
    "orch": AgyAdapter,
    "agy-cheap": AgyAdapter,
    "cheap": AgyAdapter,
    "antigravity": AgyAdapter,
    "claude": ClaudeCodeAdapter,
    "claude_code": ClaudeCodeAdapter,
    "gemini": GeminiAdapter,
    "ollama": OllamaAdapter,
    "local": OllamaAdapter,
    "codex": CodexAdapter,
}


def adapter_class(name: str) -> type[AgentAdapter]:
    """The adapter class behind a lane name or alias, for asking what a lane can do without starting it."""
    cls = ADAPTER_ALIASES.get(name.strip().lower())
    if cls is None:
        raise ValueError(f"Unknown agent `{name}`.")
    return cls


def get_adapter(
    name: str,
    model: str | None = None,
    conversation_id: str | None = None,
    effort: str | None = None,
    mode: str = "build",
) -> AgentAdapter:
    key = name.strip().lower()
    if key == "agy-claude":
        return AgyAdapter(
            model=model or DEFAULT_AGY_CLAUDE_MODEL,
            effort=effort,
            mode=mode,
            name_override="agy-claude",
            conversation_id=conversation_id,
        )
    if key == "agy-gemini":
        return AgyAdapter(
            model=model or DEFAULT_AGY_GEMINI_MODEL,
            effort=effort,
            mode=mode,
            name_override="agy-gemini",
            conversation_id=conversation_id,
        )
    if key in ("agy-orch", "orchestrator", "orch"):
        return AgyAdapter(
            model=model or DEFAULT_AGY_ORCH_MODEL,
            effort=effort,
            mode=mode,
            name_override="agy-orch",
            conversation_id=conversation_id,
        )
    if key in ("agy-cheap", "cheap"):
        return AgyAdapter(
            model=model or DEFAULT_AGY_CHEAP_MODEL,
            effort=effort,
            mode=mode,
            name_override="agy-cheap",
            conversation_id=conversation_id,
        )
    cls = ADAPTER_ALIASES.get(key)
    if cls is None:
        known = ", ".join(ln.name for ln in LANES)
        raise ValueError(f"Unknown agent `{name}`. Known agents: {known}")
    if cls is AgyAdapter:
        return AgyAdapter(model=model, effort=effort, mode=mode, conversation_id=conversation_id)
    if cls is ClaudeCodeAdapter:
        return ClaudeCodeAdapter(model=model if model and model != "default" else DEFAULT_CLAUDE_MODEL, effort=effort, mode=mode, conversation_id=conversation_id)
    if cls is GeminiAdapter:
        # Read-only modes must not auto-approve edits; headless Gemini then leaves out the tools that need a yes.
        approval = "default" if (mode or "").strip().lower() in ("plan", "ask", "architect") else "auto_edit"
        return GeminiAdapter(model=model, approval_mode=approval)
    if cls is OllamaAdapter:
        return OllamaAdapter(model=model, mode=mode) if model is not None else OllamaAdapter(mode=mode)
    if cls is CodexAdapter:
        return CodexAdapter(model=model, effort=effort, mode=mode, conversation_id=conversation_id)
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
    "adapter_class",
    "get_adapter",
]
