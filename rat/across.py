"""One job over many projects, from the chat called Projects:

    python -m rat.across open -- 'agent-p=<job>' '*=<job>'    a smaller chat in each project named, '*' for all of them
    python -m rat.across merge                                put what they did into the projects, after the user's yes

Each of these chats lives in its project and works in a copy of it, on a branch of its own; the project's folder is not
touched. A project with uncommitted work is left out and named. RAT commits what a chat did when it has ended. The link is
kept with the chat that opened them (`rat.children`), with "in": the copy; the copy's own links say "above": where that is.
"""
from __future__ import annotations

import os
import re
import shlex
import sys
import time
import uuid
from collections.abc import Sequence
from pathlib import Path

from rat import children, jobs, subchat
from rat.board import JOB_COPIES, known_projects, main_repo_root, projects_folder, repos_in
from rat.children import MAX_LEVELS, Links, Refused, by_agent, editing, family_of, name_of, spent
from rat.folder_lock import try_folder
from rat.store import WorkspaceStore
from rat.turn_budget import loop_token_budget
from rat.worktree import TaskWorktree, _exclude_from_git, _run_git, cleanup_worktree, has_commit

RAT_ROOT = Path(__file__).resolve().parent.parent


def holds_projects(store: WorkspaceStore, folder: Path) -> bool:
    """Is this the folder of the chat called Projects?"""
    folder = folder.resolve()
    if (folder / ".git").exists():
        return False
    return projects_folder(store.cfg, known_projects(store.load_state()), RAT_ROOT) == folder


def projects_in(folder: Path) -> dict[str, Path]:
    """The projects by name. An alias (a symlink) is the project it names, not another one."""
    out: dict[str, Path] = {}
    for p in sorted(repos_in(folder), key=lambda p: p.is_symlink()):
        if p.resolve() not in out.values():
            out[p.name] = p.resolve()
    return out


def why_not(repo: Path) -> str:
    """Why no work is started in a project now; "" when it can be."""
    if has_commit(repo) is False:
        return "it has no commit yet"
    if _run_git(repo, "symbolic-ref", "-q", "HEAD").returncode != 0:
        return "no branch is checked out"
    if _run_git(repo, "status", "--porcelain", "--untracked-files=no").stdout.strip():
        return "it has uncommitted work"
    return ""


def _branch(repo: Path) -> str:
    return _run_git(repo, "symbolic-ref", "--short", "HEAD").stdout.strip()


def _copy(repo: Path, family: str, name: str) -> tuple[Path, str]:
    """A copy of the project on a new branch. Its folder has the project's name: chats held there are found by it later."""
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:40].strip("-") or "job"
    branch, path = f"rat/{slug}-{family}", repo / JOB_COPIES / family / repo.name
    _exclude_from_git(repo, f"{JOB_COPIES}/")
    path.parent.mkdir(parents=True, exist_ok=True)
    made = _run_git(repo, "worktree", "add", "-b", branch, str(path), "HEAD")
    if made.returncode != 0:
        raise RuntimeError((made.stderr.strip().splitlines() or ["git worktree failed"])[-1])
    return path.resolve(), branch


def _jobs(folder: Path, words: Sequence[str]) -> dict[str, str]:
    """{project: job} from 'name=job' and '*=job'; a project named by itself has its own job, not that of all."""
    names, out, every = {n.lower(): n for n in projects_in(folder)}, {}, ""
    for word in words:
        who, eq, job = word.partition("=")
        who, job = who.strip(), job.strip()
        if not eq or not job:
            raise Refused(f"write each job as '<project>=<job>', not {word[:60]!r}")
        if who == "*":
            every = job
        elif who.lower() in names:
            out[names[who.lower()]] = job
        else:
            raise Refused(f"there is no project {who!r} in {folder}; there are: {', '.join(names.values())}")
    if every:
        out = {n: out.get(n, every) for n in names.values()}
    if not out:
        raise Refused("no job was given")
    return out


def tidy(links: Links) -> None:
    """Take away the copies of chats that were stopped or failed and left nothing in them."""
    for link in links.values():
        copy = Path(link.get("in") or "")
        if not link.get("in") or not link.get("told") or link.get("merged") or link["status"] not in ("cancelled", "failed", "skipped"):
            continue
        if copy.is_dir() and not _run_git(copy, "status", "--porcelain").stdout.strip() and not _ahead(link):
            cleanup_worktree(TaskWorktree(Path(link["repo"]), copy, link["branch"]))


