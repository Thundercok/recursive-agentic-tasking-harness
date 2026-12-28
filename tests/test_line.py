"""Tests for rat.line and worktree-to-main-repo grouping in both rat.line and rat.board."""
from __future__ import annotations

import json
import os
import subprocess
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from rat.board import board, main_repo_root
from rat.config import WakeupConfig
from rat.flow import FlowResult, Step
from rat.line import count_flows, line
from rat.session import SessionConfig, SessionManager
from rat.store import SessionTurn, WorkspaceStore
from rat.turn_spec import TurnSpec, spec_path_for, write_pid_file


def _git(cwd: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-C", str(cwd), *args],
        check=True,
        capture_output=True,
        text=True,
        env={
            **os.environ,
            "GIT_AUTHOR_NAME": "Test",
            "GIT_AUTHOR_EMAIL": "t@example.com",
            "GIT_COMMITTER_NAME": "Test",
            "GIT_COMMITTER_EMAIL": "t@example.com",
        },
    )


def _add_flow(store: WorkspaceStore, proj: Path, chat: str, end: str, *nodes: str) -> None:
    path = tuple(Step(n, True, "ok") for n in nodes)
    store.append_flow(proj, chat, FlowResult(end, "", path, True, False, end if end == "proven" else ""), tokens=10, check_seconds=0.5)


def test_count_flows_counts_every_edge_and_ending(tmp_path: Path):
    proj = (tmp_path / "repo").resolve()
    proj.mkdir()
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))

    _add_flow(store, proj, "c1", "proven", "do", "continue", "continue", "rules", "check", "fix", "check", "prove", "add_test")
    _add_flow(store, proj, "c2", "passed", "do", "rules", "check")
    _add_flow(store, proj, "c3", "stopped", "do", "continue")
    _add_flow(store, proj, "c4", "proven", "do", "rules", "fix", "rules", "check", "prove")

    got = count_flows(store, [proj])
    assert got == {
        "turns": 4,
        "limit": 3,
        "stopped": 1,
        "toRules": 4,
        "toCheck": 3,
        "red": 2,
        "toProve": 2,
        "noProof": 1,
        "proven": 2,
    }


def test_line_groups_worktrees_and_includes_recent_archived_chats(tmp_path: Path):
    main_repo = (tmp_path / "rat-repo").resolve()
    wt_repo = (tmp_path / "rat-wt-feature").resolve()
    main_repo.mkdir()
    _git(main_repo, "init")
    (main_repo / "app.py").write_text("x = 1\n", encoding="utf-8")
    _git(main_repo, "add", "app.py")
    _git(main_repo, "commit", "-m", "init")
    _git(main_repo, "worktree", "add", "-b", "feat", str(wt_repo))

    assert main_repo_root(wt_repo) == main_repo

    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    sessions = SessionManager(store)
    state = sessions.state
    state.last_project = str(main_repo)
    state.recent_projects = [str(main_repo), str(wt_repo)]
    store.save_state(state)

    # Chat in main repo: running at check
    store.append_turn(main_repo, SessionTurn.make("claude_code", "Fix retry test", "working", "verified", model="sonnet"), chat_id="c-run")
    base = store.cfg.state_dir / "turns" / "main-run-1"
    spec = TurnSpec(project_dir=str(main_repo), chat_id="c-run", prompt="Fix retry test", config={"mode": "build"},
                    events_path=f"{base}.jsonl", pid_path=f"{base}.pid")
    base.parent.mkdir(parents=True, exist_ok=True)
    Path(spec.events_path).write_text(json.dumps({"node": "check"}) + "\n", encoding="utf-8")
    spec.save(spec_path_for(spec))
    write_pid_file(Path(spec.pid_path), os.getpid())

    # Chat in worktree: queued behind c-run + has a logged turn
    store.append_turn(wt_repo, SessionTurn.make("claude_code", "Tidy README", "queued", "verified", model="sonnet"), chat_id="c-wt-q")
    _add_flow(store, wt_repo, "c-wt-q", "proven", "do", "rules", "check", "prove")
    sessions.enqueue(wt_repo, "c-wt-q", "go", config=SessionConfig(mode="build"))

    # Archived chat updated recently (within 24h) in worktree -> must still appear
    store.append_turn(wt_repo, SessionTurn.make("agy", "Recent archived", "Done cleanly", "verified", model="flash"), chat_id="c-arch-new")
    store.archive_chat(wt_repo, "c-arch-new", sessions.state)

    # Archived chat older than 24h -> must NOT appear
    old_ts = (datetime.now(timezone.utc) - timedelta(hours=30)).isoformat()
    old_turn = SessionTurn(timestamp=old_ts, agent="agy", prompt="Ancient archived", response="Old", verdict="verified", model="flash")
    store.append_turn(main_repo, old_turn, chat_id="c-arch-old")
    store.archive_chat(main_repo, "c-arch-old", sessions.state)

    # Line merges main_repo and wt_repo into ONE project named "rat-repo"
    res = line(store, sessions.state, now=time.time())
    assert res["available"] is True
    assert len(res["projects"]) == 1
    proj = res["projects"][0]
    assert proj["project"] == "rat-repo"
    assert proj["counts"]["turns"] == 1
    assert proj["counts"]["proven"] == 1

    by_id = {j["id"]: j for j in proj["jobs"]}
    assert set(by_id) == {"c-run", "c-wt-q", "c-arch-new"}
    assert by_id["c-run"]["step"] == "check" and by_id["c-run"]["state"] == "running"
    assert by_id["c-wt-q"]["step"] == "do" and by_id["c-wt-q"]["state"] == "queued"
    assert by_id["c-wt-q"]["note"] == "waits for Fix retry test"
    assert by_id["c-arch-new"]["step"] == "you" and by_id["c-arch-new"]["state"] == "finished"

    # Board ALSO groups worktree chats into the main repo
    b = board(store, main_repo, sessions.state)
    b_ids = {s["id"] for s in b["sessions"]}
    assert {"c-run", "c-wt-q"} <= b_ids

    # With include_all_archived=True, older archived chats (>24h) are also surfaced
    res_all = line(store, sessions.state, now=time.time(), include_all_archived=True)
    all_ids = {j["id"] for j in res_all["projects"][0]["jobs"]}
    assert {"c-run", "c-wt-q", "c-arch-new", "c-arch-old"} == all_ids
    by_all = {j["id"]: j for j in res_all["projects"][0]["jobs"]}
    assert by_all["c-arch-old"]["archived"] is True
