"""GitHub-aware context for projects hosted on GitHub, and for the `github` workspace (the folder named github that
holds the projects catalog, `projects.json`).

Nothing here is sent by default. A turn gets a GitHub block only when its prompt is about GitHub work (PR, CI,
workflow, issue, release, ...), so ordinary turns cost no extra tokens:
- `repo_block`: owner/name, branch and workflow files, read from `.git` and `.github/workflows` (no network).
- `ci_block`: for CI questions, the latest run on the current branch via `gh`; when it failed, its failing log lines,
  compressed locally. The agent gets the evidence without spending tokens on reading the whole log itself.
- `workspace_block`: in the github workspace, the catalogued project ids when the prompt is about projects or repos.

`RAT_GITHUB=0` turns all of it off. Every `gh` call has a timeout and any failure gives no block.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from rat.log_compressor import compress_tool_output

_REMOTE_RE = re.compile(r"github\.com[:/]+([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?/?$")
_GITHUB_TOPIC_RE = re.compile(
    r"\b(?:github|gh|pull\s+requests?|PRs?|CI|workflows?|actions?|checks?|pipelines?|issues?|releases?|"
    r"dependabot|merge|rebase)\b|#\d+",
    re.IGNORECASE,
)
_CI_RE = re.compile(
    r"\b(?:CI|CI/CD|workflows?|pipelines?|github\s+actions?|gh\s+(?:run|workflow)|"
    r"(?:build|test|lint)\s+(?:is\s+|are\s+)?(?:red|failing|failed|broken)|failing\s+(?:build|checks?))\b",
    re.IGNORECASE,
)
_FAIL_RE = re.compile(r"\b(?:fail\w*|red|broken|error\w*|why|đỏ|lỗi|hỏng|sao)\b", re.IGNORECASE)
_PROJECTS_RE = re.compile(r"\b(?:projects?|repos?|repositories|dự\s+án)\b", re.IGNORECASE)

CI_LOG_MAX_CHARS = 6000
WORKSPACE_MAX_IDS = 40
_GH_TIMEOUT_S = 15.0

Runner = Callable[..., subprocess.CompletedProcess]


@dataclass(frozen=True)
class GitHubRepo:
    owner: str
    name: str
    branch: str          # "" when HEAD is detached or unreadable
    root: Path           # the work tree root
    workflows: tuple[str, ...] = ()

    @property
    def slug(self) -> str:
        return f"{self.owner}/{self.name}"


def enabled() -> bool:
    return os.environ.get("RAT_GITHUB", "1").strip().lower() not in ("0", "false", "no", "off")


def _git_dir(start: Path) -> tuple[Path, Path] | None:
    """(work tree root, git dir) for `start`, following a `.git` file (worktrees, submodules). None outside git."""
    try:
        cur = start.resolve()
    except OSError:
        return None
    for d in (cur, *cur.parents):
        dot = d / ".git"
        if dot.is_dir():
            return d, dot
        if dot.is_file():
            try:
                text = dot.read_text(encoding="utf-8", errors="replace").strip()
            except OSError:
                return None
            if text.startswith("gitdir:"):
                g = Path(text[len("gitdir:"):].strip())
                return d, (g if g.is_absolute() else (d / g)).resolve()
            return None
    return None


def _common_dir(git_dir: Path) -> Path:
    """A linked worktree keeps its config in the main repo's git dir (named in `commondir`)."""
    cd = git_dir / "commondir"
    try:
        rel = cd.read_text(encoding="utf-8").strip()
    except OSError:
        return git_dir
    p = Path(rel)
    return (p if p.is_absolute() else git_dir / p).resolve()


def parse_remote_url(url: str) -> tuple[str, str] | None:
    m = _REMOTE_RE.search(url.strip())
    return (m.group(1), m.group(2)) if m else None


def _origin_url(config_text: str) -> str:
    """URL of remote "origin", else of the first remote, from a git config file."""
    section = ""
    urls: dict[str, str] = {}
    for raw in config_text.splitlines():
        line = raw.strip()
        if line.startswith("["):
            m = re.match(r'\[remote\s+"([^"]+)"\]', line)
            section = m.group(1) if m else ""
            continue
        if section and "=" in line:
            k, _, v = line.partition("=")
            if k.strip().lower() == "url" and section not in urls:
                urls[section] = v.strip()
    return urls.get("origin") or next(iter(urls.values()), "")


def detect_repo(workdir: Path) -> GitHubRepo | None:
    """The GitHub repository `workdir` belongs to, from the git files alone; None if it is not one."""
    found = _git_dir(workdir)
    if found is None:
        return None
    root, git_dir = found
    try:
        config = (_common_dir(git_dir) / "config").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    parsed = parse_remote_url(_origin_url(config))
    if parsed is None:
        return None
    branch = ""
    try:
        head = (git_dir / "HEAD").read_text(encoding="utf-8").strip()
        if head.startswith("ref: refs/heads/"):
            branch = head[len("ref: refs/heads/"):]
    except OSError:
        pass
    wf_dir = root / ".github" / "workflows"
    workflows: tuple[str, ...] = ()
    if wf_dir.is_dir():
        workflows = tuple(sorted(p.name for p in wf_dir.iterdir() if p.suffix in (".yml", ".yaml")))[:10]
    return GitHubRepo(parsed[0], parsed[1], branch, root, workflows)


