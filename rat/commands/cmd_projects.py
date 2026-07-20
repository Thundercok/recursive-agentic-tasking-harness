"""/projects: read-only cross-repo file browser with path confinement and .env/secret file blocking."""
from __future__ import annotations

import os
from pathlib import Path

from rat.commands.find_file import SKIP_DIRS, project_files
from rat.commands.helpers import _catalog_projects, _short_cwd_for
from rat.commands.registry import command, interactive
from rat.commands.types import CommandContext, CommandResult
from rat.picker import fuzzy_match_score, inline_select_async
from rat.ui.text import visible_controls
from rat.style import BOLD, C_ACCENT, C_ERROR, C_MUTED, C_WARN, RESET

_SAFE_ENV_TEMPLATES = {".env.example", ".env.sample", ".env.template", ".env.schema"}
_SECRET_EXTS = {".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".kdbx"}
_SECRET_EXACT_NAMES = {
    ".npmrc",
    ".pypirc",
    ".netrc",
    ".pgpass",
    ".htpasswd",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "id_dsa",
    "credentials.json",
    "secrets.json",
    "secrets.yaml",
    "secrets.yml",
    "service-account.json",
}
_DEFAULT_MAX_LINES = 200


def is_blocked_secret_path(rel_or_path: str | Path) -> bool:
    """Return True if a relative/project path points at .env or credential/secret material."""
    parts = Path(rel_or_path).parts
    for part in parts:
        low = part.lower()
        if low in _SAFE_ENV_TEMPLATES:
            continue
        if low.startswith(".env") or low.endswith(".env"):  # .env, .env.local, direnv's .envrc ...
            return True
        if low in _SECRET_EXACT_NAMES or low.startswith(("id_rsa", "id_ed25519", "id_ecdsa")):
            return True
        if Path(low).suffix in _SECRET_EXTS:
            return True
        if ("secret" in low or "credential" in low) and Path(low).suffix in {
            ".json", ".yaml", ".yml", ".toml", ".ini", ".conf", ".txt", ""
        }:
            return True
        if "token" in low and Path(low).suffix == ".json":
            return True
    return False


def known_projects(ctx: CommandContext) -> list[tuple[str, Path]]:
    """Return deduplicated `(project_id, resolved_root)` pairs from catalog + discovered projects."""
    seen: set[Path] = set()
    out: list[tuple[str, Path]] = []
    for pid, root in _catalog_projects():
        res = root.resolve()
        if res.is_dir() and res not in seen:
            seen.add(res)
            out.append((pid, res))
    for p in ctx.engine.store.discover_projects(ctx.sessions.state):
        res = p.resolve()
        if res.is_dir() and res not in seen:
            seen.add(res)
            out.append((res.name, res))
    if ctx.cwd.resolve().is_dir() and ctx.cwd.resolve() not in seen:
        seen.add(ctx.cwd.resolve())
        out.append((ctx.cwd.name, ctx.cwd.resolve()))
    return out


def _resolve_known_project(query: str, ctx: CommandContext) -> tuple[str, Path] | None:
    pool = known_projects(ctx)
    if not pool:
        return None
    q = query.strip()
    if q.isdigit():
        idx = int(q) - 1
        return pool[idx] if 0 <= idx < len(pool) else None
    low = q.lower()
    for pid, root in pool:
        if pid.lower() == low or root.name.lower() == low:
            return pid, root
    best: tuple[int, tuple[str, Path]] | None = None
    for pid, root in pool:
        sc = fuzzy_match_score(q, f"{pid} {root.name}")
        if sc is not None and (best is None or sc > best[0]):
            best = (sc, (pid, root))
    return best[1] if best else None


def _split_line_range(raw_path: str) -> tuple[str, int | None, int | None]:
    if ":" not in raw_path:
        return raw_path, None, None
    base, span = raw_path.rsplit(":", 1)
    if not base:
        return raw_path, None, None
    if "-" in span:
        a, b = span.split("-", 1)
        if a.isdigit() and b.isdigit():
            lo, hi = sorted((max(1, int(a)), max(1, int(b))))  # :6-4 means lines 4 to 6, not nothing
            return base, lo, hi
    elif span.isdigit():
        ln = max(1, int(span))
        return base, max(1, ln - 25), ln + 35
    return raw_path, None, None


def _safe_target(root: Path, rel_arg: str) -> tuple[Path | None, str | None]:
    root_res = root.resolve()
    cand_rel = rel_arg.strip()
    if not cand_rel or cand_rel in (".", "./"):
        return root_res, None
    if Path(cand_rel).is_absolute():
        return None, "absolute paths are blocked — use a path relative to the project root"
    try:
        resolved = (root_res / cand_rel).resolve()
    except OSError as exc:
        return None, str(exc)
    if not resolved.is_relative_to(root_res):
        return None, f"path escapes project root `{root_res.name}`"
    rel = resolved.relative_to(root_res)
    if is_blocked_secret_path(rel) or is_blocked_secret_path(cand_rel):
        return None, f"blocked secret/env file: {rel}"
    return resolved, None


def _list_safe_dir(root: Path, directory: Path) -> list[str]:
    entries: list[str] = []
    try:
        children = sorted(directory.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
    except OSError:
        return entries
    root_res = root.resolve()
    for child in children:
        if child.name in SKIP_DIRS:
            continue
        try:
            rel = child.resolve().relative_to(root_res)
        except (OSError, ValueError):
            continue
        if is_blocked_secret_path(rel):
            continue
        entries.append(f"{rel}/" if child.is_dir() else str(rel))
    return entries


def _print_file_preview(root: Path, target: Path, start: int | None, end: int | None) -> None:
    rel = target.relative_to(root.resolve())
    try:
        raw = target.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        print(f"{C_ERROR}  cannot read {rel}: {exc}{RESET}")
        return
    if "\x00" in raw[:4096]:
        print(f"{C_WARN}  binary file skipped: {rel}{RESET}")
        return
    lines = raw.splitlines()
    total = len(lines)
    if start is not None and start > total:  # printed an empty "L51–10 of 10" block before
        print(f"{C_WARN}  {root.name}/{rel} has {total} lines; nothing at line {start}{RESET}")
        return
    s_idx = (start - 1) if start is not None else 0
    e_idx = min(total, end) if end is not None else min(total, s_idx + _DEFAULT_MAX_LINES)
    s_idx = max(0, min(s_idx, total))
    print(f"\n  {BOLD}{C_ACCENT}{root.name}/{rel}{RESET}  {C_MUTED}(L{s_idx + 1}–{e_idx} of {total} · read-only){RESET}")
    for i in range(s_idx, e_idx):
        print(f"  {C_MUTED}{i + 1:>4} │{RESET} {visible_controls(lines[i])}")  # another repo's file: no escapes
    if e_idx < total and end is None:
        print(f"  {C_MUTED}… {total - e_idx} more lines (`/projects {root.name} {rel}:{e_idx + 1}-{min(total, e_idx + _DEFAULT_MAX_LINES)}`){RESET}")


@command("/projects", args=("/projects",))
def _cmd_projects(line: str, ctx: CommandContext) -> CommandResult | None:
    rest = line[9:].strip()
    if not rest:
        pool = known_projects(ctx)
        if not pool:
            print(f"{C_MUTED}  no known projects yet (use `/p add <path>`){RESET}")
            return CommandResult()
        print(f"{BOLD}Projects{RESET}  {C_MUTED}(read-only browser: `/projects <id> [path]`){RESET}")
        for idx, (pid, root) in enumerate(pool, 1):
            cur_mark = f"{C_ACCENT}▸{RESET}" if root == ctx.cwd.resolve() else " "
            print(f"  {cur_mark} {C_MUTED}{idx:>2}.{RESET} {pid:<22} {C_MUTED}{_short_cwd_for(root)}{RESET}")
        return CommandResult()

    parts = rest.split(maxsplit=1)
    proj_hit = _resolve_known_project(parts[0], ctx)
    if proj_hit is None:
        print(f"{C_ERROR}  unknown project `{parts[0]}` (run `/projects` to list){RESET}")
        return CommandResult()
    pid, root = proj_hit
    if len(parts) == 1:
        entries = _list_safe_dir(root, root)
        print(f"  {BOLD}{pid}{RESET}  {C_MUTED}({_short_cwd_for(root)}){RESET}")
        for item in entries[:60]:
            print(f"    {item}")
        if len(entries) > 60:
            print(f"  {C_MUTED}… +{len(entries) - 60} more entries{RESET}")
        return CommandResult()

    raw_path, start, end = _split_line_range(parts[1].strip())
    target, err = _safe_target(root, raw_path)
    if err is not None or target is None:
        print(f"{C_ERROR}  {err or 'invalid path'}{RESET}")
        return CommandResult()
    if not target.exists():
        print(f"{C_WARN}  not found in {pid}: {raw_path}{RESET}")
        return CommandResult()
    if target.is_dir():
        entries = _list_safe_dir(root, target)
        rel_dir = "." if target == root.resolve() else str(target.relative_to(root.resolve()))
        print(f"  {BOLD}{pid}/{rel_dir}{RESET}")
        for item in entries[:80]:
            print(f"    {item}")
        if len(entries) > 80:  # the top level said so; a subfolder cut at 80 without a word
            print(f"  {C_MUTED}… +{len(entries) - 80} more entries{RESET}")
        return CommandResult()

    _print_file_preview(root, target, start, end)
    return CommandResult()


@interactive("/projects")
async def _ia_projects(line: str, ctx: CommandContext) -> CommandResult:
    pool = known_projects(ctx)
    if not pool:
        print(f"{C_MUTED}  no known projects yet (use `/p add <path>`){RESET}")
        return CommandResult()

    p_items = [
        (str(root), f"{'▸ ' if root == ctx.cwd.resolve() else '  '}{pid:<24} {C_MUTED}{_short_cwd_for(root)}{RESET}")
        for pid, root in pool
    ]
    picked_proj, _ = await inline_select_async("projects (read-only)", p_items)
    if not picked_proj:
        return CommandResult()
    root = Path(picked_proj).resolve()
    files = [f for f in project_files(root) if not is_blocked_secret_path(f)]
    if not files:
        print(f"{C_MUTED}  no readable files in {root.name}{RESET}")
        return CommandResult()
    f_items = [(f, f"  {f}") for f in files[:2000]]
    picked_file, _ = await inline_select_async(f"{root.name} · pick file (read-only)", f_items)
    if not picked_file:
        return CommandResult()
    target, err = _safe_target(root, picked_file)
    if err is not None or target is None:
        print(f"{C_ERROR}  {err or 'invalid path'}{RESET}")
        return CommandResult()
    _print_file_preview(root, target, None, None)
    return CommandResult()
