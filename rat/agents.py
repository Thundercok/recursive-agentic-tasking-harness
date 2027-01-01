"""Named, long-lived agents. Each agent is one chat: the conversation never resets.

Identity, role and description live in `_agents.json` beside the project's chats. Existing chats are registered
on first sight (the line, a turn, or `rat agents list`). Smaller chats (`rat.children`) are workers of the chat
that opened them.
"""
from __future__ import annotations

import shlex
import sys
import time
from pathlib import Path

from rat import agent_mail, agent_memory, agent_tasks, subchat
from rat.home_chat import is_home
from rat.jsonio import atomic_write_json, file_lock, read_json_dict
from rat.store import WorkspaceStore

ROLES = ("coordinator", "worker", "teammate")
NAME_MAX = 60
DESC_MAX = 200


def _file(store, project: Path) -> Path:
    return store._project_dir(project) / "_agents.json"


def load(store, project: Path) -> dict[str, dict]:
    data = read_json_dict(_file(store, project))
    return data if isinstance(data, dict) else {}


def _save(store, project: Path, data: dict[str, dict]) -> None:
    atomic_write_json(_file(store, project), data)


def _role_of(store, project: Path, chat_id: str) -> str:
    link = subchat.load_links(store, project).get(chat_id) or {}
    if link.get("parent") or link.get("above"):
        return "worker"
    return "coordinator"


def _default_name(store, project: Path, chat_id: str) -> str:
    title = (store.get_chat_title(project, chat_id) or "").strip()
    if title.startswith("↳"):
        title = title[1:].strip()
    if is_home(chat_id):
        return (project.name or title or chat_id)[:NAME_MAX]
    return (title or chat_id)[:NAME_MAX]


def ensure(store, project: Path, chat_id: str, *, name: str = "", role: str = "", description: str = "") -> dict:
    """The agent of this chat, created from the chat when it has none."""
    project = project.resolve()
    with file_lock(_file(store, project)):
        data = load(store, project)
        row = dict(data.get(chat_id) or {})
        now = time.time()
        if not row:
            row = {
                "id": chat_id,
                "chat_id": chat_id,
                "name": (name or _default_name(store, project, chat_id))[:NAME_MAX],
                "role": role if role in ROLES else _role_of(store, project, chat_id),
                "description": (description or "")[:DESC_MAX],
                "created": now,
                "updated": now,
            }
        else:
            if name:
                row["name"] = name[:NAME_MAX]
            if role in ROLES:
                row["role"] = role
            if description:
                row["description"] = description[:DESC_MAX]
            row["updated"] = now
            row.setdefault("id", chat_id)
            row.setdefault("chat_id", chat_id)
            row.setdefault("role", _role_of(store, project, chat_id))
            row.setdefault("name", _default_name(store, project, chat_id))
        data[chat_id] = row
        _save(store, project, data)
        return row


def rename(store, project: Path, chat_id: str, name: str) -> dict:
    name = " ".join((name or "").split())[:NAME_MAX]
    if not name:
        raise ValueError("an agent needs a name")
    store.rename_chat(project, chat_id, name)
    return ensure(store, project, chat_id, name=name)


def migrate(store, project: Path) -> list[dict]:
    """Register every chat of this project that has no agent yet. Drop records whose chat file is gone."""
    project = project.resolve()
    known = {c.chat_id for c in store.list_chats(project, include_archived=True)}
    from rat.home_chat import home_id

    hid = home_id(project.name)
    known.add(hid)
    links = subchat.load_links(store, project)
    known.update(links)
    wanted = [cid for cid in sorted(known)
              if cid == hid or store._chat_file(project, cid).is_file() or cid in links]
    data = load(store, project)
    for cid in wanted:
        if cid not in data:
            ensure(store, project, cid)
    data = load(store, project)
    gone = [cid for cid in data if cid not in wanted and not store._chat_file(project, cid).is_file()]
    if gone:
        with file_lock(_file(store, project)):
            data = load(store, project)
            for cid in gone:
                data.pop(cid, None)
            _save(store, project, data)
        data = load(store, project)
    return [data[cid] for cid in wanted if cid in data]


def get(store, project: Path, chat_id: str) -> dict:
    return load(store, project).get(chat_id) or ensure(store, project, chat_id)


