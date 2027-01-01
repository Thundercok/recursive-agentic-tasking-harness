"""Prompt-cache friendly 3-zone layout and session SHA-256 turn/attachment deduplicator."""
from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from pathlib import Path

from rat.jsonio import atomic_write_json, read_json_dict
from rat.log_compressor import estimate_tokens

PROJECT_INSTRUCTION_FILES: tuple[str, ...] = (
    "RAT.md",
    ".rat/instructions.md",
    "Agent-P.md",                  # names used while the product was called Agent-P
    "AGENT_P.md",
    ".agent-p/instructions.md",
    "AGENTS.md",
)

_ATTACH_BLOCK_RE = re.compile(
    r"(--- File: (?P<header>[^\n]+) ---\n(?P<body>[\s\S]*?))(?=\n\n--- File: |\Z)"
)


@dataclass(frozen=True)
class FingerprintEntry:
    sha256: str
    turn_index: int
    tokens: int
    label: str


@dataclass(frozen=True)
class DedupResult:
    text: str
    saved_tokens: int
    deduped_labels: tuple[str, ...]


# Process-local session fingerprint registry: session_key -> { target_key -> FingerprintEntry }
_SESSION_FINGERPRINTS: dict[str, dict[str, FingerprintEntry]] = {}
# Process-local resumed-conversation context hashes: conv_key -> {"state": sha, "instructions": sha}
_RESUMED_CONTEXT_HASHES: dict[str, dict[str, str]] = {}
# Process-local resumed-conversation radar targets: conv_key -> {(rel_path_lower, symbol_lower), ...}
_RESUMED_RADAR_TARGETS: dict[str, set[tuple[str, str]]] = {}


def clear_session_fingerprints(session_id: str | None = None) -> None:
    if session_id is None:
        _SESSION_FINGERPRINTS.clear()
        _RESUMED_CONTEXT_HASHES.clear()
        _RESUMED_RADAR_TARGETS.clear()
    else:
        _SESSION_FINGERPRINTS.pop(session_id, None)
        prefix = f"{session_id}:"
        for k in [k for k in _RESUMED_CONTEXT_HASHES if k.startswith(prefix)]:
            _RESUMED_CONTEXT_HASHES.pop(k, None)
        for k in [k for k in _RESUMED_RADAR_TARGETS if k.startswith(prefix)]:
            _RESUMED_RADAR_TARGETS.pop(k, None)


def _dedup_path(state_dir: Path, conv_key: str) -> Path:
    return state_dir / "cache_dedup" / f"{hashlib.sha256(conv_key.encode('utf-8')).hexdigest()[:16]}.json"


def _update_dedup_file(path: Path, changes: dict) -> None:
    try:
        atomic_write_json(path, read_json_dict(path) | changes)
    except OSError:
        pass  # not remembered: the next turn sends the blocks again


def _radar_pairs(raw: object) -> set[tuple[str, str]]:
    rows = raw if isinstance(raw, list) else []
    return {(str(row[0]), str(row[1])) for row in rows if isinstance(row, list) and len(row) == 2}


# With `state_dir`, the functions below keep what a conversation was sent in a file, because every shell turn runs in
# its own process (`rat.turn_host`). The file alone decides then: another process may have sent something newer.

def filter_unchanged_resumed_context(
    conv_key: str,
    *,
    state_block: str = "",
    project_instructions: str = "",
    bypass: bool = False,
    state_dir: Path | None = None,
) -> tuple[str, str, int]:
    """Omit state_block and project_instructions on resumed threads when unchanged since last send."""
    if bypass or not conv_key:
        return state_block, project_instructions, 0
    if state_dir is not None:
        seen = read_json_dict(_dedup_path(state_dir, conv_key))
    else:
        seen = _RESUMED_CONTEXT_HASHES.get(conv_key, {})
    saved = 0

    eff_state = state_block
    if state_block.strip():
        if seen.get("state") == content_sha256(state_block.strip()):
            saved += estimate_tokens(state_block.strip())
            eff_state = ""

    eff_inst = project_instructions
    if project_instructions.strip():
        if seen.get("instructions") == content_sha256(project_instructions.strip()):
            saved += estimate_tokens(project_instructions.strip())
            eff_inst = ""

    return eff_state, eff_inst, saved


