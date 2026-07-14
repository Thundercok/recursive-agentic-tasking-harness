"""Deterministic structural tool-output and log compressor (0 LLM tokens)."""
from __future__ import annotations

from rat.tokens import estimate_tokens  # noqa: F401  (re-exported; importers use it from here)
import re
from dataclasses import dataclass

_ANSI_CSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
_ANSI_OSC_RE = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")
_ANSI_ESC_RE = re.compile(r"\x1b[@-Z\\-_]")

# Lines that indicate errors, failures, stack traces, diffs, or summaries we must ALWAYS keep
_IMPORTANT_LINE_RE = re.compile(
    r"(?:^|\b)(?:"
    r"error(?:\[[^\]]+\])?:|failed|failure|fatal|panic|exception|traceback|assertionerror|"
    r"typeerror|referenceerror|syntaxerror|nameerror|valueerror|runtimeerror|"
    r"FAIL\b|✕|✗|✖|not ok \d+|--- FAIL:|thread '[^']+' panicked|"
    r"Expected:|Received:|AssertionError|at line \d+|File \"[^\"]+\", line \d+|"
    r"TS\d{4}:|error\[E\d{4}\]|^\s*E\s+|^\+\+\+ |^--- |^@@ "
    r")",
    re.IGNORECASE,
)

# Passing test / build chatter lines that are safe to fold into a compact tally
_PASSING_TEST_LINE_RE = re.compile(
    r"^(?:"
    r"\s*(?:PASS|✓|✔|ok \d+|# pass\b|passed\b|test [A-Za-z0-9_:.<>/-]+ \.\.\. ok|--- PASS:|=== RUN\s+)|"
    r"\s*[A-Za-z0-9_./-]+\.py::[A-Za-z0-9_:\[\]-]+\s+PASSED(?:\s+\[\s*\d+%\])?$|"
    r"\s*(?:Compiling|Downloading|Fetching|Updating|Fresh|Checking|added \d+ packages|npm warn|added \d+ packages in)\b"
    r")",
    re.IGNORECASE,
)

_SUMMARY_LINE_RE = re.compile(
    r"(?:"
    r"\b\d+\s+(?:passed|failed|skipped|errors?)\b|"
    r"test result:\s*(?:ok|FAILED)|"
    r"Tests?\s+\d+\s+(?:passed|failed)|"
    r"^(?:FAIL|ok)\s+\S+\s+[0-9.]+s|"
    r"Command failed|exit code \d+|Exited with"
    r")",
    re.IGNORECASE,
)

_SPINNER_ONLY_RE = re.compile(r"^[\s⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏|/\\\-─=█▓▒░#.]+$")

# A line of source code: a statement keyword, an assignment, a lone closing bracket, or a block opener/terminator.
_SOURCE_LINE_RE = re.compile(
    r"^\s*(?:"
    r"(?:def|class|import|from|return|if|elif|else|for|while|try|except|finally|with|raise|async|await|yield|"
    r"pass|break|continue|const|let|var|function|export|fn|pub|impl|func|package|public|private|protected|"
    r"static|switch|case|struct|enum|interface|type)\b|"
    r"@[A-Za-z_]|#include\b|"
    r"[A-Za-z_][\w.\[\]]*(?:\s*:[^=]+)?\s+[-+*/%|&]?=\s|"  # `x = 1`, not logfmt `level=info`
    r"[\]\)\}]+[;,]?$|"
    r".*[{;:]$"
    r")"
)


def _looks_like_source_code(lines: list[str]) -> bool:
    """Mostly source code (a pasted module or file), even if a few lines say `except ValueError` or `raise`."""
    code_lines = [ln for ln in lines if ln.strip()]
    if len(code_lines) < 10:
        return False
    hits = sum(1 for ln in code_lines if _SOURCE_LINE_RE.match(ln))
    return hits >= 0.6 * len(code_lines)


@dataclass(frozen=True)
class LogCompressionResult:
    text: str
    compressed: bool
    original_tokens: int
    compressed_tokens: int
    saved_tokens: int
    note: str
    folded_passing: int = 0
    collapsed_repeats: int = 0
    omitted_lines: int = 0




def strip_ansi_and_progress(raw: str) -> str:
    """Remove ANSI escape codes and collapse carriage-return spinner overwrites."""
    cleaned = _ANSI_OSC_RE.sub("", raw)
    cleaned = _ANSI_CSI_RE.sub("", cleaned)
    cleaned = _ANSI_ESC_RE.sub("", cleaned)
    out_lines: list[str] = []
    # split("\n"), not splitlines(): splitlines() also splits on "\r", so a progress bar's overwrites each became
    # a line of their own and were never collapsed to the last one.
    for raw_line in cleaned.replace("\r\n", "\n").split("\n"):
        if "\r" in raw_line:
            parts = [p for p in raw_line.split("\r") if p.strip()]
            raw_line = parts[-1] if parts else ""
        if _SPINNER_ONLY_RE.match(raw_line) and len(raw_line.strip()) <= 60:
            continue
        out_lines.append(raw_line.rstrip())
    return "\n".join(out_lines)


