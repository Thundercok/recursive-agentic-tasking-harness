"""Token diet surgical slicing: @file/#symbol attachments and Python AST outlines."""
from __future__ import annotations

import ast
import ntpath
import os
import posixpath
import re
from dataclasses import dataclass
from pathlib import Path
from rat.config import default_state_dir, env_first
from rat.log_compressor import compress_tool_output, estimate_tokens, looks_like_log_or_tool_output
from rat.multilang_slicer import (
    MULTILANG_EXTS,
    detect_language,
    extract_multilang_symbol,
    multilang_code_outline,
)

_AT_FILE_RE = re.compile(r"(?:^|[\s(\[{<\"'`])@((?:\\ |\S)+)")  # "\ " is a space in a name
_ABS_PATH_RE = re.compile(r"(?:^|\s)(/(?:Users|tmp|var|opt|private)(?:\\ |[^\s'\"])+)")
# An absolute path on any OS: POSIX "/…" or "~/…", a Windows drive "C:\…" or "C:/…", or a UNC "\\server\share\…".
_ABS_LINE_RE = re.compile(r"^(?:/|~[/\\]|[A-Za-z]:[/\\]|\\\\[^\\/\s]+[\\/])")
_ANY_ABS_RE = re.compile(r"(?:^|[\s(<\"'`])((?:/|~/|[A-Za-z]:[/\\])(?:\\ |[^\s'\"`<>])+)")
_ATTACHMENT_DIRS = ("attachments", "images")  # where the Desk and the CLI keep attached files, in rat's state folder


def _is_absolute_path_text(line: str) -> bool:
    """Whether a line reads as one absolute path, on any OS (it need not exist here)."""
    return bool(_ABS_LINE_RE.match(line))


def _norm(path: str, windows: bool) -> str:
    if windows:
        return ntpath.normcase(ntpath.normpath(path))
    return posixpath.normpath(path)


def _under_any(path: str, roots: list[str], *, windows: bool = False) -> bool:
    """`path` sits inside one of `roots`, compared as text after normalising (`..` folded, case and slashes on Windows)."""
    p = _norm(path, windows)
    sep = "\\" if windows else "/"
    return any(p.startswith(r.rstrip(sep) + sep) for r in (_norm(r, windows) for r in roots))


def _attachment_line_paths(prompt: str) -> list[str]:
    """Whole lines that name a file in rat's attachments/ or images/ folder. The Desk sends each attached file this
    way; a line keeps a name with spaces or any letters whole, which the inline path match below can't."""
    texts = [line.strip().strip("'\"`") for line in prompt.splitlines()]
    # Also a path inside a sentence ("see /home/me/.local/state/rat/attachments/x.md please"), with "\ " for a space.
    texts += [m.group(1).replace("\\ ", " ").rstrip(".,;:!?)]}>'\"`") for m in _ANY_ABS_RE.finditer(prompt)]
    texts = [t for t in texts if t and _is_absolute_path_text(t)]
    if not texts:
        return []
    state = default_state_dir()
    roots = [str(base / d) for base in dict.fromkeys((state, state.resolve())) for d in _ATTACHMENT_DIRS]
    windows = os.name == "nt"
    out: list[str] = []
    for text in texts:
        p = Path(text).expanduser()
        if p.is_absolute() and str(p) not in out and _under_any(str(p), roots, windows=windows) \
                and _under_any(str(p.resolve()), roots, windows=windows) and p.is_file():
            out.append(str(p))
    return out


