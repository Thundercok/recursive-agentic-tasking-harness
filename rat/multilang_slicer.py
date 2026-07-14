"""Zero-dependency multi-language symbol indexer and outline slicer (TS, JS, Rust, Go)."""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

MULTILANG_EXTS: frozenset[str] = frozenset({".ts", ".tsx", ".js", ".jsx", ".rs", ".go"})

_IDENT_CALL_RE = re.compile(r"\b([A-Za-z_][A-Za-z0-9_]{2,})\s*\(")
_WORD_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]{2,}")

# Language declaration patterns (applied on stripped lines)
_TS_DECL_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("function", re.compile(r"^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\b")),
    ("class", re.compile(r"^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)\b")),
    ("interface", re.compile(r"^(?:export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)\b")),
    ("type", re.compile(r"^(?:export\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]+>)?\s*=")),
    ("enum", re.compile(r"^(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)\b")),
    (
        "const",
        re.compile(
            r"^(?:export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=>"
        ),
    ),
    (
        "const",
        re.compile(r"^(?:export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:React\.)?(?:memo|forwardRef|createContext)\b"),
    ),
)

_TS_METHOD_RE = re.compile(
    r"^(?:public\s+|private\s+|protected\s+|static\s+|readonly\s+|override\s+|async\s+|get\s+|set\s+)*"
    r"([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]+>)?\s*\([^)]*\)\s*(?::[^{=]+)?\{"
)
_TS_METHOD_SKIP: frozenset[str] = frozenset(
    {"if", "for", "while", "switch", "catch", "else", "return", "new", "typeof", "function", "class"}
)

_RUST_DECL_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("fn", re.compile(r"^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?(?:extern\s+\"[^\"]+\"\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\b")),
    ("struct", re.compile(r"^(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_][A-Za-z0-9_]*)\b")),
    ("enum", re.compile(r"^(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_][A-Za-z0-9_]*)\b")),
    ("trait", re.compile(r"^(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?trait\s+([A-Za-z_][A-Za-z0-9_]*)\b")),
    ("impl", re.compile(r"^(?:unsafe\s+)?impl(?:<[^>]*>)?\s+(?:[A-Za-z0-9_:<>]+\s+for\s+)?([A-Za-z_][A-Za-z0-9_]*)")),
    ("mod", re.compile(r"^(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{")),
)

_GO_FUNC_RE = re.compile(r"^func\s+(?:\(\s*[A-Za-z_][A-Za-z0-9_]*\s+\*?([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\s*\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]*\])?\s*\(")
_GO_TYPE_RE = re.compile(r"^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:struct|interface)\b")
_GO_TYPE_ALIAS_RE = re.compile(r"^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+[^=\s]")
# Rust char literal ('x', '\n', '\u{1F600}'); any other ' is a lifetime/label ('a, 'static) and opens no string.
_RUST_CHAR_RE = re.compile(r"'(?:\\(?:u\{[0-9A-Fa-f]{1,6}\}|x[0-9A-Fa-f]{2}|.)|[^\\'])'")


@dataclass(frozen=True)
class CodeSymbolInfo:
    qualname: str
    short_name: str
    kind: str
    start_line: int
    end_line: int
    signature: str
    segs: frozenset[str]
    doc_words: frozenset[str]
    callees: frozenset[str]


@dataclass(frozen=True)
class IndexedCodeFile:
    language: str
    mtime_ns: int
    size: int
    line_count: int
    total_toks: int
    symbols: tuple[CodeSymbolInfo, ...]


_INDEX_CACHE: dict[tuple[str, str], IndexedCodeFile] = {}


def detect_language(path_or_ext: Path | str) -> str:
    ext = Path(path_or_ext).suffix.lower() if isinstance(path_or_ext, Path) else (
        path_or_ext.lower() if path_or_ext.startswith(".") else Path(path_or_ext).suffix.lower()
    )
    if ext in (".ts", ".tsx"):
        return "typescript"
    if ext in (".js", ".jsx"):
        return "javascript"
    if ext == ".rs":
        return "rust"
    if ext == ".go":
        return "go"
    if ext == ".py":
        return "python"
    return "text"


def _split_ident_segments(name: str) -> set[str]:
    camel_split = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", name)
    return {seg.lower() for seg in re.split(r"[^A-Za-z0-9]+", camel_split) if seg}


