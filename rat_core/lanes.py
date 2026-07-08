"""The lane table: every agent lane rat_core knows, in picker order. Plain data with no imports from rat_core, so the
UI can read it without loading the adapters.

The probed runtimes, the pin aliases, the /model suggestions and the adapter default models are built from it. To add a lane, add it
here and map its name to an adapter class in rat_core/adapters/__init__.py (tests/test_lanes.py checks both).
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Lane:
    name: str
    binary: str
    default_model: str | None = None        # what the lane runs when the session pins no model
    models: tuple[str, ...] = ()            # further /model suggestions after the default
    pickable: bool = True                   # offered in the ^A agent list


LANES: tuple[Lane, ...] = (
    Lane("agy-cheap", "agy", "gemini-4-hydrogen-low", ("claude-sonnet-5-5-low",)),
    Lane("agy-claude", "agy", "claude-sonnet-5-5-medium", ("claude-sonnet-5-5-low",)),
    Lane("agy-gemini", "agy", "gemini-4-carbon-medium", ("gemini-4-hydrogen-low",)),
    Lane("agy-orch", "agy", "gemini-pro-orchestrator-neon"),
    Lane("claude", "claude", None, ("sonnet", "opus", "haiku")),
    Lane("codex", "codex"),
    Lane("ollama", "ollama", None, ("qwen3:4b-instruct", "gemma4:e4b", "qwen3:4b", "qwen2.5:1.5b")),
    Lane("gemini", "gemini", pickable=False),
)

_BY_NAME = {ln.name: ln for ln in LANES}

# Other names a user may pin a lane by (/agent, --agent).
ALIASES: dict[str, str] = {
    "agy": "agy-claude",
    "antigravity": "agy-claude",
    "orch": "agy-orch",
    "orchestrator": "agy-orch",
    "cheap": "agy-cheap",
    "claude_code": "claude",
    "local": "ollama",
}


def lane(name: str) -> Lane:
    """The lane called `name`; KeyError for a name that is not a lane."""
    return _BY_NAME[name]


def canonical(name: str) -> str:
    """The lane name behind `name` or one of its aliases, lowercased; an unknown name comes back as given."""
    key = name.strip().lower()
    return ALIASES.get(key, key)


def quota_pool(agent: str | None, model: str | None = None) -> str | None:
    """Which usage limit a turn draws from: "claude" (Claude Code), "agy-claude" or "agy-gemini" (Antigravity counts
    Claude and Gemini models apart, so the model decides), or None for lanes without one (ollama, codex)."""
    if not agent:
        return None
    name = canonical(agent)
    if name == "claude":
        return "claude"
    if not name.startswith("agy-") or name not in _BY_NAME:
        return None
    eff = (model or "").strip().lower() or (_BY_NAME[name].default_model or "")
    if eff.startswith("claude"):
        return "agy-claude"
    if eff.startswith("gemini"):
        return "agy-gemini"
    return "agy-claude" if name == "agy-claude" else "agy-gemini"


def model_choices(ln: Lane) -> list[str]:
    """/model suggestions for a lane: "default" first, then the lane's default model and the rest, without repeats."""
    out = ["default"]
    for m in (ln.default_model, *ln.models):
        if m and m not in out:
            out.append(m)
    return out
