"""Pointer -> bytes: blob and tree objects, line and symbol views, repo files through git, refs and derived outputs.

Every view is stored as a blob of its own (created_by "view"), so views are addressable and dedupe too. The Resolved
result names the hash of the bytes returned: that hash is what a read-set records.
"""
from __future__ import annotations

import subprocess
from dataclasses import dataclass, field, replace
from pathlib import Path

from rat.ptr import hashing
from rat.ptr.errors import PtrError
from rat.ptr.objects import ObjectStore, default_workdir
from rat.ptr.pointer import Pointer, format_pointer, parse_pointer

_MULTILANG = ("typescript", "javascript", "rust", "go")
_TEXT_SUFFIXES = (".md", ".txt", ".rst")


@dataclass(frozen=True)
class Resolved:
    oid: str                    # hash of the bytes actually returned (a view has its own blob oid)
    base_oid: str               # hash of the whole object before the view
    kind: str
    data: bytes
    source: str                 # canonical pinned pointer text (short ids)
    detail: dict = field(default_factory=dict)


def as_pointer(ptr: Pointer | str) -> Pointer:
    return ptr if isinstance(ptr, Pointer) else parse_pointer(ptr)


def _git(workdir: Path, *args: str) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(["git", "-C", str(workdir), *args], capture_output=True, timeout=30)
    except (OSError, subprocess.SubprocessError) as exc:
        raise PtrError("NOT_A_REPO", f"git failed: {exc}") from exc


def _symbol_names(text: str, language: str) -> list[str]:
    if language in _MULTILANG:
        from rat.multilang_slicer import parse_multilang_symbols

        return [s.qualname for s in parse_multilang_symbols(text, language)][:20]
    import ast

    try:
        tree = ast.parse(text)
    except SyntaxError:
        return []
    defs = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
    return [n.name for n in ast.walk(tree) if isinstance(n, defs)][:20]


def _symbol_span(text: str, symbol: str, path_hint: str) -> tuple[int, int]:
    from rat.multilang_slicer import detect_language, extract_multilang_symbol
    from rat.token_diet_surgical import _extract_python_symbol

    language = detect_language(path_hint) if path_hint else "text"
    tries = [language] if language in _MULTILANG or language == "python" else ["python", *_MULTILANG]
    for lang in tries:
        span = _extract_python_symbol(text, symbol) if lang == "python" else extract_multilang_symbol(text, symbol, lang)
        if span:
            return span[0], span[1]
    names = _symbol_names(text, tries[0])
    raise PtrError("NOT_FOUND", f"no symbol {symbol!r}", {"symbols": names})


def _view(store: ObjectStore, base: Resolved, ptr: Pointer, path_hint: str) -> Resolved:
    if not ptr.lines and not ptr.symbol:
        return base
    lines = base.data.splitlines(keepends=True)
    if ptr.lines:
        a, b = ptr.lines
        if a > len(lines):
            raise PtrError("BAD_PTR", f"line {a} is past the end ({len(lines)} lines)", {"lines": len(lines)})
    else:
        a, b = _symbol_span(base.data.decode("utf-8", "replace"), ptr.symbol or "", path_hint)
    kind = base.kind if base.kind != "tree" else "text"
    view_oid = store.put_blob(b"".join(lines[a - 1:b]), kind, created_by="view", source=path_hint)
    return replace(base, oid=view_oid, data=store.get(view_oid), detail={**base.detail, "lines": [a, min(b, len(lines))]})


def _object(store: ObjectStore, ptr: Pointer) -> Resolved:
    first, *names = ptr.target.split("/") if ptr.scheme == "tree" else [ptr.target]
    oid = top = store.resolve_prefix(first)
    walked = ""
    for name in names:
        entries = {e[0]: e for e in store.tree_entries(oid)}
        if name not in entries:
            raise PtrError("NOT_FOUND", f"no entry {name!r} in tree {walked or hashing.short_id(oid)}",
                           {"entries": sorted(entries)[:20]})
        oid, walked = entries[name][2], f"{walked}/{name}" if walked else name
    info = store.info(oid)
    data = store.get(oid)
    store.touch(oid)
    short = replace(ptr, target="/".join([hashing.short_id(top), *names]))
    base = Resolved(oid, oid, info.kind or info.type, data, format_pointer(replace(short, lines=None, symbol=None)),
                    {"path": walked} if walked else {})
    hint = walked or info.source.removeprefix("repo:").rpartition("@")[0] or info.title
    return replace(_view(store, base, ptr, hint), source=format_pointer(short))