def find(store, project: Path, who: str) -> dict | None:
    """An agent by id, exact name, or unique prefix of the name."""
    who = (who or "").strip()
    if not who:
        return None
    migrate(store, project)
    data = load(store, project)
    if who in data:
        return data[who]
    lower = who.lower()
    exact = [r for r in data.values() if str(r.get("name") or "").lower() == lower]
    if len(exact) == 1:
        return exact[0]
    prefix = [r for r in data.values() if str(r.get("name") or "").lower().startswith(lower)]
    return prefix[0] if len(prefix) == 1 else None


def list_agents(store, project: Path) -> list[dict]:
    migrate(store, project)
    rows = list(load(store, project).values())
    rows.sort(key=lambda r: (0 if r.get("role") == "coordinator" else 1, str(r.get("name") or "").lower()))
    return rows


def workers_of(store, project: Path, parent_id: str) -> list[dict]:
    links = subchat.load_links(store, project)
    out = []
    for cid, link in links.items():
        if link.get("by") != "agent" or link.get("parent") != parent_id:
            continue
        agent = get(store, project, cid)
        task = agent_tasks.for_worker(store, project, cid)
        out.append({
            **agent,
            "status": link.get("status") or "",
            "task": link.get("task") or "",
            "taskStatus": (task or {}).get("status") or "",
            "taskId": (task or {}).get("id") or "",
        })
    return out


def on_children_opened(store, project: Path, parent_id: str, child_ids: list[str], tasks: list[str]) -> None:
    """A coordinator opened workers: name them and open a tracked task for each."""
    ensure(store, project, parent_id, role="coordinator")
    for cid, task in zip(child_ids, tasks):
        first = task.strip().splitlines()[0].strip()
        short, colon, _ = first.partition(": ")
        name = (short if colon and len(short) <= 40 and "/" not in short else first)[:NAME_MAX]
        ensure(store, project, cid, name=name, role="worker", description=task[:DESC_MAX])
        set_activity(store, project, cid, activity_from_task(name, task) or "waiting to start")
        agent_tasks.open_task(store, project, parent_id, name, worker_id=cid)


ACTIVITY_MAX = 80


def _short(text: str) -> str:
    line = " ".join((text or "").split())
    return line[:ACTIVITY_MAX]


def activity_from_task(name: str, task: str) -> str:
    """'fixing the failing tests' from name 'mia' and task 'mia: fixing the failing tests'."""
    task = (task or "").strip()
    if not task:
        return ""
    head, colon, rest = task.partition(": ")
    if colon and head.strip().lower() == (name or "").strip().lower():
        return _short(rest)
    first = task.splitlines()[0].strip()
    named, colon, _ = first.partition(": ")
    if colon and len(named) <= 40 and "/" not in named and task.startswith(named):
        return _short(task.split(": ", 1)[1])
    return _short(task)


def activity_for(store, project: Path, chat_id: str, *, state: str = "", question: str = "",
                 summary: str = "", prompt: str = "", task: str = "") -> str:
    """What this agent is doing now, in a short line."""
    agent = get(store, project, chat_id)
    name = str(agent.get("name") or "")
    if not task:
        task = str((subchat.load_links(store, project).get(chat_id) or {}).get("task") or "")
    doing = activity_from_task(name, task) if task else ""
    if question:
        return _short(question)
    if state == "needs_you":
        return _short(question or summary) or "waiting for you"
    if state == "running":
        return doing or _short(prompt) or _short(summary) or "working"
    if state == "queued":
        return doing or "waiting to start"
    if doing:
        return doing
    stored = _short(str(agent.get("activity") or ""))
    if stored:
        return stored
    last = _short(summary)
    if last and last.lower() != name.lower():
        return last
    return "idle"


def present(name: str, activity: str = "") -> str:
    """'john: handling the UI'. The name alone when there is no distinct activity."""
    name = (name or "").strip() or "agent"
    activity = _short(activity)
    if not activity or activity.lower() == name.lower() or activity == "idle":
        return name if activity != "idle" else f"{name}: idle"
    return f"{name}: {activity}"


def set_activity(store, project: Path, chat_id: str, activity: str) -> None:
    row = ensure(store, project, chat_id)
    row["activity"] = _short(activity)
    with file_lock(_file(store, project)):
        data = load(store, project)
        if chat_id in data:
            data[chat_id]["activity"] = row["activity"]
            data[chat_id]["updated"] = time.time()
            _save(store, project, data)