def looks_like_log_or_tool_output(text: str) -> bool:
    """Heuristic check for whether freeform text or an attachment is a verbose log/tool dump."""
    if len(text) < 1200:
        return False
    lines = text.splitlines()
    if len(lines) < 24:
        # Very long minified JSON / lockfile line
        return max((len(ln) for ln in lines), default=0) > 600
    signals = 0
    for ln in lines[:120]:
        if _PASSING_TEST_LINE_RE.search(ln) or _IMPORTANT_LINE_RE.search(ln) or _SUMMARY_LINE_RE.search(ln):
            signals += 1
        elif "\x1b[" in ln or re.match(r"^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}", ln):
            signals += 1
    return signals >= 4 and not _looks_like_source_code(lines)


# (?!\w), not \b: after "%" a \b needs a word character next, so "progress 5%" lines never collapsed.
_UNIT_NUM_RE = r"\b\d+(?:\.\d+)?(?:ms|s|MB|KB|%)(?!\w)"


def _collapse_consecutive_repeats(lines: list[str]) -> tuple[list[str], int]:
    out: list[str] = []
    collapsed = 0
    i = 0
    n = len(lines)
    while i < n:
        cur = lines[i]
        norm = re.sub(_UNIT_NUM_RE, "<N>", cur.strip())
        run_len = 1
        while i + run_len < n:
            nxt_norm = re.sub(_UNIT_NUM_RE, "<N>", lines[i + run_len].strip())
            if nxt_norm == norm and cur.strip():
                run_len += 1
            else:
                break
        if run_len >= 3:
            out.append(f"{lines[i + run_len - 1]}  [×{run_len}]")  # the last of a run is the latest progress
            collapsed += run_len - 1
        else:
            for k in range(run_len):
                out.append(lines[i + k])
        i += run_len
    return out, collapsed


_LONG_LINE_CAP = 200


def _fit_char_cap(lines: list[str], max_chars: int, label: str) -> tuple[str, int]:
    """Fit `lines` under `max_chars`: shorten long context lines, then drop context lines (nearest the middle
    last kept), always keeping error/summary lines. Returns `(text, context_lines_dropped)`."""
    important = [bool(_IMPORTANT_LINE_RE.search(ln) or _SUMMARY_LINE_RE.search(ln)) for ln in lines]
    lines = [
        ln if imp or len(ln) <= _LONG_LINE_CAP else ln[:_LONG_LINE_CAP] + " …"
        for ln, imp in zip(lines, important)
    ]
    text = "\n".join(lines).strip()
    if len(text) <= max_chars:
        return text, 0

    keep = {i for i, imp in enumerate(important) if imp}
    marker_room = 70 * (len(keep) + 2)
    budget = max_chars - marker_room - sum(len(lines[i]) + 1 for i in keep)
    lo, hi = 0, len(lines) - 1
    from_head = True
    while lo <= hi and budget > 0:
        i = lo if from_head else hi
        if i not in keep:
            if len(lines[i]) + 1 > budget:
                break
            keep.add(i)
            budget -= len(lines[i]) + 1
        if from_head:
            lo += 1
        else:
            hi -= 1
        from_head = not from_head

    out: list[str] = []
    gap = dropped = 0
    for i, ln in enumerate(lines):
        if i in keep:
            if gap:
                out.append(f"... [omitted {gap} lines — use /raw to inspect full {label}] ...")
                gap = 0
            out.append(ln)
        else:
            gap += 1
            dropped += 1
    if gap:
        out.append(f"... [omitted {gap} lines — use /raw to inspect full {label}] ...")
    return "\n".join(out).strip(), dropped