def _strip_comments_and_strings_line(
    line: str, in_block_comment: bool, language: str = "", in_template: bool = False
) -> tuple[str, bool, bool]:
    """Return a brace-counting-safe version of a single line with strings/comments blanked out.

    Backtick strings (JS/TS template literals, Go raw strings) may span lines: `in_template` says the line
    starts inside one, and the third return value says whether the line ends inside one.
    """
    out: list[str] = []
    i = 0
    n = len(line)
    in_str: str | None = "`" if in_template else None

    while i < n:
        ch = line[i]
        nxt = line[i + 1] if i + 1 < n else ""
        if in_block_comment:
            if ch == "*" and nxt == "/":
                in_block_comment = False
                i += 2
                continue
            i += 1
            continue
        if in_str is not None:
            if ch == "\\" and in_str != "`":
                i += 2
                continue
            if ch == in_str:
                in_str = None
            i += 1
            continue
        if ch == "/" and nxt == "/":
            break
        if ch == "/" and nxt == "*":
            in_block_comment = True
            i += 2
            continue
        if ch == "'" and language == "rust":
            m_char = _RUST_CHAR_RE.match(line, i)
            i = m_char.end() if m_char else i + 1
            continue
        if ch in ('"', "'", "`"):
            in_str = ch
            i += 1
            continue
        out.append(ch)
        i += 1

    return "".join(out), in_block_comment, in_str == "`"


def _find_block_end(lines: list[str], start_idx: int, max_scan: int = 800, language: str = "") -> int:
    """Find 1-based end line of a brace-delimited declaration starting at 0-based `start_idx`."""
    depth = 0
    saw_open = False
    in_block_comment = False
    in_template = False
    limit = min(len(lines), start_idx + max_scan)
    # Inside parentheses, a `{` right after `(` `,` `:` `=` `[` is a destructuring pattern, inline object type
    # or object literal (`({ a, b }: Props)`, `opts: { n: number }`), not a body: it and its `}` don't count.
    # Likewise an inline return type (`): { ok: boolean } {`) before the body opens.
    paren = 0
    prev = ""
    opened: list[bool] = []  # per open `{`: does it count toward `depth`?

    for idx in range(start_idx, limit):
        clean, in_block_comment, in_template = _strip_comments_and_strings_line(
            lines[idx], in_block_comment, language, in_template
        )
        for ch in clean:
            if ch == "(":
                paren += 1
            elif ch == ")":
                paren = max(0, paren - 1)
            elif ch == "{":
                counts = not (
                    (opened and not opened[-1])  # nested inside a pattern/type/literal brace
                    or (paren > 0 and prev in ("(", ",", ":", "=", "["))
                    or (not saw_open and prev == ":")
                )
                opened.append(counts)
                if counts:
                    depth += 1
                    saw_open = True
            elif ch == "}":
                if opened and not opened.pop():
                    prev = ch
                    continue
                if depth > 0:
                    depth -= 1
                if saw_open and depth == 0:
                    return idx + 1
            if not ch.isspace():
                prev = ch
        # Single-line type alias / arrow expression without braces ending with ';'
        if not saw_open and not opened and idx > start_idx and clean.rstrip().endswith(";"):
            return idx + 1
        if not saw_open and idx == start_idx and clean.rstrip().endswith(";"):
            return idx + 1
        # Stop scanning if an unbraced expression ends cleanly after a few lines
        if not saw_open and not opened and idx - start_idx >= 6 and not clean.strip():
            return idx

    return min(len(lines), start_idx + 1)


def _extract_doc_words(lines: list[str], start_idx: int) -> frozenset[str]:
    words: set[str] = set()
    for back in range(1, 5):
        j = start_idx - back
        if j < 0:
            break
        s = lines[j].strip()
        if s.startswith(("//", "/*", "*", "///", "//!")):
            for w in _WORD_RE.findall(s):
                lw = w.lower()
                if lw.isalpha() and len(lw) >= 4:
                    words.add(lw)
        elif s == "":
            continue
        else:
            break
    return frozenset(words)


def _extract_callees(lines: list[str], start_ln: int, end_ln: int, self_name: str) -> frozenset[str]:
    low_self = self_name.lower()
    out: set[str] = set()
    skip = {"if", "for", "while", "switch", "catch", "return", "typeof", "sizeof", "match", "println", "len"}
    for idx in range(max(0, start_ln - 1), min(len(lines), end_ln)):
        for m in _IDENT_CALL_RE.finditer(lines[idx]):
            name = m.group(1).lower()
            if name != low_self and name not in skip:
                out.add(name)
    return frozenset(out)


