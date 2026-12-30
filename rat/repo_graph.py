"""The graph the web app opens a project with: its parts and their files, when each was last changed, and in one plain
line what each part is for. The structure comes from git and costs no tokens; the lines are asked of the cheapest model once."""
from __future__ import annotations

import ast
import json
import re
import subprocess
import tempfile
from collections import Counter, defaultdict
from pathlib import Path
from typing import Callable

from rat.archive import _safe_redact
from rat.jsonio import atomic_write_json, read_json_dict
from rat.project_map import _IGNORE_DIRS
from rat.store import WorkspaceStore, project_slug

MAX_FILES = 3000  # of one part; the map folds what does not fit on a level, so this only stops a folder of data
MAX_PARTS = 18
MAX_LINKS = 20_000  # only stops a repository of generated code
COMMITS = 400
_SWEEP = 3  # a commit that touched more parts than this says nothing about one of them
_DOC = re.compile(r'^(?:#!.*\n|#.*\n|\s)*(?:"""|\'\'\')\s*(.+?)(?:"""|\'\'\'|\n\s*\n|(?<=[.!?])\s)', re.DOTALL)
_HEADING = re.compile(r"(?m)^#\s+(.+)$")
_JS_SUFFIXES = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", ".cjs", ".cts")
_JS_IMPORT = re.compile(r"""(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)""")


def _git(root: Path, *args: str) -> str:
    try:
        out = subprocess.run(["git", "-C", str(root), "-c", "core.quotePath=false", *args], capture_output=True, text=True,
                             encoding="utf-8", errors="replace", timeout=15, check=False)
    except (OSError, subprocess.SubprocessError):
        return ""
    return out.stdout if out.returncode == 0 else ""


def _files(root: Path) -> list[str]:
    listed = _git(root, "ls-files", "--cached", "--others", "--exclude-standard").splitlines()
    return [f for f in listed if not any(p.startswith(".") or p in _IGNORE_DIRS for p in f.split("/")) and (root / f).is_file()]


def _parts(files: list[str]) -> dict[str, list[str]]:
    """Folder -> its files; "" holds the files at the top. A folder of three or more folders opens, the fullest first."""
    top: dict[str, list[str]] = defaultdict(list)
    for f in files:
        top[f.split("/")[0] if "/" in f else ""].append(f)
    top.setdefault("", [])
    out = dict(top)
    for name in sorted((n for n in top if n), key=lambda n: -len(top[n])):
        inner: dict[str, list[str]] = defaultdict(list)
        for f in top[name]:
            bits = f.split("/")
            inner[f"{name}/{bits[1]}" if len(bits) > 2 else name].append(f)
        inside = [k for k in inner if k != name]
        if len(inside) >= 3 and len(out) + len(inside) <= MAX_PARTS:
            out |= {name: inner.get(name, []), **{k: inner[k] for k in inside}}
    return out


def _label(part: str) -> str:
    word = part.split("/")[-1].replace("_", " ").replace("-", " ")
    return word if any(c.isupper() for c in word) else word[:1].upper() + word[1:]


def _kept(store: WorkspaceStore, root: Path) -> Path:
    return store.cfg.state_dir / "repo_graphs" / f"{project_slug(root)}.json"


def _resolve_py(src: str, module: str | None, level: int, file_set: set[str]) -> list[str]:
    bases: list[str] = []
    if level > 0:
        cur = Path(src).parent
        for _ in range(level - 1):
            cur = cur.parent
        prefix = "" if str(cur) == "." else cur.as_posix()
        rel = module.replace(".", "/") if module else ""
        joined = f"{prefix}/{rel}".strip("/")
        bases.append(joined)
    elif module:
        bases.append(module.replace(".", "/"))
    hits: list[str] = []
    for b in bases:
        if not b:
            continue
        for cand in (f"{b}.py", f"{b}/__init__.py"):
            if cand in file_set:
                hits.append(cand)
                break
    return hits


def _resolve_js(src: str, spec: str, file_set: set[str]) -> str | None:
    if not spec.startswith("."):
        return None
    base = (Path(src).parent / spec).as_posix()
    parts: list[str] = []
    for seg in base.split("/"):
        if not seg or seg == ".":
            continue
        if seg == "..":
            if parts:
                parts.pop()
            else:
                return None
        else:
            parts.append(seg)
    norm = "/".join(parts)
    cands = [norm, *(f"{norm}{ext}" for ext in _JS_SUFFIXES), *(f"{norm}/index{ext}" for ext in _JS_SUFFIXES)]
    # Also handle TypeScript ESM `.js` imports pointing at `.ts`/`.tsx` sources
    if norm.endswith(".js"):
        stem = norm[:-3]
        cands.extend([f"{stem}.ts", f"{stem}.tsx", f"{stem}.mts"])
    for c in cands:
        if c in file_set:
            return c
    return None


