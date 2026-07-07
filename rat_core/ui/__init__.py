"""Terminal UI for the rat_core shell.

Two surfaces, kept apart on purpose:

- scrollback (append-only, printed once): ``blocks`` and ``events``
- the live dock under the prompt (redrawn every tick): ``dock`` and ``prompter``

``theme`` and ``text`` are shared helpers with no UI state. Everything that used to be
importable from the old single-file ``rat_core.ui`` is re-exported here.
"""
from __future__ import annotations

from rat_core.ui.blocks import format_header, format_tool_line, format_turn_footer
from rat_core.ui.dock import (
    _dock_context_row,
    _dock_quota_row,
    _dock_repo_row,
    _dock_sessions_row,
    _dock_why_row,
    _format_toolbar,
    _git_changes,
    _invalidate_toolbar_cache,
    _keycap,
    set_terminal_title,
)
from rat_core.ui.events import ShellEventView
from rat_core.ui.prompter import PromptAction, TerminalPrompter
from rat_core.ui.text import (
    _clean_markdown,
    _cycle_mode,
    _diff_changed_files,
    _is_inside_project,
    _is_narration,
    _mode_badge,
    _print_color_diff,
    _read_git_branch,
    _short_model_name,
    _short_unverified,
    render_markdown_ansi,
    strip_internal_tags,
)
from rat_core.ui.theme import (
    AGENT_MODES,
    C_ACCENT,
    C_ARCH,
    C_ASK,
    C_BRIGHT,
    C_DANGER,
    C_MUTED,
    C_OK,
    C_RULE,
    C_TEXT,
    C_WARN,
    CYCLE_AGENTS,
    EFFORT_LEVELS,
    MODE_COLORS,
    MODE_ORDER,
    RUNTIME_MODELS,
    SPINNER_FRAMES,
    _fit,
    _format_duration,
    _vis_len,
)

__all__ = [
    "AGENT_MODES", "C_ACCENT", "C_ARCH", "C_ASK", "C_BRIGHT", "C_DANGER", "C_MUTED", "C_OK", "C_RULE",
    "C_TEXT", "C_WARN", "CYCLE_AGENTS", "EFFORT_LEVELS", "MODE_COLORS", "MODE_ORDER", "RUNTIME_MODELS",
    "SPINNER_FRAMES", "PromptAction", "ShellEventView", "TerminalPrompter", "_clean_markdown",
    "_cycle_mode", "_diff_changed_files", "_dock_context_row", "_dock_quota_row", "_dock_repo_row",
    "_dock_sessions_row", "_dock_why_row", "_fit", "_format_duration", "_format_toolbar", "_git_changes",
    "_invalidate_toolbar_cache", "_is_inside_project", "_is_narration", "_keycap", "_mode_badge",
    "_print_color_diff", "_read_git_branch", "_short_model_name", "_short_unverified", "_vis_len",
    "format_header", "format_tool_line", "format_turn_footer", "render_markdown_ansi", "set_terminal_title",
    "strip_internal_tags",
]
