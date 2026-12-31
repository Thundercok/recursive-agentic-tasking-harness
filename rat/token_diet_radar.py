"""Token diet repo radar: candidate scouting, git dirty hunks and traceback references."""
from __future__ import annotations

import ast
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path
from rat.log import warn
from rat.config import load_config
from rat.jsonio import atomic_write_json
from rat.pastes import strip_pasted
from rat.multilang_slicer import (
    _INDEX_CACHE,
    CodeSymbolInfo,
    IndexedCodeFile,
    enclosing_code_symbol,
    index_multilang_file,
)
from rat.token_diet_surgical import (
    _ASCII_TOKEN_RE,
    _BACKTICK_RE,
    _CODE_EXTS,
    _STOPWORDS,
    CandidateTarget,
    _PySymbolInfo,
    _IndexedPyFile,
    _AST_INDEX_CACHE,
    _TRACEBACK_RE,
    _DIFF_HUNK_RE,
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


_AST_DIRTY: set[str] = set()


def _radar_index_path(workdir: Path, state_dir: Path | None = None) -> Path:
    base = state_dir if state_dir is not None else load_config().state_dir
    resolved = workdir.resolve()
    digest = hashlib.sha1(str(resolved).encode("utf-8")).hexdigest()[:8]
    slug = re.sub(r"[^A-Za-z0-9._-]+", "_", f"{resolved.name}_{digest}")
    return base / "radar" / f"{slug}.json"


def load_index(workdir: Path, state_dir: Path | None = None) -> int:
    """Load cached per-file AST and multilang symbol entries from `<state_dir>/radar/<slug>.json`."""
    fp = _radar_index_path(workdir, state_dir)
    if not fp.is_file():
        return 0
    try:
        data = json.loads(fp.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return 0
    if not isinstance(data, dict):
        return 0
    wkey = str(workdir)
    loaded = 0
    py_map = data.get("py")
    if isinstance(py_map, dict):
        for rel, row in py_map.items():
            if not isinstance(row, dict):
                continue
            p = workdir / rel
            try:
                st = p.stat()
            except OSError:
                continue
            if row.get("mtime_ns") != st.st_mtime_ns or row.get("size") != st.st_size:
                continue
            syms = tuple(
                _PySymbolInfo(
                    qualname=str(s["q"]),
                    short_name=str(s["s"]),
                    start_line=int(s["a"]),
                    end_line=int(s["b"]),
                    signature=str(s["g"]),
                    segs=frozenset(s.get("sg") or ()),
                    doc_words=frozenset(s.get("dw") or ()),
                    callees=frozenset(s.get("cl") or ()),
                )
                for s in row.get("syms") or ()
                if isinstance(s, dict)
            )
            _AST_INDEX_CACHE[(wkey, rel)] = _IndexedPyFile(
                mtime_ns=int(row["mtime_ns"]),
                size=int(row["size"]),
                line_count=int(row.get("lines") or 0),
                total_toks=int(row.get("toks") or 0),
                symbols=syms,
            )
            loaded += 1
    ml_map = data.get("ml")
    if isinstance(ml_map, dict):
        for rel, row in ml_map.items():
            if not isinstance(row, dict):
                continue
            p = workdir / rel
            try:
                st = p.stat()
            except OSError:
                continue
            if row.get("mtime_ns") != st.st_mtime_ns or row.get("size") != st.st_size:
                continue
            syms = tuple(
                CodeSymbolInfo(
                    qualname=str(s["q"]),
                    short_name=str(s["s"]),
                    kind=str(s.get("k") or ""),
                    start_line=int(s["a"]),
                    end_line=int(s["b"]),
                    signature=str(s["g"]),
                    segs=frozenset(s.get("sg") or ()),
                    doc_words=frozenset(s.get("dw") or ()),
                    callees=frozenset(s.get("cl") or ()),
                )
                for s in row.get("syms") or ()
                if isinstance(s, dict)
            )
            _INDEX_CACHE[(wkey, rel)] = IndexedCodeFile(
                language=str(row.get("lang") or ""),
                mtime_ns=int(row["mtime_ns"]),
                size=int(row["size"]),
                line_count=int(row.get("lines") or 0),
                total_toks=int(row.get("toks") or 0),
                symbols=syms,
            )
            loaded += 1
    return loaded


def save_index(workdir: Path, state_dir: Path | None = None) -> Path | None:
    """Atomically persist cached AST and multilang symbol entries for `workdir`."""
    wkey = str(workdir)
    py_out: dict[str, dict] = {}
    for (wk, rel), idx in list(_AST_INDEX_CACHE.items()):
        if wk != wkey:
            continue
        py_out[rel] = {
            "mtime_ns": idx.mtime_ns,
            "size": idx.size,
            "lines": idx.line_count,
            "toks": idx.total_toks,
            "syms": [
                {
                    "q": s.qualname, "s": s.short_name, "a": s.start_line, "b": s.end_line,
                    "g": s.signature, "sg": sorted(s.segs), "dw": sorted(s.doc_words), "cl": sorted(s.callees),
                }
                for s in idx.symbols
            ],
        }
    ml_out: dict[str, dict] = {}
    for (wk, rel), idx in list(_INDEX_CACHE.items()):
        if wk != wkey:
            continue
        ml_out[rel] = {
            "lang": idx.language,
            "mtime_ns": idx.mtime_ns,
            "size": idx.size,
            "lines": idx.line_count,
            "toks": idx.total_toks,
            "syms": [
                {
                    "q": s.qualname, "s": s.short_name, "k": s.kind, "a": s.start_line, "b": s.end_line,
                    "g": s.signature, "sg": sorted(s.segs), "dw": sorted(s.doc_words), "cl": sorted(s.callees),
                }
                for s in idx.symbols
            ],
        }
    fp = _radar_index_path(workdir, state_dir)
    try:
        atomic_write_json(fp, {"py": py_out, "ml": ml_out})
        _AST_DIRTY.discard(wkey)
        return fp
    except OSError:
        return None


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
    except (OSError, ValueError, SyntaxError, subprocess.SubprocessError):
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


_GIT_TTL: dict[tuple[str, str], tuple[float, object]] = {}
_FILES_TTL_S = 5.0  # git's file list changes rarely between two turns
_DIRTY_TTL_S = 2.0  # short: the last turn's edits must show up in the next turn's radar


def _ttl_cached(kind: str, workdir: Path, ttl: float, fn):
    """Reuse a git-derived result for a few seconds; two turns sent back to back ran the same git calls twice."""
    import time

    key = (kind, str(workdir))
    hit = _GIT_TTL.get(key)
    now = time.monotonic()
    if hit is not None and now - hit[0] < ttl:
        return hit[1]
    val = fn(workdir)
    _GIT_TTL[key] = (now, val)
    return val


def _git_dirty_hunks(workdir: Path) -> dict[str, list[tuple[int, int]]]:
    if not (workdir / ".git").exists():
        return {}
    out: dict[str, list[tuple[int, int]]] = {}
    diff_txt = ""
    # Fixed output format: the user's diff.noprefix / color.diff / external diff tool must not change what we parse.
    base = [
        "git", "-c", "core.quotepath=off", "diff", "--no-color", "--no-ext-diff",
        "--src-prefix=a/", "--dst-prefix=b/", "--unified=0",
    ]
    for cmd in ([*base, "HEAD"], base):
        try:
            proc = subprocess.run(cmd, cwd=str(workdir), capture_output=True, text=True, errors="replace", timeout=0.4, check=False)
            if proc.returncode == 0:
                diff_txt = proc.stdout
                break
        except (OSError, ValueError, SyntaxError, subprocess.SubprocessError):
            break
    if not diff_txt:
        return out
    cur_rel = ""
    for ln in diff_txt.splitlines():
        if ln.startswith("diff --git ") or ln.startswith("+++ /dev/null"):
            cur_rel = ""  # a new file section; a deleted file has no new-side lines
        elif ln.startswith("+++ b/"):
            cur_rel = ln[6:].strip()
        elif ln.startswith("@@ ") and cur_rel:
            m = _DIFF_HUNK_RE.match(ln)
            if m:
                s = max(1, int(m.group(1)))
                cnt = int(m.group(2) or "1")
                e = max(s, s + max(1, cnt) - 1)
                out.setdefault(cur_rel, []).append((s, e))
    return out


SCOUT_MAX_FILES = 2000


def _list_scout_files(workdir: Path) -> list[str]:
    """The project's code files (git's list in a repo). Only code files count toward the cap: the old cap of 150
    on every file meant symbols in later files of a mid-sized repo could never be found."""
    from rat.project_files import project_files

    files = [f for f in project_files(workdir) if Path(f).suffix.lower() in _CODE_EXTS]
    return files[:SCOUT_MAX_FILES]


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

    load_index(workdir)
    before_py = len(_AST_INDEX_CACHE)
    before_ml = len(_INDEX_CACHE)
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=1) as pool:  # the two git calls are independent; overlap their waits
        dirty_fut = pool.submit(_ttl_cached, "dirty", workdir, _DIRTY_TTL_S, _git_dirty_hunks)
        rel_files = _ttl_cached("files", workdir, _FILES_TTL_S, _list_scout_files)
        dirty_map = dirty_fut.result()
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

    if len(_AST_INDEX_CACHE) != before_py or len(_INDEX_CACHE) != before_ml or str(workdir) in _AST_DIRTY:
        save_index(workdir)
    hits = sorted(by_span.values(), key=lambda h: h.score, reverse=True)
    return hits[:max_hits]


def build_repo_radar(
    prompt: str,
    workdir: Path,
    recent_turns: list[object] | None = None,
    *,
    seen_targets: frozenset[tuple[str, str]] | None = None,
) -> tuple[str, list[CandidateTarget], int]:
    """Build an ultra-compact (~80 tok) silent Repo Radar block for high-confidence targets."""
    if "@" in prompt or "[PINNED SCOPE:" in prompt or "[REPO RADAR" in prompt:
        return "", [], 0
    prompt = strip_pasted(prompt)
    recent_err = ""
    if recent_turns:
        last_t = recent_turns[-1]
        if getattr(last_t, "verdict", "") in ("rejected", "low"):
            recent_err = str(getattr(last_t, "response", "") or "")
        if not recent_err and not _TRACEBACK_RE.search(prompt) and not _extract_query_terms(prompt)[0]:
            # Resumed chat turn with plain prose (no explicit code symbol, file path, backtick, or traceback):
            # skip full AST/git scouting to avoid speculative prompt noise and pre-turn latency.
            return "", [], 0
    hits = scout_candidate_targets(prompt, workdir, max_hits=4, recent_error_text=recent_err, include_ambient=False)
    strong = [h for h in hits if h.score >= 8]
    if seen_targets and strong:
        strong = [
            h
            for h in strong
            if h.source == "traceback"
            or (h.rel_path.strip().lower(), h.symbol.strip().lower()) not in seen_targets
        ]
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


def prewarm_radar_index(workdir: Path) -> None:
    """Index the project's code files on a daemon thread so the first turn's radar finds them cached.
    Cold, this took ~1.6 s on rat's own repo; the per-file caches are stat-keyed, so edits are still noticed."""
    import threading

    def _warm() -> None:
        try:
            load_index(workdir)
            for rel in _list_scout_files(workdir):
                p = workdir / rel
                if p.suffix.lower() == ".py":
                    _index_py_file(workdir, rel, p)
                elif p.is_file():
                    index_multilang_file(workdir, rel, p)
            save_index(workdir)
        except Exception:  # a warm-up must never bother the shell
            warn("radar: warm-up failed")

    threading.Thread(target=_warm, name="radar-prewarm", daemon=True).start()