def open_in_projects(store: WorkspaceStore, folder: Path, parent_id: str, words: Sequence[str], owner: int) -> tuple[list[str], dict[str, str]]:
    """(the projects a chat was opened in, {project left out: why})."""
    wanted, repos = _jobs(folder, words), projects_in(folder)
    with editing(store, folder) as links:
        if len(subchat.ancestors(links, parent_id)) + 1 >= MAX_LEVELS:
            raise Refused(f"this chat is at the deepest level ({MAX_LEVELS})")
        tidy(links)
        family = family_of(links, parent_id)
        busy = {link["repo"] for link in links.values() if link.get("family") == family and link.get("repo")}
        if again := [n for n in wanted if str(repos[n]) in busy]:
            raise Refused(f"this request has a chat in {', '.join(again)} already")
        if spent(store, folder, links, family) >= loop_token_budget():
            raise Refused(f"the shared cap of {loop_token_budget():,} tokens is used up")
        opened: list[str] = []
        left: dict[str, str] = {}
        for name, job in wanted.items():
            repo, cid = repos[name], f"s-{uuid.uuid4().hex[:6]}"
            link = {"parent": parent_id, "kind": "sub", "by": "agent", "task": job, "family": family, "project": str(folder),
                    "repo": str(repo), "owner": owner, "boot": jobs._boot_time(), "created": time.time()}
            why = why_not(repo)
            if not why:
                try:
                    copy, branch = _copy(repo, family, name_of(job))
                except RuntimeError as exc:
                    why = str(exc)
            if why:
                left[name] = why
                links[cid] = {**link, "status": "skipped", "card": f"[{name} · left out: {why}]"}
                continue
            links[cid] = {**link, "status": "waiting", "in": str(copy), "branch": branch}
            store.rename_chat(copy, cid, name_of(job)[:60])
            store.ensure_chat(copy, cid)
            with editing(store, copy) as below:
                below[cid] = {"above": str(folder), "family": family}
            opened.append(name)
        if not opened:
            for cid in [c for c, link in links.items() if link.get("family") == family and link["status"] == "skipped"]:
                del links[cid]  # nothing to wait for: the agent reads why from the command
    return opened, left


def _commit(link: dict) -> tuple[int, str]:
    """(files committed, why git did not take them)."""
    copy = Path(link["in"])
    _run_git(copy, "add", "-A")
    count = len([f for f in _run_git(copy, "diff", "--cached", "--name-only").stdout.split("\n") if f.strip()])
    if not count:
        return 0, ""
    did = _run_git(copy, "commit", "-m", name_of(link["task"])[:72])
    return (count, "") if did.returncode == 0 else (0, ((did.stderr.strip() or did.stdout.strip()).splitlines() or ["unknown"])[-1])


def _ahead(link: dict) -> int:
    """Commits on the chat's branch that the project does not have."""
    said = _run_git(Path(link["repo"]), "rev-list", "--count", f"HEAD..{link['branch']}")
    return int(said.stdout.strip() or 0) if said.returncode == 0 else 0


def commit_done(link: dict) -> None:
    """Commit what an ended chat did in its copy, and say so on its card. What a failed one left stays there, uncommitted."""
    name, said, copy = Path(link["repo"]).name, str(link.get("card") or ""), link["in"]
    if link["status"] != "done":
        link["card"] = f"[{name} · {link['status']}: nothing to merge; what it left is in {copy}]\n{said}"
        return
    count, why = _commit(link)
    if why:
        link["status"] = "failed"
        link["card"] = f"[{name} · git did not take the commit: {why}; the files are in {copy}]\n{said}"
        return
    link["changed"] = count or _ahead(link)  # the agent may have committed itself
    files = f"{count} file{'s' * (count != 1)} changed" if count else "changed"
    link["card"] = f"[{name} · done: {f'{files}, on branch ' + link['branch'] if link['changed'] else 'nothing to change'}]\n{said}"


def wake_note(links: Links, parent_id: str) -> str:
    """How Projects goes on after its chats in the projects have ended; "" for a chat whose smaller ones worked beside it."""
    kids = [link for link in links.values() if by_agent(link) and link["parent"] == parent_id and not link.get("told")]
    if not any(k.get("repo") for k in kids):
        return ""
    answer = "Give the user one short answer that names each project and what became of it, also those left out"
    if not any(k.get("changed") for k in kids):
        return f"\n\nNo project has anything to merge. {answer}. Do not work in the projects yourself."
    run = f"{shlex.quote(sys.executable)} -m rat.across merge"
    return (f"\n\nThese chats worked in copies: nothing is in the projects yet. Do not work in the projects yourself, and do not merge "
            f"now. {answer}, and end it with one <ask>: merge or not. Only when the user has said yes, run `{run}` and report what it prints.")


def _merge_one(store: WorkspaceStore, link: dict) -> str:
    repo, copy, branch = Path(link["repo"]), Path(link["in"]), link["branch"]
    with try_folder(store, copy) as ended, try_folder(store, repo) as free:
        if not (ended and free):
            return "not merged: a chat is at work there; try again when it has ended"
        if why := why_not(repo):
            return f"not merged: {why}; the branch is {branch}"
        if copy.is_dir() and (why := _commit(link)[1]):  # the user went on in that chat after it had ended
            return f"not merged: git did not take the commit: {why}; the files are in {copy}"
        into, news = _branch(repo), _ahead(link)
        did = _run_git(repo, "merge", "--no-edit", branch)
        if did.returncode != 0:
            clash = _run_git(repo, "diff", "--name-only", "--diff-filter=U").stdout.split()
            _run_git(repo, "merge", "--abort")
            why = f"it conflicts with {into} in {', '.join(clash)}" if clash else (did.stderr.strip() or did.stdout.strip()).splitlines()[-1]
            return f"not merged: {why}; the branch is {branch}"
        cleanup_worktree(TaskWorktree(repo, copy, branch), delete_branch=False)
        _run_git(repo, "branch", "-d", branch)
        link["merged"] = True
        return f"merged into {into}" if news else "nothing to change"