def parse_multilang_symbols(text: str, language: str) -> tuple[CodeSymbolInfo, ...]:
    """Extract top-level & nested symbols from TS, JS, Rust, or Go source text."""
    lines = text.splitlines()
    if not lines:
        return ()

    symbols: list[CodeSymbolInfo] = []
    seen_spans: set[tuple[str, int]] = set()
    in_block_comment = False
    in_template = False
    brace_depth = 0
    # Stack of enclosing containers: (name, container_depth_after_open)
    containers: list[tuple[str, int]] = []

    def _add(qualname: str, short_name: str, kind: str, s_idx: int, e_ln: int) -> None:
        key = (qualname, s_idx + 1)
        if key in seen_spans:
            return
        seen_spans.add(key)
        sig = lines[s_idx].strip()[:80]
        symbols.append(
            CodeSymbolInfo(
                qualname=qualname,
                short_name=short_name,
                kind=kind,
                start_line=s_idx + 1,
                end_line=max(s_idx + 1, e_ln),
                signature=sig,
                segs=frozenset(_split_ident_segments(qualname)),
                doc_words=_extract_doc_words(lines, s_idx),
                callees=_extract_callees(lines, s_idx + 1, e_ln, short_name),
            )
        )

    for idx, raw_line in enumerate(lines):
        stripped = raw_line.strip()
        clean_line, next_block_comment, next_template = _strip_comments_and_strings_line(
            raw_line, in_block_comment, language, in_template
        )
        depth_before = brace_depth

        # Pop containers that closed before this line
        while containers and depth_before < containers[-1][1]:
            containers.pop()

        if not in_block_comment and not in_template and stripped and not stripped.startswith(("//", "/*", "*", "#")):
            if language in ("typescript", "javascript"):
                if depth_before == 0:
                    matched_top = False
                    for kind, pat in _TS_DECL_PATTERNS:
                        m = pat.match(stripped)
                        if m:
                            name = m.group(1)
                            e_ln = _find_block_end(lines, idx, language=language)
                            _add(name, name, kind, idx, e_ln)
                            if kind == "class":
                                containers.append((name, depth_before + 1))
                            matched_top = True
                            break
                    if not matched_top and stripped.startswith("export default function"):
                        e_ln = _find_block_end(lines, idx, language=language)
                        _add("default", "default", "function", idx, e_ln)
                elif containers and depth_before == containers[-1][1]:
                    m_meth = _TS_METHOD_RE.match(stripped)
                    if m_meth:
                        m_name = m_meth.group(1)
                        if m_name not in _TS_METHOD_SKIP:
                            e_ln = _find_block_end(lines, idx, language=language)
                            parent = containers[-1][0]
                            _add(f"{parent}.{m_name}", m_name, "method", idx, e_ln)

            elif language == "rust":
                if depth_before == 0:
                    for kind, pat in _RUST_DECL_PATTERNS:
                        m = pat.match(stripped)
                        if m:
                            name = m.group(1)
                            e_ln = _find_block_end(lines, idx, language=language)
                            qname = f"impl:{name}" if kind == "impl" else name
                            _add(qname, name, kind, idx, e_ln)
                            if kind in ("impl", "trait", "mod"):
                                containers.append((name, depth_before + 1))
                            break
                elif containers and depth_before == containers[-1][1]:
                    m_fn = _RUST_DECL_PATTERNS[0][1].match(stripped)
                    if m_fn:
                        fn_name = m_fn.group(1)
                        e_ln = _find_block_end(lines, idx, language=language)
                        parent = containers[-1][0]
                        _add(f"{parent}.{fn_name}", fn_name, "fn", idx, e_ln)

            elif language == "go":
                if depth_before == 0:
                    m_fn = _GO_FUNC_RE.match(stripped)
                    if m_fn:
                        recv, fn_name = m_fn.group(1), m_fn.group(2)
                        qname = f"{recv}.{fn_name}" if recv else fn_name
                        e_ln = _find_block_end(lines, idx, language=language)
                        _add(qname, fn_name, "func", idx, e_ln)
                    else:
                        m_ty = _GO_TYPE_RE.match(stripped)
                        if m_ty:
                            t_name = m_ty.group(1)
                            e_ln = _find_block_end(lines, idx, language=language)
                            _add(t_name, t_name, "type", idx, e_ln)
                        else:
                            m_al = _GO_TYPE_ALIAS_RE.match(stripped)
                            if m_al:
                                t_name = m_al.group(1)
                                _add(t_name, t_name, "type", idx, idx + 1)

        in_block_comment = next_block_comment
        in_template = next_template
        for ch in clean_line:
            if ch == "{":
                brace_depth += 1
            elif ch == "}" and brace_depth > 0:
                brace_depth -= 1

    return tuple(symbols)