_SLICE_RE = re.compile(r"^(.+?):(\d+)(?:-(\d+))?$")
_SYM_RE = re.compile(r"^(.+?)#([A-Za-z_][A-Za-z0-9_.]*)$")
_IDENT_RE = re.compile(r"(?<![A-Za-z0-9_])[A-Za-z_][A-Za-z0-9_]{2,}(?![A-Za-z0-9_])")
_ASCII_TOKEN_RE = re.compile(r"(?<![A-Za-z0-9_])[A-Za-z_][A-Za-z0-9_./-]{2,}(?![A-Za-z0-9_])")
_BACKTICK_RE = re.compile(r"`([A-Za-z0-9_./:-]{2,})`")
_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
_DOCUMENT_EXTS = {".doc", ".docx", ".pdf", ".xlsx", ".xls", ".odt", ".rtf"}
_CODE_EXTS = {".py", ".ts", ".tsx", ".js", ".jsx", ".rs", ".go"}
_STOPWORDS: frozenset[str] = frozenset({
    "the", "and", "for", "that", "this", "with", "from", "have", "has", "had",
    "what", "when", "where", "which", "who", "why", "how", "will", "would",
    "should", "could", "can", "may", "might", "must", "make", "made", "does",
    "did", "done", "doing", "best", "better", "good", "bad", "worse", "worst",
    "more", "most", "less", "least", "some", "any", "all", "both", "each",
    "other", "another", "such", "only", "own", "same", "than", "too", "very",
    "just", "now", "then", "here", "there", "into", "onto", "upon", "over",
    "under", "again", "further", "once", "about", "above", "below", "between",
    "through", "during", "before", "after", "still", "also", "even", "well",
    "back", "way", "want", "need", "like", "know", "think", "look", "see",
    "use", "used", "using", "work", "works", "working", "try", "trying",
    "let", "lets", "please", "pls", "idk", "imo", "tbh", "yeah", "yes",
    "nope", "nah", "okay", "sure", "fine", "right", "wrong", "fix", "check",
    "run", "test", "tests", "code", "file", "files", "func", "function",
    "functions", "class", "classes", "method", "methods", "module", "repo",
    "project", "thing", "things", "stuff", "something", "anything",
    "everything", "nothing", "issue", "bug", "error", "change", "changes",
    "update", "add", "remove", "delete", "create", "build", "keep", "stop",
    "start", "help", "next", "last", "first",
    "lam", "cho", "cua", "nay", "nhu", "nao", "anh", "xem", "sua", "chay",
    "thu", "giup", "luon", "khong", "duoc", "vao", "len", "xuong", "mot",
    "hai", "cac", "nhung", "trong", "ngoai", "hon", "nhat", "het", "xong",
    "tiep", "lai", "nua", "sao", "vay", "roi", "viec", "cai", "con", "phan",
    "ben",
})


@dataclass(frozen=True)
class SurgicalAttachmentResult:
    expanded_prompt: str
    attached: list[tuple[Path, int, bool]]
    tokens_saved: int
    log_tokens_saved: int = 0
    events: tuple[dict, ...] = ()


def is_diet_bypassed(state: object | None = None, *, bypass_turn: bool = False) -> bool:
    """Return True if automatic token-saving optimizations should be bypassed."""
    if bypass_turn:
        return True
    if (env_first("RAT_NO_DIET", "WAKEUP_NO_DIET") or "").strip().lower() in ("1", "true", "yes"):
        return True
    if state is not None and bool(getattr(state, "diet_paused", False)):
        return True
    return False


@dataclass(frozen=True)
class CandidateTarget:
    rel_path: str
    symbol: str
    start_line: int
    end_line: int
    score: int
    est_saved_tokens: int
    source: str = "symbol"  # "traceback" | "diff" | "symbol" | "caller" | "file"
    preview: str = ""


@dataclass(frozen=True)
class _PySymbolInfo:
    qualname: str
    short_name: str
    start_line: int
    end_line: int
    signature: str
    segs: frozenset[str]
    doc_words: frozenset[str]
    callees: frozenset[str]


@dataclass(frozen=True)
class _IndexedPyFile:
    mtime_ns: int
    size: int
    line_count: int
    total_toks: int
    symbols: tuple[_PySymbolInfo, ...]


_AST_INDEX_CACHE: dict[tuple[str, str], _IndexedPyFile] = {}
_TRACEBACK_RE = re.compile(
    r'(?:File "([^"]+\.(?:py|ts|tsx|js|jsx|rs|go))", line (\d+)|'
    r'(?<!@)\b([A-Za-z0-9_./-]+\.(?:py|ts|tsx|js|jsx|rs|go)):(\d+)\b)'
)
_DIFF_HUNK_RE = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")


def _extract_python_symbol(text: str, symbol: str) -> tuple[int, int, str] | None:
    """Return `(start_line, end_line, snippet)` for a top-level or class method symbol."""
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return None
    lines = text.splitlines()
    defs = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)

    def span(node) -> tuple[int, int, str]:
        s_ln = max(1, int(node.lineno))
        e_ln = min(len(lines), int(node.end_lineno or s_ln))
        return s_ln, e_ln, "\n".join(f"L{idx}: {lines[idx - 1]}" for idx in range(s_ln, e_ln + 1))

    parts = symbol.split(".")
    if len(parts) > 1:
        # Follow the dotted path (B.run is run inside class B): matching only "run" gave the first run in the
        # file, often another class's.
        body, node = tree.body, None
        for part in parts:
            node = next((n for n in body if isinstance(n, defs) and n.name.lower() == part.lower()), None)
            if node is None:
                break
            body = node.body
        if node is not None:
            return span(node)
    target = parts[-1].lower()
    for node in ast.walk(tree):
        if isinstance(node, defs) and node.name.lower() == target:
            return span(node)
    return None


