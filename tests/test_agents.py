"""Named agents: identity on chats, memory, mail, tasks, and the name: activity line."""
from __future__ import annotations

from pathlib import Path

from rat import agent_mail, agent_memory, agent_tasks, agents, children
from rat.config import WakeupConfig
from rat.store import SessionTurn, WorkspaceStore


def _store(tmp_path: Path) -> tuple[WorkspaceStore, Path]:
    proj = (tmp_path / "app").resolve()
    proj.mkdir()
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    store.ensure_chat(proj, "c-john", "handling the UI")
    store.append_turn(proj, SessionTurn.make("claude", "handling the UI", "on it", "verified"), chat_id="c-john")
    return store, proj


def test_an_existing_chat_becomes_a_named_agent(tmp_path: Path) -> None:
    store, proj = _store(tmp_path)
    rows = agents.migrate(store, proj)
    john = next(r for r in rows if r["id"] == "c-john")
    assert john["role"] == "coordinator"
    assert john["name"]
    assert agents.present("john", "handling the UI") == "john: handling the UI"
    assert agents.present("ada", "idle") == "ada: idle"


def test_memory_is_kept_outside_the_chat_and_recalled_by_the_request(tmp_path: Path) -> None:
    store, proj = _store(tmp_path)
    agents.ensure(store, proj, "c-john", name="john")
    agent_memory.remember(store, proj, "c-john", "preference", "prefers small PRs")
    agent_memory.remember(store, proj, "c-john", "fact", "the Desk is the web app")
    hit = agent_memory.recall(store, proj, "c-john", "Desk web")
    assert hit and "Desk" in hit[0]["text"]
    assert "MEMORY" in agent_memory.block(store, proj, "c-john", "Desk")


def test_workers_are_named_from_the_job_and_shown_with_their_activity(tmp_path: Path) -> None:
    store, proj = _store(tmp_path)
    made = children.open_children(store, proj, "c-john", ["mia: fixing the failing tests"], owner=1)
    mia = agents.get(store, proj, made[0])
    assert mia["name"] == "mia" and mia["role"] == "worker"
    assert agents.activity_from_task("mia", "mia: fixing the failing tests") == "fixing the failing tests"
    workers = agents.workers_of(store, proj, "c-john")
    assert workers[0]["name"] == "mia"
    tasks = agent_tasks.list_for(store, proj, "c-john")
    assert tasks and tasks[0]["status"] == "queued"
    line = agents.present(mia["name"], agents.activity_for(store, proj, mia["id"], state="queued", task=workers[0]["task"]))
    assert line == "mia: fixing the failing tests"


def test_teammates_can_queue_mail_by_name(tmp_path: Path) -> None:
    store, proj = _store(tmp_path)
    agents.ensure(store, proj, "c-john", name="john")
    store.ensure_chat(proj, "c-mia", "mia")
    agents.ensure(store, proj, "c-mia", name="mia")
    found = agents.find(store, proj, "mia")
    assert found and found["id"] == "c-mia"
    row = agent_mail.send(store, proj, "c-john", "c-mia", "can you take the tests?")
    assert row["status"] == "queued"
    assert agent_mail.pending(store, proj, "c-mia")[0]["text"] == "can you take the tests?"
    delivered = []
    n = agents.deliver_mail(store, proj, lambda _p, cid, prompt: delivered.append((cid, prompt)))
    assert n == 1 and delivered[0][0] == "c-mia" and "can you take the tests?" in delivered[0][1]
    assert agent_mail.pending(store, proj) == []


def test_the_line_carries_the_name_and_what_the_agent_is_doing(tmp_path: Path) -> None:
    from rat.line import line

    store, proj = _store(tmp_path)
    state = store.load_state()
    state.recent_projects = [str(proj)]
    store.save_state(state)
    agents.ensure(store, proj, "c-john", name="john")
    agents.set_activity(store, proj, "c-john", "handling the UI")
    jobs = {j["id"]: j for p in line(store, state)["projects"] for j in p["jobs"]}
    assert jobs["c-john"]["agentName"] == "john"
    assert jobs["c-john"]["agentActivity"] == "handling the UI"
    assert jobs["c-john"]["title"]  # stored chat title stays


def test_cli_lists_agents_as_name_and_activity(tmp_path: Path, monkeypatch, capsys) -> None:
    store, proj = _store(tmp_path)
    agents.ensure(store, proj, "c-john", name="john")
    agents.set_activity(store, proj, "c-john", "handling the UI")
    monkeypatch.chdir(proj)
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    store.set_active_chat(proj, "c-john", store.load_state())
    assert agents.main(["list"]) == 0
    out = capsys.readouterr().out
    assert "john: handling the UI" in out