def merge(store: WorkspaceStore, folder: Path, chat_id: str) -> list[str]:
    """Merge what the chats of the last request did; one line per project. Raises Refused before the user has answered."""
    with editing(store, folder) as links:
        kids = [link for link in links.values() if by_agent(link) and link["parent"] == chat_id and link.get("in")]
        if not kids:
            raise Refused("no chat of this one worked in a project")
        last = max(kids, key=lambda k: float(k.get("created") or 0))["family"]
        kids = [k for k in kids if k["family"] == last]
        if any(not k.get("told") for k in kids):
            raise Refused("some of these chats have not ended")
        if links.get(chat_id, {}).get("family") == last:  # it goes away with the user's next message (children.new_request)
            raise Refused("ask the user first; they have not written since these chats ended")
        left = [k for k in kids if k["status"] == "done" and not k.get("merged")]
        out = [f"{Path(link['repo']).name}: {_merge_one(store, link)}" for link in left]
    return out or ["there is nothing left to merge"]


def prompt_hint(store: WorkspaceStore, folder: Path, chat_id: str) -> str:
    """Tells the agent how to hand parts of its job on: in the chat Projects to the projects, elsewhere to smaller chats."""
    if jobs._chat.get() is None or not jobs.OWNER_PID:
        return ""
    if not holds_projects(store, folder):
        return children.prompt_hint(store, folder, chat_id)
    run = f"{shlex.quote(sys.executable)} -m rat.across open -- '<project>=<short name>: <job>' '*=<short name>: <job>'"
    return (
        f"[PROJECTS: this folder holds the user's projects, each a repository of its own: {', '.join(projects_in(folder))}. "
        "Work that each project can do by itself (reformat, fix, update, clean up) goes down to them: do not do it here, run "
        f"`{run}` with one entry per project, or '*' for the same job in every project, then end your turn. Each becomes a chat in "
        "that project, on a branch of its own; it knows only the job text, so say what done means. You get all results in a new "
        "message. Work that lies between the projects (renaming one, with its folder, its remote and the places that name it) and "
        "questions about them you do here yourself. Ask the user before anything on GitHub is renamed, pushed or deleted.]"
    )


def reminder(store: WorkspaceStore, folder: Path) -> str:
    """Said in every turn of Projects: its thread lives for months, and by then the instructions are far away."""
    if jobs._chat.get() is None or not jobs.OWNER_PID or not holds_projects(store, folder):
        return ""
    return ("[PROJECTS] Do not edit files inside the projects from this chat, however small the change: work a project can do by itself "
            f"goes down with `{shlex.quote(sys.executable)} -m rat.across open -- '<project>=<short name>: <job>'` ('*' for all projects), "
            "also when an earlier try failed. Then end your turn.")


def edited_from_above(folder: Path, edits: Sequence[str]) -> list[str]:
    """The projects in which the agent of Projects itself edited one of these files, so past the branches and the question."""
    names = projects_in(folder)
    seen = {Path(os.path.relpath(folder / e, folder)).parts[:1] for e in edits}
    return [n for n in names if (n,) in seen]


DIRECT_HEAD = "[EDITED DIRECTLY]"


def main(args: list[str]) -> int:
    words = args[2:] if args[:2] == ["open", "--"] else args[1:]
    if args[:1] not in (["open"], ["merge"]) or (args[0] == "open" and not words):
        print("usage: python -m rat.across open -- '<project>=<job>' [...] | merge", file=sys.stderr)
        return 2
    here = children.chat_of_this_turn()
    if here is None:
        print("no chat to do this for: this works only inside a RAT chat", file=sys.stderr)
        return 1
    store, folder, chat_id = here
    try:
        if args[0] == "merge":
            print("\n".join(merge(store, folder, chat_id)))
            return 0
        if not holds_projects(store, folder):
            raise Refused("this works only in the chat called Projects")
        opened, left = open_in_projects(store, folder, chat_id, words, int(os.environ.get("RAT_JOB_OWNER") or 0))
    except Refused as why:
        print(f"not done: {why}", file=sys.stderr)
        return 1
    for name, why in left.items():
        print(f"left out {name}: {why}")
    if not opened:
        print("No chat was opened. Tell the user which projects were left out and why.")
        return 0
    print(f"opened a chat in: {', '.join(opened)}\nEnd your turn now; their results arrive as a new message.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