def _python_ast_outline(text: str, prompt_words: set[str], max_bodies: int = 2) -> str:
    """Return a compact AST signature map + up to `max_bodies` prompt-relevant symbol bodies."""
    lines = text.splitlines()
    try:
        tree = ast.parse(text)
    except SyntaxError:
        head = "\n".join(f"L{i + 1}: {ln}" for i, ln in enumerate(lines[:60]))
        return f"[Outline (first 60/{len(lines)} lines)]\n{head}"

    outline: list[str] = [f"[AST Outline: {len(lines)} lines total]"]
    matched_bodies: list[str] = []

    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            e_ln = int(getattr(node, "end_lineno", node.lineno) or node.lineno)
            outline.append(f"  def {node.name}(...)  L{node.lineno}-{e_ln}")
            if len(matched_bodies) < max_bodies and node.name.lower() in prompt_words:
                seg = "\n".join(f"L{i}: {lines[i - 1]}" for i in range(node.lineno, min(len(lines), e_ln) + 1))
                matched_bodies.append(seg)
        elif isinstance(node, ast.ClassDef):
            e_ln = int(getattr(node, "end_lineno", node.lineno) or node.lineno)
            outline.append(f"  class {node.name}:  L{node.lineno}-{e_ln}")
            for sub in node.body:
                if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    se = int(getattr(sub, "end_lineno", sub.lineno) or sub.lineno)
                    outline.append(f"    def {sub.name}(...)  L{sub.lineno}-{se}")
            if len(matched_bodies) < max_bodies and node.name.lower() in prompt_words:
                seg = "\n".join(f"L{i}: {lines[i - 1]}" for i in range(node.lineno, min(len(lines), e_ln) + 1))
                matched_bodies.append(seg)

    if matched_bodies:
        outline.append("\n[Relevant Symbol Bodies]")
        outline.extend(matched_bodies)
    return "\n".join(outline)


def unattached_refs(prompt: str, workdir: Path, attached: list[tuple[Path, int, bool]], max_files: int = 4) -> list[tuple[str, str]]:
    """`@name` references in the prompt that did not load, each with the reason, so a miss is never silent."""
    got = {p for p, _, _ in attached}
    out: list[tuple[str, str]] = []
    for m in _AT_FILE_RE.finditer(prompt):
        name = m.group(1).strip("'\"`,;:").replace("\\ ", " ")
        while name and name[-1] in ".!?)]}>" and not (workdir / name).expanduser().exists():
            name = name[:-1].rstrip("'\"`,;:")
        m_sym, m_sl = _SYM_RE.match(name), _SLICE_RE.match(name)
        base = m_sym.group(1) if m_sym else (m_sl.group(1) if m_sl else name)
        p = Path(base).expanduser()
        p = (workdir / p).resolve() if not p.is_absolute() else p.resolve()
        if p in got or not base:
            continue
        if p.is_dir():
            out.append((base, "is a folder, not a file"))
        elif not p.exists():
            out.append((base, "not found"))
        elif len(attached) >= max_files:
            out.append((base, f"over the {max_files}-file limit"))
        else:
            out.append((base, "not loaded (binary or unreadable)"))
    return out