def record_resumed_context(
    conv_key: str,
    *,
    state_block: str = "",
    project_instructions: str = "",
    state_dir: Path | None = None,
) -> None:
    """Record hashes of state_block and project_instructions sent on `conv_key`."""
    if not conv_key:
        return
    sent: dict[str, str] = {}
    if state_block.strip():
        sent["state"] = content_sha256(state_block.strip())
    if project_instructions.strip():
        sent["instructions"] = content_sha256(project_instructions.strip())
    if not sent:
        return
    if state_dir is not None:
        _update_dedup_file(_dedup_path(state_dir, conv_key), sent)
    else:
        _RESUMED_CONTEXT_HASHES.setdefault(conv_key, {}).update(sent)


def get_seen_radar_targets(conv_key: str, *, state_dir: Path | None = None) -> frozenset[tuple[str, str]]:
    """Return `(rel_path_lower, symbol_lower)` radar targets already injected on `conv_key`."""
    if not conv_key:
        return frozenset()
    if state_dir is not None:
        return frozenset(_radar_pairs(read_json_dict(_dedup_path(state_dir, conv_key)).get("radar")))
    return frozenset(_RESUMED_RADAR_TARGETS.get(conv_key, ()))


def record_radar_targets(conv_key: str, targets: list[object], *, state_dir: Path | None = None) -> None:
    """Remember radar targets injected on `conv_key` so resumed turns skip duplicates."""
    if not conv_key or not targets:
        return
    if state_dir is not None:
        seen = set(get_seen_radar_targets(conv_key, state_dir=state_dir))
    else:
        seen = _RESUMED_RADAR_TARGETS.setdefault(conv_key, set())
    for h in targets:
        rel = str(getattr(h, "rel_path", "") or "").strip().lower()
        sym = str(getattr(h, "symbol", "") or "").strip().lower()
        if rel:
            seen.add((rel, sym))
    if state_dir is not None:
        _update_dedup_file(_dedup_path(state_dir, conv_key), {"radar": sorted(map(list, seen))})


def content_sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", errors="ignore")).hexdigest()[:12]


def deduplicate_attachment_blocks(
    session_id: str,
    expanded_prompt: str,
    *,
    turn_index: int,
    bypass: bool = False,
    max_turn_gap: int | None = None,
) -> DedupResult:
    """Replace identical re-sent `--- File: ... ---` blocks in a session with compact back-references.

    `max_turn_gap`: only back-reference a copy sent at most this many turns ago (the recent-turn window the
    prompt is rebuilt from); an older copy is out of the model's view, so the block is resent and becomes the
    new reference point.
    """
    if bypass or "--- File: " not in expanded_prompt:
        return DedupResult(expanded_prompt, 0, ())

    registry = _SESSION_FINGERPRINTS.setdefault(session_id, {})
    saved_tokens = 0
    deduped: list[str] = []

    def _replace(match: re.Match[str]) -> str:
        nonlocal saved_tokens
        header = match.group("header").strip()
        body = match.group("body")
        target_key = header.split(" (", 1)[0].strip()
        digest = content_sha256(body)
        orig_toks = estimate_tokens(match.group(0))

        prev = registry.get(target_key)
        in_view = prev is not None and (max_turn_gap is None or turn_index - prev.turn_index <= max_turn_gap)
        if prev is not None and in_view and prev.sha256 == digest and orig_toks >= 45:
            ref = (
                f"--- File: {header} ---\n"
                f"[unchanged since turn #{prev.turn_index} · sha:{digest} · ~{prev.tokens} tok omitted; use /raw to resend full]"
            )
            ref_toks = estimate_tokens(ref)
            delta = max(0, orig_toks - ref_toks)
            if delta > 0:
                saved_tokens += delta
                deduped.append(target_key)
                return ref

        registry[target_key] = FingerprintEntry(
            sha256=digest,
            turn_index=turn_index,
            tokens=orig_toks,
            label=target_key,
        )
        return match.group(0)

    out = _ATTACH_BLOCK_RE.sub(_replace, expanded_prompt)
    return DedupResult(out, saved_tokens, tuple(deduped))


