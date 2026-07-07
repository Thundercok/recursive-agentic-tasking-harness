"""Token diet engine: surgical @file/#symbol slicing, AST outlines, repo scout, and local intercepts."""
from __future__ import annotations

import ast
import os
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path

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


@dataclass(frozen=True)
class CandidateTarget:
    rel_path: str
    symbol: str
    start_line: int
    end_line: int
    score: int
    est_saved_tokens: int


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
) -> SurgicalAttachmentResult:
    """Resolve `@path[:start-end][#symbol]` or `/abs/path` with AST outline compression."""
    candidates: list[str] = []
    for m in _AT_FILE_RE.finditer(prompt):
        candidates.append(m.group(1))
    for m in _ABS_PATH_RE.finditer(prompt):
        candidates.append(m.group(1))

    if not candidates:
        return SurgicalAttachmentResult(prompt, [], 0)

    prompt_words = {w.lower() for w in _IDENT_RE.findall(prompt)}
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

            if slice_spec is not None:
                s_i, e_i = slice_spec
                e_i = min(len(all_lines), e_i)
                body = "\n".join(f"L{idx}: {all_lines[idx - 1]}" for idx in range(s_i, e_i + 1))
                blocks.append(f"--- File: {rel}:{s_i}-{e_i} ---\n{body}")
                attached.append((p, max(0, e_i - s_i + 1), True))
                tokens_saved += max(0, (len(raw_bytes) - len(body.encode("utf-8"))) // 4)
            elif sym_spec is not None and p.suffix.lower() == ".py":
                found = _extract_python_symbol(full_text, sym_spec)
                if found is not None:
                    s_ln, e_ln, body = found
                    blocks.append(f"--- File: {rel}#{sym_spec} (L{s_ln}-{e_ln}) ---\n{body}")
                    attached.append((p, e_ln - s_ln + 1, True))
                    tokens_saved += max(0, (len(raw_bytes) - len(body.encode("utf-8"))) // 4)
                    continue
                # Fallback to bounded slice if symbol not found
                truncated = len(raw_bytes) > max_bytes_per_file
                text = raw_bytes[:max_bytes_per_file].decode("utf-8", errors="replace")
                blocks.append(f"--- File: {rel} ---\n{text}")
                attached.append((p, len(text.splitlines()), truncated))
            elif p.suffix.lower() == ".py" and len(all_lines) > 180:
                outline = _python_ast_outline(full_text, prompt_words)
                blocks.append(f"--- File: {rel} (AST condensed from {len(all_lines)} lines) ---\n{outline}")
                attached.append((p, len(outline.splitlines()), True))
                tokens_saved += max(0, (len(raw_bytes) - len(outline.encode("utf-8"))) // 4)
            else:
                truncated = len(raw_bytes) > max_bytes_per_file
                text = raw_bytes[:max_bytes_per_file].decode("utf-8", errors="replace")
                note = " (truncated)" if truncated else ""
                blocks.append(f"--- File: {rel}{note} ---\n{text}")
                attached.append((p, len(text.splitlines()), truncated))
        except Exception:
            continue

    if not blocks:
        return SurgicalAttachmentResult(prompt, [], 0)
    return SurgicalAttachmentResult(
        f"{prompt}\n\nAttached files:\n" + "\n\n".join(blocks),
        attached,
        tokens_saved,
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


def scout_candidate_targets(prompt: str, workdir: Path, max_hits: int = 4) -> list[CandidateTarget]:
    """Zero-token local scout (<25ms) matching code/path terms to files and Python symbols."""
    explicit_terms, plain_keywords = _extract_query_terms(prompt)
    if not explicit_terms and not plain_keywords:
        return []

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

    hits: list[CandidateTarget] = []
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

        if p.suffix.lower() == ".py":
            try:
                src = p.read_text(encoding="utf-8", errors="ignore")
                total_toks = max(50, len(src) // 4)
                tree = ast.parse(src)
                py_sym_hits = 0
                candidates: list[tuple[str, int, int]] = []
                for node in tree.body:
                    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                        e_ln = int(getattr(node, "end_lineno", node.lineno) or node.lineno)
                        candidates.append((node.name, int(node.lineno), e_ln))
                    elif isinstance(node, ast.ClassDef):
                        e_ln = int(getattr(node, "end_lineno", node.lineno) or node.lineno)
                        candidates.append((node.name, int(node.lineno), e_ln))
                        for sub in node.body:
                            if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                                se = int(getattr(sub, "end_lineno", sub.lineno) or sub.lineno)
                                candidates.append((f"{node.name}.{sub.name}", int(sub.lineno), se))

                for sym_name, s_ln, e_ln in candidates:
                    n_low = sym_name.lower()
                    sym_segs = _split_ident_segments(sym_name)
                    sym_only = 0
                    for ct in explicit_terms:
                        ct_segs = _split_ident_segments(ct)
                        if ct == n_low:
                            sym_only += 12
                        elif ct_segs and ct_segs <= sym_segs:
                            sym_only += 8
                        elif ct in sym_segs and ct not in _STOPWORDS:
                            sym_only += 5
                    for kw in plain_keywords:
                        if kw == n_low:
                            sym_only += 7
                        elif kw in sym_segs:
                            sym_only += 4
                    if sym_only >= 6 or (sym_only >= 4 and file_score >= 3):
                        slice_toks = max(20, (e_ln - s_ln + 1) * 10)
                        hits.append(
                            CandidateTarget(
                                rel_path=rel,
                                symbol=sym_name,
                                start_line=s_ln,
                                end_line=e_ln,
                                score=file_score + sym_only,
                                est_saved_tokens=max(0, total_toks - slice_toks),
                            )
                        )
                        py_sym_hits += 1
                if py_sym_hits == 0 and file_score >= 7:
                    line_count = len(src.splitlines()) or 80
                    hits.append(
                        CandidateTarget(
                            rel_path=rel,
                            symbol="",
                            start_line=1,
                            end_line=min(line_count, 80),
                            score=file_score,
                            est_saved_tokens=max(0, total_toks - 600),
                        )
                    )
            except Exception:
                pass
        elif file_score >= 6:
            hits.append(CandidateTarget(rel_path=rel, symbol="", start_line=1, end_line=80, score=file_score, est_saved_tokens=500))

    hits.sort(key=lambda h: h.score, reverse=True)
    return hits[:max_hits]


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


def format_diet_report(stats: dict[str, int] | None) -> str:
    d = stats or {}
    lean = int(d.get("lean_saved_tokens") or 0)
    cache = int(d.get("cache_read_tokens") or 0)
    slc = int(d.get("slice_saved_tokens") or 0)
    loc = int(d.get("local_intercept_saved_tokens") or 0)
    ho = int(d.get("handoff_saved_tokens") or 0)
    tot = lean + cache + slc + loc + ho
    lines = [
        "\033[1mToken Diet Ledger\033[0m",
        "\033[2m" + ("─" * 48) + "\033[0m",
        f"  \033[36mlean skill strip:\033[0m    {lean:>9,} tok",
        f"  \033[32mkv cache hits:\033[0m       {cache:>9,} tok",
        f"  \033[33msurgical slicing:\033[0m    {slc:>9,} tok",
        f"  \033[35mlocal intercepts:\033[0m    {loc:>9,} tok",
        f"  \033[34mhandoff compactions:\033[0m {ho:>9,} tok",
        "\033[2m" + ("─" * 48) + "\033[0m",
        f"  \033[1;32mtotal saved:\033[0m         {tot:>9,} tok",
    ]
    return "\n".join(lines)