def _inside(workdir: Path, rel: str) -> Path:
    root = workdir.resolve()
    full = (root / rel).resolve()
    if full != root and root not in full.parents:
        raise PtrError("DENIED", f"{rel} is outside the workdir {root}")
    return full


def _repo(store: ObjectStore, ptr: Pointer, workdir: Path) -> Resolved:
    full = _inside(workdir, ptr.target)
    kind = "text" if full.suffix.lower() in _TEXT_SUFFIXES else "code"
    if ptr.at == "wt":
        try:
            data = full.read_bytes()
        except OSError as exc:
            raise PtrError("NOT_FOUND", f"cannot read {ptr.target}: {exc.strerror}") from exc
        oid = store.put_blob(data, kind, source=f"repo:{ptr.target}@wt")
        head = _git(workdir, "rev-parse", "HEAD")
        detail = {"head": head.stdout.decode().strip() if head.returncode == 0 else None, "wt_oid": oid}
        at = "wt"
    else:
        # Any tree-ish: a commit, or a tree object such as rat.worktree.snapshot_tree's (uncommitted work included).
        check = _git(workdir, "rev-parse", "--verify", "--quiet", f"{ptr.at}^{{tree}}")
        if check.returncode != 0:
            inside = _git(workdir, "rev-parse", "--git-dir").returncode == 0
            raise PtrError("NOT_FOUND" if inside else "NOT_A_REPO",
                           f"no commit or tree {ptr.at}" if inside else f"{workdir} is not in a git repo")
        tree = check.stdout.decode().strip()
        top = _git(workdir, "rev-parse", "--show-toplevel").stdout.decode().strip()
        rel = full.relative_to(Path(top).resolve()).as_posix() if top else ptr.target
        oid = store.repo_map_get(tree, rel)
        if oid is None:
            out = _git(workdir, "cat-file", "blob", f"{tree}:{rel}")
            if out.returncode != 0:
                raise PtrError("NOT_FOUND", f"{ptr.target} is not in {ptr.at}")
            oid = store.put_blob(out.stdout, kind, source=f"repo:{ptr.target}@{ptr.at}")
            store.repo_map_put(tree, rel, oid)
        detail, at = {"tree": tree}, ptr.at
    info = store.info(oid)
    base = Resolved(oid, oid, info.kind or kind, store.get(oid), format_pointer(replace(ptr, lines=None, symbol=None, at=at)),
                    detail)
    view = _view(store, base, ptr, ptr.target)
    return replace(view, source=format_pointer(replace(ptr, at=at)))


def _ref(store: ObjectStore, ptr: Pointer) -> Resolved:
    current = store.ref_get(ptr.target)
    if ptr.at:
        oid = store.resolve_prefix(ptr.at)
    elif current is None:
        raise PtrError("NOT_FOUND", f"no ref {ptr.target}")
    else:
        oid = current
    info = store.info(oid)
    store.touch(oid)
    return Resolved(oid, oid, info.kind or info.type, store.get(oid),
                    f"ptr://ref/{ptr.target}@{hashing.short_id(oid)}", {"current": current})


def _derived(store: ObjectStore, ptr: Pointer) -> Resolved:
    fn, version, prefix = ptr.target.split("/", 2)
    source = store.resolve_prefix(prefix)
    out = store.derived_latest(fn, int(version[1:]), source)
    if out is None:
        raise PtrError("NOT_FOUND", f"no {fn}/{version} of {hashing.short_id(source)} yet")
    info = store.info(out)
    return Resolved(out, out, info.kind or "text", store.get(out),
                    f"ptr://derived/{fn}/{version}/{hashing.short_id(source)}", {"input": source})


def resolve(store: ObjectStore, ptr: Pointer | str, *, workdir: Path | None = None) -> Resolved:
    """The bytes `ptr` names. workdir (repo pointers) defaults to RAT_PTR_WORKDIR, else the current folder."""
    p = as_pointer(ptr)
    if p.scheme in ("blob", "tree"):
        return _object(store, p)
    if p.scheme == "repo":
        return _repo(store, p, Path(workdir) if workdir else default_workdir())
    if p.scheme == "ref":
        return _ref(store, p)
    return _derived(store, p)