def deduplicate_history_turns(turns: list[tuple[str, str, str]]) -> tuple[list[tuple[str, str, str]], int]:
    """Collapse repeated identical file blocks or repeated user prompts across earlier turns.

    Each turn item is `(agent, prompt, response)`.
    """
    seen_hashes: dict[str, int] = {}
    out: list[tuple[str, str, str]] = []
    saved_tokens = 0

    for idx, (agent, prompt, response) in enumerate(turns, start=1):
        p_clean = prompt.strip()
        if len(p_clean) > 220:
            h = content_sha256(p_clean)
            if h in seen_hashes:
                prev_turn = seen_hashes[h]
                short_p = f"{p_clean.splitlines()[0][:120]} [repeat of turn #{prev_turn} · sha:{h}]"
                saved_tokens += max(0, estimate_tokens(p_clean) - estimate_tokens(short_p))
                p_clean = short_p
            else:
                seen_hashes[h] = idx
        out.append((agent, p_clean, response))

    return out, saved_tokens


def load_project_instructions(workdir: Path, max_chars: int = 2400) -> str:
    """Load the project's instruction file (`RAT.md`, `.rat/instructions.md`, the Agent-P names, `AGENTS.md`).

    Returns an empty string when none exists so repos without instruction files send zero extra tokens.
    """
    for rel in PROJECT_INSTRUCTION_FILES:
        cand = workdir / rel
        try:
            if cand.is_file():
                text = cand.read_text(encoding="utf-8", errors="replace").strip()
                if text:
                    if len(text) > max_chars:
                        text = text[:max_chars].rstrip() + "\n... [truncated]"
                    return f"[PROJECT INSTRUCTIONS ({cand.name})]\n{text}\n[/PROJECT INSTRUCTIONS]"
        except OSError:
            continue
    return ""


GLOBAL_INSTRUCTIONS_FILE = Path(".rat") / "instructions.md"


def load_global_instructions(home: Path | None = None, max_chars: int = 1200) -> str:
    """Load `~/.rat/instructions.md`, the standing instructions for every project. Empty when the file is absent."""
    try:
        cand = (home or Path.home()) / GLOBAL_INSTRUCTIONS_FILE
        text = cand.read_text(encoding="utf-8", errors="replace").strip() if cand.is_file() else ""
    except (OSError, RuntimeError):
        return ""
    if not text:
        return ""
    if len(text) > max_chars:
        text = text[:max_chars].rstrip() + "\n... [truncated]"
    return f"[GLOBAL INSTRUCTIONS (~/.rat/instructions.md)]\n{text}\n[/GLOBAL INSTRUCTIONS]"


# Zone A, only with RAT_PTR=1: fixed bytes (no timestamps), so the cached prefix stays the same turn after turn.
POINTER_TOOLS_HINT = (
    'Lines like [ptr://... · kind · N tok · "summary"] are pointers, not content. Before you claim anything about '
    "what a pointer holds, read it with `python -m rat.ptr deref <ptr>` (ranges: #L10-40), `peek <ptr>`, "
    "`grep <ptr> <pattern>`, or `ask <ptr> \"<question>\"`. Save a large output with "
    "`python -m rat.ptr put --kind log --title \"...\" < file` and cite the pointer it prints."
)


def _pointer_hint() -> str:
    from rat.ptr.settings import enabled

    return POINTER_TOOLS_HINT if enabled() else ""


def assemble_cache_stable_prompt(
    *,
    reply_style: str = "",
    project_instructions: str = "",
    state_block: str = "",
    history_block: str = "",
    mode_notice: str = "",
    radar_block: str = "",
    user_prompt: str,
) -> str:
    """Assemble prompt in strict 3-zone prefix-cache-friendly order.

    Zone A (Invariant prefix): reply style rules + project instructions (+ POINTER_TOOLS_HINT with RAT_PTR=1),
    byte-identical across all turns & modes.
    Zone B (Append-only session core): stable project ledger + earlier turns.
    Zone C (Volatile tail): active mode directive, dynamic Repo Radar, and current user request.
    """
    zones: list[str] = []
    if reply_style.strip():
        zones.append(f"[REPLY STYLE: {reply_style.strip()}]")
    if project_instructions.strip():
        zones.append(project_instructions.strip())
    if hint := _pointer_hint():
        zones.append(hint)
    if state_block.strip():
        zones.append(state_block.strip())
    if history_block.strip():
        zones.append(history_block.strip())

    tail_parts: list[str] = []
    if mode_notice.strip():
        tail_parts.append(mode_notice.strip())
    if radar_block.strip():
        tail_parts.append(radar_block.strip())
    tail_parts.append(f"Current user request:\n{user_prompt}" if zones else user_prompt)
    zones.append("\n\n".join(tail_parts))
    return "\n\n".join(zones)