def _py_imports(text: str) -> list[list] | None:
    """The import statements of a Python file, as [module, level, [names]] ([name, 0, []] for `import name`); None when
    it does not parse. Kept as written, not resolved: which files they reach depends on the files there are now."""
    try:
        tree = ast.parse(text)
    except (SyntaxError, ValueError):
        return None
    out: list[list] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            out.extend([alias.name, 0, []] for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            out.append([node.module, node.level, [a.name for a in node.names if a.name != "*"]])
    return out


def _links(root: Path, files: list[str], seen: dict | None = None) -> list[list[str]]:
    """Static import edges [from_file, to_file] between tracked source files in this repo. `seen` keeps each Python
    file's imports by [mtime_ns, size], so a file is parsed again only when it changed (it held 1.4 s of 1.5 s)."""
    file_set = set(files)
    edges: set[tuple[str, str]] = set()
    seen = {} if seen is None else seen
    # Scan non-test, non-doc code first so large test/doc folders never starve real module edges
    ordered = sorted(files, key=lambda p: (1 if p.split("/")[0] in {"tests", "docs", "evals"} else 0, p))
    for f in ordered:
        if len(edges) >= MAX_LINKS:
            break
        suffix = Path(f).suffix
        if suffix == ".py":
            try:
                st = (root / f).stat()
            except OSError:
                continue
            stamp = [st.st_mtime_ns, st.st_size]
            kept = seen.get(f)
            if isinstance(kept, dict) and kept.get("stamp") == stamp:
                found = kept.get("imports")
            else:
                text = _text(root / f)
                found = _py_imports(text) if text else None
                seen[f] = {"stamp": stamp, "imports": found}
            for module, level, names in found or ():
                for target in _resolve_py(f, module, level, file_set):
                    if target != f:
                        edges.add((f, target))
                for name in names:  # `from pkg import submod`
                    sub = f"{module}.{name}" if module else name
                    for target in _resolve_py(f, sub, level, file_set):
                        if target != f:
                            edges.add((f, target))
        elif suffix in _JS_SUFFIXES:
            text = _text(root / f)
            if not text:
                continue
            for m in _JS_IMPORT.finditer(text):
                spec = m.group(1) or m.group(2)
                if not spec:
                    continue
                target = _resolve_js(f, spec, file_set)
                if target and target != f:
                    edges.add((f, target))
    return [[a, b] for a, b in sorted(edges)[:MAX_LINKS]]


def repo_graph(store: WorkspaceStore, root: Path) -> dict:
    all_files = _files(root)
    parts = _parts(all_files)
    home = {f: p for p, fs in parts.items() for f in fs}
    changed: dict[str, int] = {}
    last: dict[str, dict] = {}
    for block in _git(root, "log", f"-n{COMMITS}", "--no-merges", "--name-only", "--format=%x00%ct%x09%s").split("\0")[1:]:
        head, _, names = block.partition("\n")
        at, _, subject = head.partition("\t")
        touched = {home[f] for f in names.splitlines() if f in home}
        for f in names.splitlines():
            if f in home:
                changed.setdefault(f, int(at))
        for p in touched:
            last.setdefault(p, {"subject": _safe_redact(subject) if len(touched) <= _SWEEP else "", "at": int(at)})
    for f in _git(root, "diff", "--no-ext-diff", "--no-color", "--name-only", "HEAD").splitlines():  # changed, and not committed yet
        if f in home and (root / f).is_file():
            at = int((root / f).stat().st_mtime)
            changed[f] = max(at, changed.get(f, 0))
            if at > last.get(home[f], {"at": 0})["at"]:
                last[home[f]] = {"subject": "", "at": at}
    names = [_label(p) for p in parts]
    said = read_json_dict(_kept(store, root))
    about = said.get("parts") if isinstance(said.get("parts"), dict) else {}
    return {
        "available": True,
        "project": root.name,
        "about": said.get("project") or "",
        "explained": bool(said),
        "parts": [{
            "id": p,
            "label": (p if names.count(_label(p)) > 1 and "/" in p else _label(p)) if p else root.name,  # "src/tools" beside "Tools"
            "parent": None if not p else p.split("/")[0] if "/" in p else "",
            "about": about.get(p, ""),
            "fileCount": len(fs),
            "files": [[f, changed.get(f, 0), *_glance(root / f)] for f in sorted(fs, key=lambda f: (-changed.get(f, 0), f))[:MAX_FILES]],
            "last": last.get(p) or {"subject": "", "at": 0},
        } for p, fs in parts.items()],
        "links": _kept_links(store, root, all_files),
    }


def _kept_links(store: WorkspaceStore, root: Path, files: list[str]) -> list[list[str]]:
    path = _kept(store, root).with_suffix(".imports.json")
    seen = read_json_dict(path)
    before = len(seen), json.dumps(seen, sort_keys=True)
    links = _links(root, files, seen)
    live = set(files)
    for gone in [f for f in seen if f not in live]:
        del seen[gone]
    if (len(seen), json.dumps(seen, sort_keys=True)) != before:
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            atomic_write_json(path, seen)
        except OSError:
            pass  # parsed again next time
    return links


_INSIDE = {".py": re.compile(r"(?m)^(?:async\s+def|def|class)\s+(?!__)\w+"), ".md": re.compile(r"(?m)^##\s+\S"),
           ".ts": (_TS := re.compile(r"(?m)^export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|interface|type|enum)\s+(\w+)")), ".tsx": _TS}
MAX_BYTES = 400_000  # a longer file is data, or made by a program


def _text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace") if path.stat().st_size <= MAX_BYTES else ""
    except OSError:
        return ""


def _glance(path: Path) -> tuple[int, str]:
    """How many things are inside a file, and what it says about itself."""
    found = _INSIDE.get(path.suffix)
    return (len(found.findall(_text(path))), _safe_redact(_hint(path)).rstrip(".")) if found else (0, "")


def inside_file(root: Path, name: str) -> list[dict]:
    """What a file is made of, for going into it: classes and functions, the methods of a class, the sections of a text."""
    path = (root / name).resolve()
    if not path.is_relative_to(root.resolve()) or path.suffix not in _INSIDE:
        return []
    text, out = _text(path), []

    def walk(body: list[ast.stmt], parent: str) -> None:
        for node in body:
            if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and not node.name.startswith("__"):
                me, doc = f"{parent}#{node.name}", " ".join((ast.get_docstring(node) or "").split("\n\n")[0].split())
                out.append({"id": me, "parent": parent, "label": node.name, "about": _safe_redact(re.split(r"(?<=[.!?])\s", doc)[0][:120])})
                if isinstance(node, ast.ClassDef):
                    walk(node.body, me)

    if path.suffix == ".py":
        try:
            walk(ast.parse(text).body, name)
        except (SyntaxError, ValueError):
            return []
    else:
        names = re.findall(r"(?m)^##\s+(.+?)\s*$", text) if path.suffix == ".md" else _TS.findall(text)
        out = [{"id": f"{name}#{i}", "parent": name, "label": re.sub(r"[*`]", "", n)[:60], "about": ""} for i, n in enumerate(names)]
    return out[:200]


def _hint(path: Path) -> str:
    """What a file says about itself: the first sentence of its docstring, or its first heading."""
    try:
        head = path.read_text(encoding="utf-8", errors="replace")[:1500]
    except OSError:
        return ""
    found = _DOC.match(head) if path.suffix == ".py" else _HEADING.search(head) if path.suffix == ".md" else None
    return " ".join(found.group(1).split())[:140] if found else ""


def _question(root: Path, parts: dict[str, list[str]], language: str) -> str:
    readme = next((f for f in parts[""] if f.lower().startswith("readme")), None)
    about = (root / readme).read_text(encoding="utf-8", errors="replace")[:1800] if readme else ""
    rows = []
    for p, fs in parts.items():
        if not p:
            continue
        if not fs:
            rows.append(f"{p}: only the folders below it")
            continue
        hints = [h for f in fs[:12] if (h := _hint(root / f))][:5]
        kinds = Counter(Path(f).suffix for f in fs).most_common(2)
        rows.append(f"{p}: files {', '.join(Path(f).name for f in fs[:8])} ({len(fs)}, mostly {kinds[0][0] or 'no suffix'})" + (f"; they say: {' | '.join(hints)}" if hints else ""))
    return _safe_redact(
        "Explain a software project to its owner, who is in a hurry and reads no jargon.\n"
        f"Write in the language {language}. For the whole project: one sentence, at most 20 words. For each part: what it is for, at most 7 words, "
        "starting with a verb, no file names, no abbreviations, no full stop.\n"
        'Answer with JSON only: {"project": "...", "parts": {"<part>": "..."}}\n\n'
        f"README:\n{about}\n\nParts:\n" + "\n".join(rows))


def ask_cheap(engine) -> Callable[[str], str]:
    """One call to the cheapest lane, in an empty folder: everything it needs is in the question."""
    def ask(prompt: str) -> str:
        with tempfile.TemporaryDirectory(prefix="rat-explain-") as empty:
            return engine.execute_once("agy-cheap", prompt, Path(empty), use_worktree=False, mode="ask").response_text or ""
    return ask


def explain(store: WorkspaceStore, root: Path, language: str, ask: Callable[[str], str]) -> dict:
    """The kept explanation of a project; asked for the first time only. {} when the answer was no explanation."""
    kept = read_json_dict(_kept(store, root))
    if kept:
        return kept
    parts = _parts(_files(root))
    answer = ask(_question(root, parts, language))
    try:
        said = json.loads(answer[answer.index("{"):answer.rindex("}") + 1])
    except ValueError:
        return {}
    if not isinstance(said, dict) or not isinstance(said.get("project"), str) or not isinstance(said.get("parts"), dict):
        return {}
    out = {"project": said["project"].strip()[:240],
           "parts": {p: t.strip().rstrip(".")[:80] for p, t in said["parts"].items() if p in parts and isinstance(t, str)}}
    _kept(store, root).parent.mkdir(parents=True, exist_ok=True)
    atomic_write_json(_kept(store, root), out)
    return out
