from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

from rat import claude_log
from rat.config import WakeupConfig
from rat.project_map import build_project_map, save_cached_brief
from rat.store import SessionTurn, WorkspaceStore


def _git(repo: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-C", str(repo), *args],
        check=True,
        capture_output=True,
        env={
            **os.environ,
            "GIT_AUTHOR_NAME": "Test",
            "GIT_AUTHOR_EMAIL": "t@example.com",
            "GIT_COMMITTER_NAME": "Test",
            "GIT_COMMITTER_EMAIL": "t@example.com",
        },
    )


def test_project_map_groups_subsystems_commits_and_cross_tool_chats(tmp_path: Path, monkeypatch) -> None:
    repo = (tmp_path / "trisense-demo").resolve()
    (repo / "ecp").mkdir(parents=True)
    (repo / "android").mkdir(parents=True)
    (repo / "tests").mkdir(parents=True)
    (repo / "ecp" / "scene_graph.py").write_text("x = 1\n", encoding="utf-8")
    (repo / "android" / "MainActivity.kt").write_text("class Main {}\n", encoding="utf-8")
    (repo / "tests" / "test_scene.py").write_text("def test_ok(): assert True\n", encoding="utf-8")
    _git(repo, "init")
    _git(repo, "add", ".")
    _git(repo, "commit", "-m", "Add ecp scene graph and android shell")

    state_dir = tmp_path / "state"
    cfg = WakeupConfig(state_dir=state_dir)
    store = WorkspaceStore(cfg)
    st = store.load_state()
    store.record_project_visit(repo, st)
    store.append_turn(
        repo,
        SessionTurn.make("claude", "Update ecp/scene_graph.py memory window", "Done", "verified"),
        chat_id="c-ecp1",
    )

    monkeypatch.setattr(claude_log, "claude_home", lambda: tmp_path / "claude")
    cproj = tmp_path / "claude" / "projects" / "x"
    cproj.mkdir(parents=True)
    (cproj / "sess-android.jsonl").write_text(
        json.dumps({"type": "user", "turnOrigin": "human", "cwd": str(repo),
                    "message": {"content": "Refactor android/MainActivity.kt Compose layout"}}, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )

    result = build_project_map(repo, cfg=cfg, store=store, state=st)
    assert result["available"] is True
    assert result["project"] == repo.name
    assert result["head"] != ""

    by_id = {s["id"]: s for s in result["subsystems"]}
    assert {"ecp", "android", "tests"}.issubset(by_id.keys())
    assert by_id["ecp"]["label"] == "Core Engine"
    assert len(by_id["ecp"]["commits"]) == 1
    assert any(c["id"] == "c-ecp1" for c in by_id["ecp"]["chats"])
    assert any(c["source"] == "claude" for c in by_id["android"]["chats"])

    # Cached brief persists and loads cleanly on next call
    save_cached_brief(state_dir, repo, "ecp", "Done: scene graph ready.\nNext: add bench.", result["head"])
    result2 = build_project_map(repo, cfg=cfg, store=store, state=st)
    by_id2 = {s["id"]: s for s in result2["subsystems"]}
    assert by_id2["ecp"]["brief"].startswith("Done: scene graph ready.")