def index_multilang_file(workdir: Path, rel: str, p: Path) -> IndexedCodeFile | None:
    """Stat-cached symbol indexer for TS, JS, Rust, and Go files."""
    if p.suffix.lower() not in MULTILANG_EXTS:
        return None
    try:
        st = p.stat()
    except OSError:
        return None
    key = (str(workdir), rel)
    cached = _INDEX_CACHE.get(key)
    if cached is not None and cached.mtime_ns == st.st_mtime_ns and cached.size == st.st_size:
        return cached
    try:
        src = p.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return None
    lang = detect_language(p)
    syms = parse_multilang_symbols(src, lang)
    lines = src.splitlines()
    entry = IndexedCodeFile(
        language=lang,
        mtime_ns=st.st_mtime_ns,
        size=st.st_size,
        line_count=len(lines) or 1,
        total_toks=max(50, len(src) // 4),
        symbols=syms,
    )
    _INDEX_CACHE[key] = entry
    return entry


def enclosing_code_symbol(idx_file: IndexedCodeFile, line_no: int) -> CodeSymbolInfo | None:
    best: CodeSymbolInfo | None = None
    for sym in idx_file.symbols:
        if sym.start_line <= line_no <= sym.end_line:
            if best is None or (sym.end_line - sym.start_line) < (best.end_line - best.start_line):
                best = sym
    return best


def extract_multilang_symbol(text: str, symbol: str, language: str) -> tuple[int, int, str] | None:
    """Return `(start_line, end_line, numbered_snippet)` for a matching symbol in TS/JS/Rust/Go."""
    syms = parse_multilang_symbols(text, language)
    if not syms:
        return None
    lines = text.splitlines()
    raw_target = symbol.strip().lower()
    short_target = raw_target.split(".")[-1]

    # Prefer exact qualname match first, then short name
    chosen: CodeSymbolInfo | None = None
    for sym in syms:
        if sym.qualname.lower() == raw_target:
            chosen = sym
            break
    if chosen is None:
        for sym in syms:
            if sym.short_name.lower() == short_target:
                chosen = sym
                break
    if chosen is None:
        return None

    s_ln = max(1, chosen.start_line)
    e_ln = min(len(lines), chosen.end_line)
    body = "\n".join(f"L{i}: {lines[i - 1]}" for i in range(s_ln, e_ln + 1))
    return s_ln, e_ln, body


def multilang_code_outline(
    text: str,
    language: str,
    prompt_words: set[str],
    max_bodies: int = 2,
) -> str:
    """Return a compact multi-language symbol map plus up to `max_bodies` prompt-matched symbol bodies."""
    lines = text.splitlines()
    syms = parse_multilang_symbols(text, language)
    if not syms:
        head = "\n".join(f"L{i + 1}: {ln}" for i, ln in enumerate(lines[:60]))
        return f"[{language.title()} Outline (first 60/{len(lines)} lines)]\n{head}"

    outline: list[str] = [f"[{language.title()} Outline: {len(lines)} lines · {len(syms)} symbols]"]
    matched_bodies: list[str] = []
    matched_spans: set[tuple[int, int]] = set()

    for sym in syms:
        indent = "    " if "." in sym.qualname else "  "
        outline.append(f"{indent}{sym.kind} {sym.qualname}  L{sym.start_line}-{sym.end_line}  | {sym.signature[:68]}")
        if len(matched_bodies) < max_bodies:
            if (
                sym.short_name.lower() in prompt_words
                or sym.qualname.lower() in prompt_words
                or (len(sym.segs) >= 2 and sym.segs <= prompt_words)
            ):
                span = (sym.start_line, sym.end_line)
                if span not in matched_spans:
                    matched_spans.add(span)
                    cap_end = min(len(lines), sym.end_line, sym.start_line + 120)
                    seg = "\n".join(f"L{i}: {lines[i - 1]}" for i in range(sym.start_line, cap_end + 1))
                    matched_bodies.append(f"# {sym.qualname} (L{sym.start_line}-{sym.end_line})\n{seg}")

    if matched_bodies:
        outline.append("\n[Relevant Symbol Bodies]")
        outline.extend(matched_bodies)
    return "\n".join(outline)
