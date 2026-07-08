"""Token diet engine: surgical @file/#symbol slicing, AST outlines, repo scout, and local intercepts."""
from __future__ import annotations

import ast
import os
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path
from rat_core.log_compressor import compress_tool_output, estimate_tokens, looks_like_log_or_tool_output
from rat_core.multilang_slicer import (
    MULTILANG_EXTS,
    detect_language,
    enclosing_code_symbol,
    extract_multilang_symbol,
    index_multilang_file,
    multilang_code_outline,
)
from rat_core.style import BOLD, C_ACCENT, C_ARCH, C_ASK, C_MUTED, C_OK, C_WARN, RESET

_AT_FILE_RE = re.compile(r"(?:^|\s)@([^\s]+)")
_ABS_PATH_RE = re.compile(r"(?:^|\s)(/(?:Users|tmp|var|opt|private)[^\s'\"]+)")
_SLICE_RE = re.compile(r"^(.+?):(\d+)(?:-(\d+))?$")
_SYM_RE = re.compile(r"^(.+?)#([A-Za-z_][A-Za-z0-9_.]*)$")
_IDENT_RE = re.compile(r"(?<![A-Za-z0-9_])[A-Za-z_][A-Za-z0-9_]{2,}(?![A-Za-z0-9_])")
_ASCII_TOKEN_RE = re.compile(r"(?<![A-Za-z0-9_])[A-Za-z_][A-Za-z0-9_./-]{2,}(?![A-Za-z0-9_])")
_BACKTICK_RE = re.compile(r"`([A-Za-z0-9_./:-]{2,})`")
_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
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
    if os.environ.get("WAKEUP_NO_DIET", "").strip().lower() in ("1", "true", "yes"):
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
    target = symbol.split(".")[-1].lower()
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            if node.name.lower() == target and hasattr(node, "lineno") and hasattr(node, "end_lineno"):
                s_ln = max(1, int(node.lineno))
                e_ln = min(len(lines), int(node.end_lineno or s_ln))
                body = "\n".join(f"L{idx}: {lines[idx - 1]}" for idx in range(s_ln, e_ln + 1))
                return s_ln, e_ln, body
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


def expand_surgical_attachments(
    prompt: str,
    workdir: Path,
    max_bytes_per_file: int = 24_000,
    max_files: int = 4,
    *,
    bypass_diet: bool = False,
) -> SurgicalAttachmentResult:
    """Resolve `@path[:start-end][#symbol]` or `/abs/path` with multi-language AST/outline and log compression."""
    candidates: list[str] = []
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
        cleaned = raw.strip().strip("'\"`,;:").replace("\\ ", " ")
        slice_spec: tuple[int, int] | None = None
        sym_spec: str | None = None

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

        if p.suffix.lower() in _IMAGE_EXTS:
            blocks.append(f"[IMAGE: {p}]")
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
        except Exception:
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


def _split_ident_segments(name: str) -> set[str]:
    camel_split = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", name)
    return {seg.lower() for seg in re.split(r"[^A-Za-z0-9]+", camel_split) if seg}


def _extract_query_terms(prompt: str) -> tuple[set[str], set[str]]:
    explicit_code_terms: set[str] = set()
    plain_keywords: set[str] = set()

    for m in _BACKTICK_RE.finditer(prompt):
        tok = m.group(1).strip(".,:;!?'\"").lower()
        if tok:
            explicit_code_terms.add(tok)

    for m in _ASCII_TOKEN_RE.finditer(prompt):
        raw = m.group(0).strip(".,:;!?'\"").rstrip("/")
        if not raw:
            continue
        low = raw.lower()
        is_camel = any(c.isupper() for c in raw[1:]) and any(c.islower() for c in raw)
        if "_" in raw or "/" in raw or "." in raw or is_camel:
            explicit_code_terms.add(low)
        elif low.isalpha() and len(low) >= 5 and low not in _STOPWORDS:
            plain_keywords.add(low)

    return explicit_code_terms, plain_keywords


def _collect_callees(node: ast.AST) -> frozenset[str]:
    out: set[str] = set()
    for sub in ast.walk(node):
        if isinstance(sub, ast.Call):
            fn = sub.func
            if isinstance(fn, ast.Name):
                out.add(fn.id.lower())
            elif isinstance(fn, ast.Attribute):
                out.add(fn.attr.lower())
    return frozenset(out)