def on_child_status(store, project: Path, worker_id: str, status: str) -> None:
    mapped = {"waiting": "queued", "running": "running", "open": "running", "asks": "running",
              "done": "done", "failed": "failed", "cancelled": "cancelled", "skipped": "cancelled"}.get(status)
    if mapped:
        agent_tasks.set_worker_status(store, project, worker_id, mapped)
    agent = get(store, project, worker_id)
    task = str((subchat.load_links(store, project).get(worker_id) or {}).get("task") or "")
    doing = activity_from_task(str(agent.get("name") or ""), task)
    if status in ("waiting",):
        set_activity(store, project, worker_id, doing or "waiting to start")
    elif status in ("running", "open"):
        set_activity(store, project, worker_id, doing or "working")
    elif status == "asks":
        set_activity(store, project, worker_id, "waiting for you")
    elif status in ("done", "failed", "cancelled", "skipped"):
        set_activity(store, project, worker_id, status if status != "done" else (doing or "done"))


def turn_block(store, project: Path, chat_id: str, prompt: str = "") -> str:
    """Stable identity and how to remember, message, and steer workers. Kept short so a resumed thread can skip it."""
    agent = ensure(store, project, chat_id)
    py = shlex.quote(sys.executable)
    return (
        f"[YOU ARE {agent['name']} ({agent['id']}), a {agent['role']}. "
        "This conversation continues; older turns are summarized, not thrown away. "
        "Keep a fact with `" + py + " -m rat.agents remember --kind fact -- '<text>'`; "
        "recall with `" + py + " -m rat.agents recall '<query>'`; "
        "message a teammate with `" + py + " -m rat.agents send --to '<name>' -- '<text>'`; "
        "list workers with `" + py + " -m rat.agents workers`.]"
    )


def after_turn(store, project: Path, chat_id: str) -> None:
    ensure(store, project, chat_id)
    agent_memory.absorb_ledger(store, project, chat_id)
    last = store.load_turns(project, chat_id=chat_id, limit=1)
    if last:
        set_activity(store, project, chat_id, last[-1].prompt or last[-1].response or "idle")


def snapshot(store, project: Path, chat_id: str = "") -> dict:
    """What the Desk shows of a project's team, or of one agent."""
    agents = list_agents(store, project)
    if chat_id:
        agents = [a for a in agents if a["id"] == chat_id] or [get(store, project, chat_id)]
    out = []
    for agent in agents:
        cid = agent["id"]
        out.append({
            **agent,
            "memory": agent_memory.entries_of(store, project, cid)[-8:],
            "workers": workers_of(store, project, cid),
            "tasks": agent_tasks.list_for(store, project, cid)[:12],
            "mail": agent_mail.pending(store, project, cid),
        })
    return {"available": True, "project": project.name, "agents": out}


def deliver_mail(store, project: Path, submit) -> int:
    """Deliver queued mail whose recipient is idle. `submit(project, chat_id, prompt)` starts a turn. Returns how many."""
    delivered = 0
    for row in agent_mail.pending(store, project):
        to_id = str(row.get("to") or "")
        if not to_id:
            continue
        sender = get(store, project, str(row.get("from") or ""))
        prompt = agent_mail.delivery_prompt(str(sender.get("name") or row.get("from")), str(row.get("text") or ""))
        try:
            submit(project, to_id, prompt)
        except Exception as exc:
            from rat.log import warn

            warn("agents: mail %s not delivered: %s", row.get("id"), exc)
            continue
        agent_mail.mark(store, project, str(row["id"]), "delivered")
        delivered += 1
    return delivered


def chat_of_this_turn():
    import os
    from dataclasses import replace

    from rat.config import load_config

    project, chat_id = os.environ.get("RAT_JOB_PROJECT", ""), os.environ.get("RAT_JOB_CHAT", "")
    if not project or not chat_id:
        return None
    cfg = load_config()
    if raw := os.environ.get("RAT_JOBS_DIR"):
        cfg = replace(cfg, state_dir=Path(raw).parent)
    return WorkspaceStore(cfg), Path(project), chat_id


