"""Prompt-cache friendly 3-zone layout and session SHA-256 turn/attachment deduplicator."""
from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass

from rat_core.log_compressor import estimate_tokens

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


def clear_session_fingerprints(session_id: str | None = None) -> None:
    if session_id is None:
        _SESSION_FINGERPRINTS.clear()
    else:
        _SESSION_FINGERPRINTS.pop(session_id, None)


def content_sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", errors="ignore")).hexdigest()[:12]


def deduplicate_attachment_blocks(
    session_id: str,
    expanded_prompt: str,
    *,
    turn_index: int,
    bypass: bool = False,
) -> DedupResult:
    """Replace identical re-sent `--- File: ... ---` blocks in a session with compact back-references."""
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
        if prev is not None and prev.sha256 == digest and orig_toks >= 45:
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


def assemble_cache_stable_prompt(
    *,
    reply_style: str = "",
    state_block: str = "",
    history_block: str = "",
    mode_notice: str = "",
    radar_block: str = "",
    user_prompt: str,
) -> str:
    """Assemble prompt in strict 3-zone prefix-cache-friendly order.

    Zone A (Invariant prefix): reply style rules (byte-identical across all turns & modes).
    Zone B (Append-only session core): stable project ledger + earlier turns.
    Zone C (Volatile tail): active mode directive, dynamic Repo Radar, and current user request.
    """
    zones: list[str] = []
    if reply_style.strip():
        zones.append(f"[REPLY STYLE: {reply_style.strip()}]")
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