def _index_py_file(workdir: Path, rel: str, p: Path) -> _IndexedPyFile | None:
    try:
        st = p.stat()
    except OSError:
        return None
    key = (str(workdir), rel)
    cached = _AST_INDEX_CACHE.get(key)
    if cached is not None and cached.mtime_ns == st.st_mtime_ns and cached.size == st.st_size:
        return cached
    try:
        src = p.read_text(encoding="utf-8", errors="ignore")
        lines = src.splitlines()
        tree = ast.parse(src)
    except Exception:
        return None

    syms: list[_PySymbolInfo] = []

    def _add_sym(qualname: str, short_name: str, node: ast.AST) -> None:
        s_ln = int(getattr(node, "lineno", 1))
        e_ln = int(getattr(node, "end_lineno", s_ln) or s_ln)
        sig = lines[s_ln - 1].strip()[:72] if 1 <= s_ln <= len(lines) else qualname
        doc = (ast.get_docstring(node) or "")[:240]  # type: ignore[arg-type]
        doc_w = frozenset(
            w.lower()
            for w in _ASCII_TOKEN_RE.findall(doc)
            if w.isalpha() and len(w) >= 4 and w.lower() not in _STOPWORDS
        )
        syms.append(
            _PySymbolInfo(
                qualname=qualname,
                short_name=short_name,
                start_line=s_ln,
                end_line=e_ln,
                signature=sig,
                segs=frozenset(_split_ident_segments(qualname)),
                doc_words=doc_w,
                callees=_collect_callees(node),
            )
        )

    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            _add_sym(node.name, node.name, node)
        elif isinstance(node, ast.ClassDef):
            _add_sym(node.name, node.name, node)
            for sub in node.body:
                if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    _add_sym(f"{node.name}.{sub.name}", sub.name, sub)

    entry = _IndexedPyFile(
        mtime_ns=st.st_mtime_ns,
        size=st.st_size,
        line_count=len(lines) or 80,
        total_toks=max(50, len(src) // 4),
        symbols=tuple(syms),
    )
    _AST_INDEX_CACHE[key] = entry
    return entry


def _enclosing_py_symbol(idx_file: _IndexedPyFile, line_no: int) -> _PySymbolInfo | None:
    best: _PySymbolInfo | None = None
    for sym in idx_file.symbols:
        if sym.start_line <= line_no <= sym.end_line:
            if best is None or (sym.end_line - sym.start_line) < (best.end_line - best.start_line):
                best = sym
    return best


def _extract_traceback_refs(text: str, workdir: Path) -> list[tuple[str, int]]:
    if not text:
        return []
    root = workdir.resolve()
    refs: list[tuple[str, int]] = []
    seen: set[tuple[str, int]] = set()
    for m in _TRACEBACK_RE.finditer(text):
        raw_path = m.group(1) or m.group(3)
        raw_ln = m.group(2) or m.group(4)
        if not raw_path or not raw_ln:
            continue
        try:
            ln = max(1, int(raw_ln))
        except ValueError:
            continue
        p = Path(raw_path)
        cand = p.resolve() if p.is_absolute() else (root / p).resolve()
        if not cand.is_file() or not cand.is_relative_to(root):
            continue
        rel = str(cand.relative_to(root))
        if (rel, ln) not in seen:
            seen.add((rel, ln))
            refs.append((rel, ln))
    return refs


def _git_dirty_hunks(workdir: Path) -> dict[str, list[tuple[int, int]]]:
    if not (workdir / ".git").exists():
        return {}
    out: dict[str, list[tuple[int, int]]] = {}
    diff_txt = ""
    for cmd in (["git", "diff", "--unified=0", "HEAD"], ["git", "diff", "--unified=0"]):
        try:
            proc = subprocess.run(cmd, cwd=str(workdir), capture_output=True, text=True, timeout=0.4, check=False)
            if proc.returncode == 0:
                diff_txt = proc.stdout
                break
        except Exception:
            break
    if not diff_txt:
        return out
    cur_rel = ""
    for ln in diff_txt.splitlines():
        if ln.startswith("+++ b/"):
            cur_rel = ln[6:].strip()
        elif ln.startswith("@@ ") and cur_rel:
            m = _DIFF_HUNK_RE.match(ln)
            if m:
                s = max(1, int(m.group(1)))
                cnt = int(m.group(2) or "1")
                e = max(s, s + max(1, cnt) - 1)
                out.setdefault(cur_rel, []).append((s, e))
    return out


def _list_scout_files(workdir: Path) -> list[str]:
    rel_files: list[str] = []
    if (workdir / ".git").exists():
        try:
            proc = subprocess.run(
                ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
                cwd=str(workdir),
                capture_output=True,
                text=True,
                timeout=1.0,
                check=False,
            )
            if proc.returncode == 0:
                rel_files = [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()][:150]
        except Exception:
            pass
    if not rel_files:
        skip = {".git", ".venv", "node_modules", "__pycache__", ".build"}
        for root, dirs, fnames in os.walk(workdir):
            dirs[:] = [d for d in dirs if d not in skip]
            for fn in fnames:
                rel_files.append(os.path.relpath(os.path.join(root, fn), workdir))
                if len(rel_files) >= 150:
                    break
            if len(rel_files) >= 150:
                break
    return rel_files


def scout_candidate_targets(
    prompt: str,
    workdir: Path,
    max_hits: int = 6,
    *,
    recent_error_text: str = "",
    include_ambient: bool = False,
) -> list[CandidateTarget]:
    """Zero-token multi-signal local scout (AST + 1-hop callers + git diff + traceback)."""
    explicit_terms, plain_keywords = _extract_query_terms(prompt)
    tb_refs = _extract_traceback_refs(prompt, workdir)
    low_p = prompt.lower()
    if recent_error_text and (
        include_ambient or explicit_terms or any(w in low_p for w in ("error", "traceback", "fail", "lỗi"))
    ):
        for r_item in _extract_traceback_refs(recent_error_text, workdir):
            if r_item not in tb_refs:
                tb_refs.append(r_item)

    if not explicit_terms and not plain_keywords and not tb_refs and not include_ambient:
        return []

    dirty_map = _git_dirty_hunks(workdir)
    rel_files = _list_scout_files(workdir)
    indexed_files: dict[str, object] = {}
    by_span: dict[tuple[str, int, int], CandidateTarget] = {}

    def _index_any_code(rel: str, p: Path):
        if rel in indexed_files:
            return indexed_files[rel]
        ext = p.suffix.lower()
        idx_obj = _index_py_file(workdir, rel, p) if ext == ".py" else index_multilang_file(workdir, rel, p)
        if idx_obj is not None:
            indexed_files[rel] = idx_obj
        return idx_obj

    def _enclosing_any(idx_obj, line_no: int):
        if isinstance(idx_obj, _IndexedPyFile):
            return _enclosing_py_symbol(idx_obj, line_no)
        return enclosing_code_symbol(idx_obj, line_no)

    def _put_hit(cand: CandidateTarget) -> None:
        k = (cand.rel_path, cand.start_line, cand.end_line)
        prev = by_span.get(k)
        if prev is None or cand.score > prev.score:
            by_span[k] = cand

    for rel, ln in tb_refs:
        p = workdir / rel
        idx_f = _index_any_code(rel, p) if p.suffix.lower() in _CODE_EXTS else None
        if idx_f is not None:
            sym = _enclosing_any(idx_f, ln)
            if sym is not None:
                slice_toks = max(20, (sym.end_line - sym.start_line + 1) * 10)
                _put_hit(
                    CandidateTarget(
                        rel_path=rel,
                        symbol=sym.qualname,
                        start_line=sym.start_line,
                        end_line=sym.end_line,
                        score=24,
                        est_saved_tokens=max(0, idx_f.total_toks - slice_toks),
                        source="traceback",
                        preview=f"line {ln} · {sym.signature}",
                    )
                )
                continue
        _put_hit(
            CandidateTarget(
                rel_path=rel,
                symbol="",
                start_line=max(1, ln - 10),
                end_line=ln + 12,
                score=22,
                est_saved_tokens=400,
                source="traceback",
                preview=f"traceback around L{ln}",
            )
        )

    for rel in rel_files:
        p = workdir / rel
        if p.suffix.lower() not in _CODE_EXTS or not p.is_file():
            continue
        path_l = rel.lower()
        name_l = p.name.lower()
        stem_l = p.stem.lower()
        path_segs = _split_ident_segments(rel)

        file_score = 0
        for ct in explicit_terms:
            ct_segs = _split_ident_segments(ct)
            if ct == path_l or ct == name_l or ct == stem_l or ("/" in ct and path_l.endswith(ct)):
                file_score += 8
            elif (len(ct_segs) >= 2 and ct_segs <= path_segs) or ct in path_segs:
                file_score += 4
        for kw in plain_keywords:
            if kw == stem_l or kw in path_segs:
                file_score += 3

        idx_f = _index_any_code(rel, p)
        if idx_f is not None:
            sym_hits = 0
            for sym in idx_f.symbols:
                n_low = sym.qualname.lower()
                s_low = sym.short_name.lower()
                sym_only = 0
                for ct in explicit_terms:
                    ct_segs = _split_ident_segments(ct)
                    if ct == n_low or ct == s_low:
                        sym_only += 12
                    elif ct_segs and ct_segs <= sym.segs:
                        sym_only += 8
                    elif ct in sym.segs and ct not in _STOPWORDS:
                        sym_only += 5
                for kw in plain_keywords:
                    if kw == n_low or kw == s_low:
                        sym_only += 7
                    elif kw in sym.segs:
                        sym_only += 4
                    elif len(plain_keywords) >= 2 and kw in sym.doc_words:
                        sym_only += 3
                if sym_only >= 4 and rel in dirty_map:
                    sym_only += 4
                if sym_only >= 6 or (sym_only >= 4 and file_score >= 3):
                    slice_toks = max(20, (sym.end_line - sym.start_line + 1) * 10)
                    _put_hit(
                        CandidateTarget(
                            rel_path=rel,
                            symbol=sym.qualname,
                            start_line=sym.start_line,
                            end_line=sym.end_line,
                            score=file_score + sym_only,
                            est_saved_tokens=max(0, idx_f.total_toks - slice_toks),
                            source="symbol",
                            preview=sym.signature,
                        )
                    )
                    sym_hits += 1
            if sym_hits == 0 and file_score >= 7:
                _put_hit(
                    CandidateTarget(
                        rel_path=rel,
                        symbol="",
                        start_line=1,
                        end_line=min(idx_f.line_count, 80),
                        score=file_score,
                        est_saved_tokens=max(0, idx_f.total_toks - 600),
                        source="file",
                        preview=f"file match ({idx_f.line_count} lines)",
                    )
                )
        elif file_score >= 6:
            _put_hit(
                CandidateTarget(
                    rel_path=rel,
                    symbol="",
                    start_line=1,
                    end_line=80,
                    score=file_score,
                    est_saved_tokens=500,
                    source="file",
                    preview="file match",
                )
            )

    # 1-hop caller enrichment for top symbol hit (across Python, TS, JS, Rust, Go)
    ranked_now = sorted(by_span.values(), key=lambda h: h.score, reverse=True)
    if ranked_now and ranked_now[0].symbol and ranked_now[0].score >= 10:
        best = ranked_now[0]
        callee_t = best.symbol.split(".")[-1].lower()
        callers_added = 0
        for rel, idx_f in indexed_files.items():
            for sym in idx_f.symbols:  # type: ignore[attr-defined]
                if (rel, sym.qualname) == (best.rel_path, best.symbol):
                    continue
                if callee_t in sym.callees:
                    slice_toks = max(20, (sym.end_line - sym.start_line + 1) * 10)
                    _put_hit(
                        CandidateTarget(
                            rel_path=rel,
                            symbol=sym.qualname,
                            start_line=sym.start_line,
                            end_line=sym.end_line,
                            score=max(7, best.score - 4),
                            est_saved_tokens=max(0, idx_f.total_toks - slice_toks),  # type: ignore[attr-defined]
                            source="caller",
                            preview=f"calls {best.symbol.split('.')[-1]}() · {sym.signature}",
                        )
                    )
                    callers_added += 1
                    if callers_added >= 2:
                        break
            if callers_added >= 2:
                break

    if include_ambient:
        for rel, spans in dirty_map.items():
            p = workdir / rel
            idx_f = _index_any_code(rel, p) if p.suffix.lower() in _CODE_EXTS else None
            for s_ln, e_ln in spans[:2]:
                if idx_f is not None:
                    sym = _enclosing_any(idx_f, s_ln)
                    if sym is not None:
                        slice_toks = max(20, (sym.end_line - sym.start_line + 1) * 10)
                        _put_hit(
                            CandidateTarget(
                                rel_path=rel,
                                symbol=sym.qualname,
                                start_line=sym.start_line,
                                end_line=sym.end_line,
                                score=9,
                                est_saved_tokens=max(0, idx_f.total_toks - slice_toks),  # type: ignore[attr-defined]
                                source="diff",
                                preview=f"modified in git diff · {sym.signature}",
                            )
                        )
                        continue
                _put_hit(
                    CandidateTarget(
                        rel_path=rel,
                        symbol="",
                        start_line=max(1, s_ln - 3),
                        end_line=e_ln + 5,
                        score=9,
                        est_saved_tokens=400,
                        source="diff",
                        preview=f"modified in git diff (L{s_ln}-{e_ln})",
                    )
                )

    hits = sorted(by_span.values(), key=lambda h: h.score, reverse=True)
    return hits[:max_hits]


def build_repo_radar(
    prompt: str,
    workdir: Path,
    recent_turns: list[object] | None = None,
) -> tuple[str, list[CandidateTarget], int]:
    """Build an ultra-compact (~80 tok) silent Repo Radar block for high-confidence targets."""
    if "@" in prompt or "[PINNED SCOPE:" in prompt or "[REPO RADAR" in prompt:
        return "", [], 0
    recent_err = ""
    if recent_turns:
        last_t = recent_turns[-1]
        if getattr(last_t, "verdict", "") in ("rejected", "low"):
            recent_err = str(getattr(last_t, "response", "") or "")
    hits = scout_candidate_targets(prompt, workdir, max_hits=4, recent_error_text=recent_err, include_ambient=False)
    strong = [h for h in hits if h.score >= 8]
    if recent_turns and strong:
        seen_blob = " ".join(
            f"{getattr(t, 'prompt', '')} {getattr(t, 'response', '')} {getattr(t, 'diff', '')}"
            for t in recent_turns[-2:]
        ).lower()
        strong = [
            h
            for h in strong
            if h.source == "traceback"
            or (h.symbol and h.symbol.lower() not in seen_blob)
            or (not h.symbol and h.rel_path.lower() not in seen_blob)
        ]
    if not strong:
        return "", [], 0

    chosen = strong[:3]
    bullets: list[str] = []
    for h in chosen:
        sym_part = f"#{h.symbol}" if h.symbol else ""
        src_part = f" [{h.source}]" if h.source in ("traceback", "caller", "diff") else ""
        bullets.append(f"  - {h.rel_path}:{h.start_line}-{h.end_line}{sym_part}{src_part}")
    dirty = list(_git_dirty_hunks(workdir).keys())[:4]
    if dirty and not recent_turns:
        bullets.append(f"  - git modified: {', '.join(dirty)}")
    block = (
        "[REPO RADAR — local AST/git map; inspect these exact line ranges first before broad search:\n"
        + "\n".join(bullets)
        + "]"
    )
    return block, chosen, min(12_000, 3_000 * len(chosen))


def detect_local_action(prompt: str) -> tuple[str, str] | None:
    """Detect direct git/test chores that can run locally for 0 cloud tokens."""
    low = re.sub(r"\s+", " ", prompt.strip().lower()).rstrip(".!?")
    if low in ("git status", "check git status"):
        return "!git status -s", "run `git status -s` locally (0 tok)"
    if low in ("git diff", "show git diff"):
        return "/diff", "show local git diff (0 tok)"
    if low in ("git push",):
        return "!git push", "run `git push` locally (0 tok)"
    if low in ("git commit", "commit push", "commit and push", "git commit push"):
        return "/commit", "draft commit via local Ollama (0 cloud tok)"
    if low in ("pytest", "run pytest", "chạy pytest"):
        return "!.venv/bin/python -m pytest -q tests/test_rat_core.py", "run pytest locally (0 tok)"
    return None


def format_diet_report(stats: dict[str, int] | None, *, paused: bool = False) -> str:
    d = stats or {}
    lean = int(d.get("lean_saved_tokens") or 0)
    cache = int(d.get("cache_read_tokens") or 0)
    dedup = int(d.get("dedup_saved_tokens") or 0)
    slc = int(d.get("slice_saved_tokens") or 0)
    rad = int(d.get("radar_saved_tokens") or 0)
    logc = int(d.get("log_compress_saved_tokens") or 0)
    loc = int(d.get("local_intercept_saved_tokens") or 0)
    ho = int(d.get("handoff_saved_tokens") or 0)
    tot = lean + cache + dedup + slc + rad + logc + loc + ho
    status_tag = f" {C_WARN}[paused]{RESET}" if paused else f" {C_OK}[auto]{RESET}"
    lines = [
        f"{BOLD}Token Diet Ledger{RESET}{status_tag}",
        f"{C_MUTED}" + ("─" * 52) + f"{RESET}",
        f"  {C_OK}kv cache hits:{RESET}         {cache:>9,} tok",
        f"  {C_OK}turn/attach dedup:{RESET}     {dedup:>9,} tok",
        f"  {C_WARN}multi-lang slicing:{RESET}    {slc:>9,} tok",
        f"  {C_ACCENT}repo radar:{RESET}            {rad:>9,} tok",
        f"  {C_ACCENT}log compression:{RESET}       {logc:>9,} tok",
        f"  {C_ACCENT}lean skill strip:{RESET}      {lean:>9,} tok",
        f"  {C_ARCH}local intercepts:{RESET}      {loc:>9,} tok",
        f"  {C_ASK}handoff compactions:{RESET}   {ho:>9,} tok",
        f"{C_MUTED}" + ("─" * 52) + f"{RESET}",
        f"  {BOLD}{C_OK}total saved:{RESET}           {tot:>9,} tok",
    ]
    return "\n".join(lines)