def _project_from_env_or_cwd() -> tuple[WorkspaceStore, Path, str]:
    here = chat_of_this_turn()
    if here is not None:
        return here
    from rat.config import load_config

    cfg = load_config()
    store = WorkspaceStore(cfg)
    folder = Path.cwd().resolve()
    state = store.load_state()
    chat_id = store.get_active_chat(folder, state)
    return store, folder, chat_id


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if not args or args[0] in ("-h", "--help"):
        print("usage: python -m rat.agents list|remember|recall|send|workers|stop|redirect|tasks|rename ...",
              file=sys.stderr)
        return 2
    cmd, rest = args[0], args[1:]
    store, project, chat_id = _project_from_env_or_cwd()
    try:
        if cmd == "list":
            for row in list_agents(store, project):
                print(present(str(row.get("name") or ""), activity_for(store, project, row["id"])))
            return 0
        if cmd == "rename":
            if len(rest) < 1:
                print("usage: rename '<name>'  or  rename <id> '<name>'", file=sys.stderr)
                return 2
            target, name = (rest[0], rest[1]) if len(rest) > 1 else (chat_id, rest[0])
            found = find(store, project, target) or get(store, project, target)
            print(rename(store, project, found["id"], name)["name"])
            return 0
        if cmd == "remember":
            kind = "fact"
            if rest[:1] == ["--kind"] and len(rest) >= 2:
                kind, rest = rest[1], rest[2:]
            if rest[:1] == ["--"]:
                rest = rest[1:]
            text = " ".join(rest).strip()
            row = agent_memory.remember(store, project, chat_id, kind, text)
            print(f"remembered ({row['kind']}): {row['text']}")
            return 0
        if cmd == "recall":
            query = " ".join(rest).strip()
            rows = agent_memory.recall(store, project, chat_id, query)
            if not rows:
                print("(nothing remembered)")
            for row in rows:
                print(f"({row['kind']}) {row['text']}")
            return 0
        if cmd == "send":
            if rest[:1] == ["--to"] and len(rest) >= 2:
                who, rest = rest[1], rest[2:]
            else:
                print("usage: send --to '<name or id>' -- '<text>'", file=sys.stderr)
                return 2
            if rest[:1] == ["--"]:
                rest = rest[1:]
            target = find(store, project, who)
            if target is None:
                print(f"no agent named {who!r} in {project.name}", file=sys.stderr)
                return 1
            row = agent_mail.send(store, project, chat_id, target["id"], " ".join(rest))
            print(f"queued {row['id']} for {target['name']}")
            _kick_runner(store, project)
            return 0
        if cmd == "workers":
            rows = workers_of(store, project, chat_id)
            if not rows:
                print("(no workers)")
            for row in rows:
                print(present(str(row.get("name") or ""), activity_for(
                    store, project, row["id"], state=str(row.get("status") or ""), task=str(row.get("task") or ""))))
            return 0
        if cmd == "stop":
            if not rest:
                print("usage: stop <worker id>", file=sys.stderr)
                return 2
            agent_tasks.set_worker_status(store, project, rest[0], "cancelled")
            print(f"stopped {rest[0]}")
            return 0
        if cmd == "redirect":
            if not rest:
                print("usage: redirect <worker id> -- '<instruction>'", file=sys.stderr)
                return 2
            worker, rest = rest[0], rest[1:]
            if rest[:1] == ["--"]:
                rest = rest[1:]
            text = " ".join(rest).strip()
            if not text:
                print("redirect needs an instruction", file=sys.stderr)
                return 2
            found = find(store, project, worker)
            if found is None:
                print(f"no worker {worker!r}", file=sys.stderr)
                return 1
            agent_mail.send(store, project, chat_id, found["id"], f"Redirect: {text}")
            print(f"redirect queued for {found['name']}")
            _kick_runner(store, project)
            return 0
        if cmd == "tasks":
            rows = agent_tasks.list_for(store, project, chat_id)
            if not rows:
                print("(no tasks)")
            for row in rows:
                print(f"{row['id']}\t{row['status']}\t{row['title']}")
            return 0
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print(f"unknown command {cmd!r}", file=sys.stderr)
    return 2


def _kick_runner(store, project: Path) -> None:
    """Mail stays queued; the folder runner or the shell poller delivers it. Kept so send/redirect can call one place."""
    return


__all__ = [
    "ensure", "migrate", "find", "list_agents", "workers_of", "turn_block", "after_turn",
    "snapshot", "deliver_mail", "on_children_opened", "on_child_status", "main", "present",
    "activity_for", "activity_from_task",
]


if __name__ == "__main__":
    raise SystemExit(main())
