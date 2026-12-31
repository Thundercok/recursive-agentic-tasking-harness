"""Cache-pinned Zone-A repository digest and automatic correction-derived lessons.

Zero LLM tokens and zero import cycles:
  1. `build_repo_digest`: compact, byte-deterministic map of subsystems and manifests (cached by directory mtime).
  2. `maybe_record_lesson` / `load_lessons_block`: captures user pushbacks/corrections across both Web Desk and
     Terminal into `<state_dir>/lessons/<slug>.json` (max 8 concise rules per repo) so mistakes are not repeated.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from pathlib import Path

from rat.jsonio import atomic_write_json, file_lock
from rat.log import warn

MAX_LESSONS = 8
_MAX_LESSON_CHARS = 160
_DIGEST_CACHE: dict[str, tuple[int, str]] = {}
_MANIFESTS = (
    "ARCHITECTURE.md", "pyproject.toml", "package.json", "Cargo.toml",
    "go.mod", "Makefile", "tsconfig.json", "build.gradle.kts", "settings.gradle.kts",
)
_CODE_EXTS = frozenset({
    ".py", ".ts", ".tsx", ".js", ".jsx", ".kt", ".kts", ".java",
    ".rs", ".go", ".c", ".cpp", ".h", ".swift", ".rb", ".sh",
})
_SKIP_DIRS = frozenset({
    ".git", ".venv", "venv", "node_modules", "__pycache__", ".pytest_cache",
    ".ruff_cache", ".mypy_cache", ".claude", ".gemini", ".superpowers",
    ".rat", ".rat_worktrees", "dist", "dist-web", "build", "target", ".next",
})
_DIFF_B_RE = re.compile(r"^\+\+\+ b/(.+?)\s*$", re.MULTILINE)
_PATH_NOISE_RE = re.compile(r"(?:^|\s)/(?:Users|tmp|var|private)\S+")
_WORD_RE = re.compile(r"\w{3,}")
_PURE_PROFANITY_RE = re.compile(
    r"^[\s,.!?fuckshitdamnwtfhowcouldyouprettybadlỗisairồitệquángu]+$",
    re.IGNORECASE,
)


def _repo_slug(workdir: Path) -> str:
    resolved = workdir.resolve()
    digest = hashlib.sha1(str(resolved).encode("utf-8")).hexdigest()[:8]
    safe = re.sub(r"[^a-zA-Z0-9._-]+", "-", resolved.name).strip("-") or "default"
    return f"{safe}_{digest}"


def _lessons_file(state_dir: Path, workdir: Path) -> Path:
    return state_dir / "lessons" / f"{_repo_slug(workdir)}.json"


def _dir_code_summary(subdir: Path) -> tuple[int, list[str]]:
    count = 0
    samples: list[str] = []
    try:
        entries = sorted(subdir.iterdir(), key=lambda p: p.name)
    except OSError:
        return 0, []
    for entry in entries:
        if entry.name.startswith(".") or entry.name in _SKIP_DIRS:
            continue
        if entry.is_file() and entry.suffix.lower() in _CODE_EXTS:
            count += 1
            if not entry.name.startswith("__") and len(samples) < 3:
                samples.append(entry.name)
        elif entry.is_dir():
            try:
                sub_files = sorted(
                    f.name for f in entry.iterdir()
                    if f.is_file() and f.suffix.lower() in _CODE_EXTS and not f.name.startswith("__")
                )
            except OSError:
                sub_files = []
            count += len(sub_files)
            if sub_files and len(samples) < 3:
                samples.append(f"{entry.name}/{sub_files[0]}")
    return count, samples


def build_repo_digest(workdir: Path) -> str:
    """Deterministic ~150-260 token architecture digest for Zone A; empty for scratch/non-project folders."""
    if os.environ.get("RAT_REPO_DIGEST", "1").strip().lower() in ("0", "false", "no", "off"):
        return ""
    if os.environ.get("WAKEUP_NO_ASSIST") == "1":
        return ""
    try:
        root = workdir.resolve()
        st_mtime = root.stat().st_mtime_ns
    except OSError:
        return ""
    if root.name == "_inbox":
        return ""
    key = str(root)
    cached = _DIGEST_CACHE.get(key)
    if cached is not None and cached[0] == st_mtime:
        return cached[1]

    manifests = [m for m in _MANIFESTS if (root / m).is_file()]
    has_git = (root / ".git").exists()
    if not has_git and not manifests:
        _DIGEST_CACHE[key] = (st_mtime, "")
        return ""

    areas: list[str] = []
    try:
        children = sorted(root.iterdir(), key=lambda p: p.name)
    except OSError:
        return ""
    for child in children:
        if not child.is_dir() or child.name.startswith(".") or child.name in _SKIP_DIRS:
            continue
        cnt, samples = _dir_code_summary(child)
        if cnt > 0:
            ex = f": {', '.join(samples)}" if samples else ""
            areas.append(f"- {child.name}/ ({cnt} code files{ex})")
        if len(areas) >= 8:
            break
    if not areas:
        _DIGEST_CACHE[key] = (st_mtime, "")
        return ""

    lines = ["[REPO DIGEST — check these real paths first instead of broad ls/find]"]
    lines.extend(areas)
    if manifests:
        lines.append(f"Key files: {', '.join(manifests[:6])}")
    lines.append("[/REPO DIGEST]")
    block = "\n".join(lines)
    _DIGEST_CACHE[key] = (st_mtime, block)
    return block


def _clean_lesson_text(prompt: str, diff: str) -> str:
    cleaned = _PATH_NOISE_RE.sub(" ", prompt or "")
    one_line = " ".join(cleaned.strip().split())
    if len(one_line) < 15 or _PURE_PROFANITY_RE.match(one_line):
        return ""
    terms = [w for w in _WORD_RE.findall(one_line.lower()) if w not in ("fuck", "fucked", "shit", "this", "that", "bad", "pretty")]
    if len(terms) < 3:
        return ""
    if len(one_line) > _MAX_LESSON_CHARS:
        one_line = one_line[: _MAX_LESSON_CHARS - 1].rstrip() + "…"
    touched: list[str] = []
    for m in _DIFF_B_RE.finditer(diff or ""):
        base = Path(m.group(1).strip()).name
        if base and base not in touched:
            touched.append(base)
    if touched:
        scope = ", ".join(touched[:3])
        return f"{one_line} (files: {scope})"
    return one_line


def _is_duplicate_lesson(existing: list[str], candidate: str) -> bool:
    cand_toks = set(_WORD_RE.findall(candidate.lower()))
    if not cand_toks:
        return True
    for item in existing:
        it_toks = set(_WORD_RE.findall(item.lower()))
        if not it_toks:
            continue
        overlap = len(cand_toks & it_toks) / max(1, min(len(cand_toks), len(it_toks)))
        if overlap >= 0.72:
            return True
    return False


def maybe_record_lesson(workdir: Path, state_dir: Path | None, prompt: str, diff: str = "") -> bool:
    """Persist a concise correction lesson for `workdir` when the user corrected a mistake. Returns True if stored."""
    if state_dir is None or os.environ.get("RAT_AUTO_LESSONS", "1").strip().lower() in ("0", "false", "no", "off"):
        return False
    lesson = _clean_lesson_text(prompt, diff)
    if not lesson:
        return False
    fp = _lessons_file(state_dir, workdir)
    try:
        fp.parent.mkdir(parents=True, exist_ok=True)
        with file_lock(fp):
            rows: list[str] = []
            if fp.is_file():
                raw = json.loads(fp.read_text(encoding="utf-8"))
                if isinstance(raw, list):
                    rows = [str(x) for x in raw if isinstance(x, str) and x.strip()]
            if _is_duplicate_lesson(rows, lesson):
                return False
            rows.append(lesson)
            rows = rows[-MAX_LESSONS:]
            atomic_write_json(fp, rows)
        return True
    except (OSError, ValueError) as exc:
        warn("repo_memory: could not save lesson: %s", exc)
        return False


def load_lessons_block(workdir: Path, state_dir: Path | None) -> str:
    """Load saved correction lessons for `workdir` as a cache-stable Zone-A block."""
    if state_dir is None or os.environ.get("RAT_AUTO_LESSONS", "1").strip().lower() in ("0", "false", "no", "off"):
        return ""
    fp = _lessons_file(state_dir, workdir)
    if not fp.is_file():
        return ""
    try:
        raw = json.loads(fp.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return ""
    if not isinstance(raw, list):
        return ""
    items = [str(x).strip() for x in raw if isinstance(x, str) and x.strip()]
    if not items:
        return ""
    bullets = "\n".join(f"- {it}" for it in items[-MAX_LESSONS:])
    return f"[PROJECT LESSONS — past user corrections in this workspace; do not repeat]\n{bullets}\n[/PROJECT LESSONS]"


def augment_project_instructions(base_instructions: str, workdir: Path, state_dir: Path | None) -> str:
    """Combine static project instructions with invariant Repo Digest and saved Project Lessons in Zone A."""
    parts = [p.strip() for p in (base_instructions, build_repo_digest(workdir), load_lessons_block(workdir, state_dir)) if p and p.strip()]
    return "\n\n".join(parts)