def compress_tool_output(
    raw_text: str,
    *,
    max_lines: int = 85,
    max_chars: int = 6000,
    min_chars_to_compress: int = 900,
    label: str = "output",
) -> LogCompressionResult:
    """Deterministically compress verbose logs/test outputs while preserving failures and diffs."""
    if not raw_text:
        return LogCompressionResult("", False, 0, 0, 0, "")

    orig_tokens = estimate_tokens(raw_text)
    if len(raw_text) < min_chars_to_compress and "\x1b[" not in raw_text:
        return LogCompressionResult(raw_text, False, orig_tokens, orig_tokens, 0, "")

    cleaned = strip_ansi_and_progress(raw_text)
    lines = cleaned.splitlines()

    # Handle minified huge single-line JSON/blobs cleanly
    if len(lines) <= 6 and len(cleaned) > max_chars:
        head = cleaned[: max_chars // 2]
        tail = cleaned[-(max_chars // 3) :]
        omitted_chars = len(cleaned) - len(head) - len(tail)
        compact = f"{head}\n... [omitted {omitted_chars:,} chars of {label} — resend with /raw for full blob] ...\n{tail}"
        comp_tokens = estimate_tokens(compact)
        saved = max(0, orig_tokens - comp_tokens)
        return LogCompressionResult(
            compact,
            saved > 0,
            orig_tokens,
            comp_tokens,
            saved,
            f"trimmed huge blob ({omitted_chars:,} chars omitted)",
        )

    # Step 1: Collapse consecutive repeated lines
    deduped_lines, collapsed_repeats = _collapse_consecutive_repeats(lines)

    # Step 2: Fold passing test & build chatter while keeping failures + surrounding context
    folded_passing = 0
    important_indices: set[int] = set()
    for idx, ln in enumerate(deduped_lines):
        if _IMPORTANT_LINE_RE.search(ln) or _SUMMARY_LINE_RE.search(ln):
            for near in range(max(0, idx - 2), min(len(deduped_lines), idx + 5)):
                important_indices.add(near)

    filtered: list[str] = []
    pass_run = 0

    def _flush_pass_run() -> None:
        nonlocal pass_run, folded_passing
        if pass_run >= 4:
            filtered.append(f"... [{pass_run} passing/chatter lines folded] ...")
            folded_passing += pass_run
        elif pass_run > 0:
            # Put back short runs verbatim (not worth folding)
            for back_i in range(pass_run, 0, -1):
                filtered.append(deduped_lines[cur_idx - back_i])
        pass_run = 0

    cur_idx = 0
    for cur_idx, ln in enumerate(deduped_lines):
        if cur_idx not in important_indices and _PASSING_TEST_LINE_RE.search(ln):
            pass_run += 1
            continue
        if pass_run > 0:
            _flush_pass_run()
        filtered.append(ln)
    cur_idx = len(deduped_lines)
    if pass_run > 0:
        _flush_pass_run()

    # Step 3: If still longer than max_lines, keep head + all error/summary windows + tail
    omitted_lines = 0
    if len(filtered) > max_lines:
        keep_idx: set[int] = set()
        head_n = min(14, max_lines // 5)
        tail_n = min(24, max_lines // 3)
        for i in range(head_n):
            keep_idx.add(i)
        for i in range(max(0, len(filtered) - tail_n), len(filtered)):
            keep_idx.add(i)
        for i, ln in enumerate(filtered):
            if _IMPORTANT_LINE_RE.search(ln) or _SUMMARY_LINE_RE.search(ln):
                for near in range(max(0, i - 2), min(len(filtered), i + 5)):
                    keep_idx.add(near)

        # Enforce hard line ceiling by priority: head/tail first, then the error
        # lines themselves, then surrounding context. Never let early failures
        # lose their slot to later context.
        if len(keep_idx) > max_lines:
            head_tail = {i for i in keep_idx if i < head_n or i >= len(filtered) - tail_n}
            error_lines = {
                i
                for i, ln in enumerate(filtered)
                if _IMPORTANT_LINE_RE.search(ln) or _SUMMARY_LINE_RE.search(ln)
            }
            chosen: set[int] = set()
            for group in (head_tail, error_lines, keep_idx):
                for i in sorted(group):
                    if len(chosen) >= max_lines:
                        break
                    chosen.add(i)
            keep_idx = chosen

        framed: list[str] = []
        gap = 0
        for i, ln in enumerate(filtered):
            if i in keep_idx:
                if gap > 0:
                    framed.append(f"... [omitted {gap} lines — use /raw to inspect full {label}] ...")
                    omitted_lines += gap
                    gap = 0
                framed.append(ln)
            else:
                gap += 1
        if gap > 0:
            framed.append(f"... [omitted {gap} lines — use /raw to inspect full {label}] ...")
            omitted_lines += gap
        filtered = framed

    compact = "\n".join(filtered).strip()
    if len(compact) > max_chars:
        # Long lines: a plain head/tail character cut would drop failures in the middle. Shorten and then drop
        # context lines first, keeping every error/summary line.
        compact, dropped = _fit_char_cap(filtered, max_chars, label)
        omitted_lines += dropped
    if len(compact) > max_chars:
        head = compact[: max_chars // 2].rstrip()
        tail = compact[-(max_chars // 2 - 120) :].lstrip()
        omitted_chars = max(0, len(compact) - len(head) - len(tail))
        compact = f"{head}\n... [omitted {omitted_chars:,} chars] ...\n{tail}"

    comp_tokens = estimate_tokens(compact)
    saved = max(0, orig_tokens - comp_tokens)
    if saved <= 12:
        return LogCompressionResult(raw_text, False, orig_tokens, orig_tokens, 0, "")

    notes: list[str] = []
    if folded_passing:
        notes.append(f"{folded_passing} passing lines folded")
    if collapsed_repeats:
        notes.append(f"{collapsed_repeats} repeats collapsed")
    if omitted_lines:
        notes.append(f"{omitted_lines} middle lines omitted")
    if not notes:
        notes.append("ANSI & whitespace trimmed")

    return LogCompressionResult(
        text=compact,
        compressed=True,
        original_tokens=orig_tokens,
        compressed_tokens=comp_tokens,
        saved_tokens=saved,
        note=", ".join(notes),
        folded_passing=folded_passing,
        collapsed_repeats=collapsed_repeats,
        omitted_lines=omitted_lines,
    )