def is_github_workspace(workdir: Path) -> bool:
    """The project named `github`: a folder called github, or one that holds the projects catalog."""
    try:
        res = workdir.resolve()
    except OSError:
        return False
    return res.name.lower() == "github" or (res / "projects.json").is_file()


def wants_github(prompt: str) -> bool:
    return bool(_GITHUB_TOPIC_RE.search(prompt or ""))


def wants_ci_log(prompt: str) -> bool:
    text = prompt or ""
    return bool(_CI_RE.search(text) and _FAIL_RE.search(text))


def repo_block(repo: GitHubRepo) -> str:
    parts = [repo.slug]
    if repo.branch:
        parts.append(f"branch {repo.branch}")
    if repo.workflows:
        parts.append("workflows: " + ", ".join(repo.workflows))
    if shutil.which("gh"):
        parts.append("`gh` CLI available")
    return "[GITHUB] " + " · ".join(parts)


def _gh(args: list[str], cwd: Path, runner: Runner) -> str | None:
    try:
        proc = runner(["gh", *args], cwd=str(cwd), capture_output=True, text=True, timeout=_GH_TIMEOUT_S,
                      stdin=subprocess.DEVNULL, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    return proc.stdout


def ci_block(repo: GitHubRepo, *, runner: Runner = subprocess.run, max_chars: int = CI_LOG_MAX_CHARS) -> str:
    """Latest CI run on the repo's branch, with the failing log lines when it failed. "" when gh can't tell."""
    if runner is subprocess.run and not shutil.which("gh"):
        return ""
    args = ["run", "list", "--limit", "1", "--json", "databaseId,status,conclusion,workflowName,headSha,displayTitle"]
    if repo.branch:
        args[2:2] = ["--branch", repo.branch]
    out = _gh(args, repo.root, runner)
    if not out:
        return ""
    try:
        runs = json.loads(out)
    except ValueError:
        return ""
    if not isinstance(runs, list) or not runs or not isinstance(runs[0], dict):
        return ""
    run = runs[0]
    run_id = run.get("databaseId")
    status = str(run.get("status") or "")
    concl = str(run.get("conclusion") or "")
    sha = str(run.get("headSha") or "")[:7]
    head = (
        f"[CI] latest run on {repo.branch or 'HEAD'}: {run.get('workflowName') or 'workflow'} #{run_id} "
        f"({sha}) {status}{'/' + concl if concl else ''}"
    )
    if concl not in ("failure", "timed_out", "startup_failure") or not isinstance(run_id, int):
        return head
    log = _gh(["run", "view", str(run_id), "--log-failed"], repo.root, runner)
    if not log:
        return head + "\n(failing log not available)"
    body = compress_tool_output(log, max_chars=max_chars, label="CI log").text.strip()
    if len(body) > max_chars:
        body = "… [earlier lines cut]\n" + body[-max_chars:]
    return f"{head}\nFailing steps (compressed by RAT):\n```text\n{body}\n```"


def workspace_block(projects: list[tuple[str, Path]], prompt: str) -> str:
    """Catalogued project ids, for prompts in the github workspace that talk about projects or name one."""
    if not projects:
        return ""
    low = (prompt or "").lower()
    # a whole word only: "rat" must not fire on "rapid" or "rather"
    named = [pid for pid, _ in projects if pid and re.search(rf"(?<![\w-]){re.escape(pid.lower())}(?![\w-])", low)]
    if not named and not _PROJECTS_RE.search(prompt or ""):
        return ""
    ids = [pid for pid, _ in projects][:WORKSPACE_MAX_IDS]
    more = len(projects) - len(ids)
    tail = f" (+{more} more)" if more > 0 else ""
    return "[WORKSPACE github] live projects: " + ", ".join(ids) + tail + " — each is a subfolder; read files there with paths relative to this folder."


def workspace_projects(workdir: Path) -> list[tuple[str, Path]]:
    """Projects of the github workspace: live entries of its `projects.json` (same format as the catalog `/projects`
    reads), else its subfolders that are git repositories."""
    root = workdir.resolve()
    catalog = root / "projects.json"
    out: list[tuple[str, Path]] = []
    if catalog.is_file():
        try:
            data = json.loads(catalog.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = {}
        base = Path(str(data.get("root_directory") or root)) if isinstance(data, dict) else root
        for p in (data.get("projects") or []) if isinstance(data, dict) else []:
            if not isinstance(p, dict) or p.get("status") != "live":
                continue
            rel = Path(str(p.get("real_path") or p.get("path") or ""))
            target = rel if rel.is_absolute() else base / rel
            if target.is_dir():
                out.append((str(p.get("id") or target.name), target))
        return out
    try:
        children = sorted(root.iterdir())
    except OSError:
        return []
    for child in children:
        if child.is_dir() and not child.name.startswith((".", "_")) and (child / ".git").exists():
            out.append((child.name, child))
    return out


def turn_block(workdir: Path, prompt: str, *, runner: Runner = subprocess.run) -> str:
    """Everything GitHub-related one turn should carry, or "" (the usual case)."""
    if not enabled() or not prompt:
        return ""
    blocks: list[str] = []
    if is_github_workspace(workdir):
        ws = workspace_block(workspace_projects(workdir), prompt)
        if ws:
            blocks.append(ws)
    if wants_github(prompt):
        repo = detect_repo(workdir)
        if repo is not None:
            blocks.append(repo_block(repo))
            if wants_ci_log(prompt):
                ci = ci_block(repo, runner=runner)
                if ci:
                    blocks.append(ci)
    return "\n".join(blocks)