def expand_surgical_attachments(
    prompt: str,
    workdir: Path,
    max_bytes_per_file: int = 24_000,
    max_files: int = 4,
    *,
    bypass_diet: bool = False,
) -> SurgicalAttachmentResult:
    """Resolve `@path[:start-end][#symbol]` or `/abs/path` with multi-language AST/outline and log compression."""
    candidates: list[str] = _attachment_line_paths(prompt)
    exact = set(candidates)  # a whole attachment path: never read as `name:12` or `name#symbol`
    for m in _AT_FILE_RE.finditer(prompt):
        candidates.append(m.group(1))
    for m in _ABS_PATH_RE.finditer(prompt):
        candidates.append(m.group(1))

    events: list[dict] = []
    log_tokens_saved = 0
    working_prompt = prompt

    # Compress oversized pasted log/tool dumps inside the prompt itself unless bypassed
    if not bypass_diet and looks_like_log_or_tool_output(working_prompt):
        log_res = compress_tool_output(working_prompt, label="pasted log")
        if log_res.compressed and log_res.saved_tokens > 0:
            working_prompt = log_res.text
            log_tokens_saved += log_res.saved_tokens
            events.append(
                {
                    "category": "log_compress_saved_tokens",
                    "strategy": "log_compress",
                    "label": "pasted terminal/test log",
                    "original_tokens": log_res.original_tokens,
                    "compressed_tokens": log_res.compressed_tokens,
                    "saved_tokens": log_res.saved_tokens,
                    "language": "log",
                    "preview_note": log_res.note,
                }
            )

    if not candidates:
        return SurgicalAttachmentResult(working_prompt, [], 0, log_tokens_saved, tuple(events))

    prompt_words = {w.lower() for w in _IDENT_RE.findall(working_prompt)}
    attached: list[tuple[Path, int, bool]] = []
    blocks: list[str] = []
    seen: set[tuple[Path, str]] = set()
    tokens_saved = 0

    for raw in candidates:
        if len(attached) >= max_files:
            break
        slice_spec: tuple[int, int] | None = None
        sym_spec: str | None = None
        if raw in exact:  # a whole attached file, taken as is (a name may hold "#", ":12", spaces or a final ".")
            cleaned = raw
        else:
            cleaned = raw.strip().strip("'\"`,;:").replace("\\ ", " ")
            # Sentence punctuation after the name ("look at @m.py.", "(see @m.py)") made it a file that doesn't
            # exist, so nothing was attached and nothing said so. Trim it unless the name with it is a real file.
            while cleaned and cleaned[-1] in ".!?)]}>" and not (workdir / cleaned).expanduser().exists():
                cleaned = cleaned[:-1].rstrip("'\"`,;:")

            m_sym = _SYM_RE.match(cleaned)
            if m_sym:
                cleaned, sym_spec = m_sym.group(1), m_sym.group(2)
            else:
                m_sl = _SLICE_RE.match(cleaned)
                if m_sl:
                    cleaned = m_sl.group(1)
                    s_i = max(1, int(m_sl.group(2)))
                    e_i = max(s_i, int(m_sl.group(3) or s_i))
                    slice_spec = (s_i, e_i)

        p = Path(cleaned).expanduser()
        p = (workdir / p).resolve() if not p.is_absolute() else p.resolve()
        spec_key = f"{slice_spec or ''}:{sym_spec or ''}"
        if (p, spec_key) in seen or not p.is_file():
            continue
        seen.add((p, spec_key))

        if kind := "IMAGE" if p.suffix.lower() in _IMAGE_EXTS else "FILE" if p.suffix.lower() in _DOCUMENT_EXTS else "":
            blocks.append(f"[{kind}: {p}]")
            attached.append((p, 0, False))
            continue

        try:
            raw_bytes = p.read_bytes()
            if b"\x00" in raw_bytes[:1024]:
                continue
            full_text = raw_bytes.decode("utf-8", errors="replace")
            all_lines = full_text.splitlines()
            rel = str(p.relative_to(workdir)) if p.is_relative_to(workdir) else str(p)
            ext = p.suffix.lower()
            lang = detect_language(p)
            orig_toks = estimate_tokens(full_text)

            if slice_spec is not None:
                s_i, e_i = slice_spec
                if s_i > len(all_lines):  # nothing there: say so, attach no empty slice, book no savings
                    note = f"[{rel} has {len(all_lines)} lines; nothing at L{s_i}-{e_i}]"
                    blocks.append(f"--- File: {rel}:{s_i}-{e_i} ---\n{note}")
                    attached.append((p, 0, False))
                    continue
                e_i = min(len(all_lines), e_i)
                body = "\n".join(f"L{idx}: {all_lines[idx - 1]}" for idx in range(s_i, e_i + 1))
                blocks.append(f"--- File: {rel}:{s_i}-{e_i} ---\n{body}")
                attached.append((p, max(0, e_i - s_i + 1), True))
                saved = max(0, orig_toks - estimate_tokens(body))
                tokens_saved += saved
                if saved > 0:
                    events.append(
                        {
                            "category": "slice_saved_tokens",
                            "strategy": "code_slice",
                            "label": f"{rel}:{s_i}-{e_i}",
                            "original_tokens": orig_toks,
                            "compressed_tokens": estimate_tokens(body),
                            "saved_tokens": saved,
                            "language": lang,
                            "preview_note": f"line slice ({e_i - s_i + 1}/{len(all_lines)} lines)",
                        }
                    )
            elif sym_spec is not None and (ext == ".py" or ext in MULTILANG_EXTS):
                found = (
                    _extract_python_symbol(full_text, sym_spec)
                    if ext == ".py"
                    else extract_multilang_symbol(full_text, sym_spec, lang)
                )
                if found is not None:
                    s_ln, e_ln, body = found
                    blocks.append(f"--- File: {rel}#{sym_spec} (L{s_ln}-{e_ln}) ---\n{body}")
                    attached.append((p, e_ln - s_ln + 1, True))
                    comp_toks = estimate_tokens(body)
                    saved = max(0, orig_toks - comp_toks)
                    tokens_saved += saved
                    if saved > 0:
                        events.append(
                            {
                                "category": "slice_saved_tokens",
                                "strategy": "code_slice",
                                "label": f"{rel}#{sym_spec}",
                                "original_tokens": orig_toks,
                                "compressed_tokens": comp_toks,
                                "saved_tokens": saved,
                                "language": lang,
                                "preview_note": f"{lang} symbol slice (L{s_ln}-{e_ln} of {len(all_lines)})",
                            }
                        )
                    continue
                # Fallback to bounded slice if symbol not found
                truncated = len(raw_bytes) > max_bytes_per_file
                text = raw_bytes[:max_bytes_per_file].decode("utf-8", errors="replace")
                blocks.append(f"--- File: {rel} ---\n{text}")
                attached.append((p, len(text.splitlines()), truncated))
            elif not bypass_diet and ext == ".py" and len(all_lines) > 180:
                outline = _python_ast_outline(full_text, prompt_words)
                blocks.append(f"--- File: {rel} (AST condensed from {len(all_lines)} lines) ---\n{outline}")
                attached.append((p, len(outline.splitlines()), True))
                comp_toks = estimate_tokens(outline)
                saved = max(0, orig_toks - comp_toks)
                tokens_saved += saved
                if saved > 0:
                    events.append(
                        {
                            "category": "slice_saved_tokens",
                            "strategy": "code_slice",
                            "label": rel,
                            "original_tokens": orig_toks,
                            "compressed_tokens": comp_toks,
                            "saved_tokens": saved,
                            "language": "python",
                            "preview_note": f"Python AST outline ({len(outline.splitlines())}/{len(all_lines)} lines)",
                        }
                    )
            elif not bypass_diet and ext in MULTILANG_EXTS and len(all_lines) > 180:
                outline = multilang_code_outline(full_text, lang, prompt_words)
                blocks.append(f"--- File: {rel} ({lang} outline condensed from {len(all_lines)} lines) ---\n{outline}")
                attached.append((p, len(outline.splitlines()), True))
                comp_toks = estimate_tokens(outline)
                saved = max(0, orig_toks - comp_toks)
                tokens_saved += saved
                if saved > 0:
                    events.append(
                        {
                            "category": "slice_saved_tokens",
                            "strategy": "code_slice",
                            "label": rel,
                            "original_tokens": orig_toks,
                            "compressed_tokens": comp_toks,
                            "saved_tokens": saved,
                            "language": lang,
                            "preview_note": f"{lang} outline ({len(outline.splitlines())}/{len(all_lines)} lines)",
                        }
                    )
            elif not bypass_diet and (ext in {".log", ".out", ".txt"} or looks_like_log_or_tool_output(full_text)):
                comp = compress_tool_output(full_text, label=rel)
                if comp.compressed and comp.saved_tokens > 0:
                    blocks.append(f"--- File: {rel} (log compressed: {comp.note}) ---\n{comp.text}")
                    attached.append((p, len(comp.text.splitlines()), True))
                    log_tokens_saved += comp.saved_tokens
                    events.append(
                        {
                            "category": "log_compress_saved_tokens",
                            "strategy": "log_compress",
                            "label": rel,
                            "original_tokens": comp.original_tokens,
                            "compressed_tokens": comp.compressed_tokens,
                            "saved_tokens": comp.saved_tokens,
                            "language": "log",
                            "preview_note": comp.note,
                        }
                    )
                    continue
                truncated = len(raw_bytes) > max_bytes_per_file
                text = raw_bytes[:max_bytes_per_file].decode("utf-8", errors="replace")
                note = " (truncated)" if truncated else ""
                blocks.append(f"--- File: {rel}{note} ---\n{text}")
                attached.append((p, len(text.splitlines()), truncated))
            else:
                truncated = len(raw_bytes) > max_bytes_per_file
                text = raw_bytes[:max_bytes_per_file].decode("utf-8", errors="replace")
                note = " (truncated)" if truncated else ""
                blocks.append(f"--- File: {rel}{note} ---\n{text}")
                attached.append((p, len(text.splitlines()), truncated))
        except (OSError, ValueError, UnicodeDecodeError):
            continue

    if not blocks:
        return SurgicalAttachmentResult(working_prompt, [], 0, log_tokens_saved, tuple(events))
    return SurgicalAttachmentResult(
        f"{working_prompt}\n\nAttached files:\n" + "\n\n".join(blocks),
        attached,
        tokens_saved,
        log_tokens_saved,
        tuple(events),
    )
