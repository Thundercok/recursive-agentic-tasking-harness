"""The graphs hold every chat: RAT's own, archived ones too, and the user's chats in Claude Code and Antigravity."""
from __future__ import annotations

import json
import os
import re
import sqlite3
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

import pytest

from rat import app_chats, chat_index, claude_log
from rat.config import WakeupConfig
from rat.line import line
from rat.project_map import build_capability_graph, build_project_map
from rat.session import SessionManager
from rat.store import SessionTurn, WorkspaceStore


def _git(cwd: Path, *args: str) -> None:
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args], cwd=cwd, check=True, capture_output=True)


class Home:
    """A person's machine: ~/Github with one repo, Claude Code's transcripts and Antigravity's."""

    def __init__(self, tmp: Path) -> None:
        self.github = (tmp / "Github").resolve()
        self.repo = self.github / "app"
        (self.repo / "ui").mkdir(parents=True)
        (self.repo / "ui" / "view.py").write_text("x = 1\n")
        _git(self.repo, "init", "-q")
        _git(self.repo, "add", ".")
        _git(self.repo, "commit", "-qm", "first")
        self.claude, self.agy = tmp / "claude", tmp / "agy"
        self.store = WorkspaceStore(WakeupConfig(state_dir=tmp / "state"))
        self.sessions = SessionManager(self.store)
        self.store.record_project_visit(self.repo, self.sessions.state)

    def claude_chat(self, sid: str, folder: Path, wrote: Path | None = None, origin: str = "human", prompt: str = "Fix the view") -> Path:
        rows: list[dict] = [{"type": "user", "turnOrigin": origin, "cwd": str(folder), "message": {"role": "user", "content": prompt}}]
        if wrote is not None:
            rows.append({"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "Edit", "input": {"file_path": str(wrote)}}]}})
        rows.append({"type": "assistant", "message": {"content": [{"type": "text", "text": "Fixed it."}]}})
        fp = self.claude / "projects" / re.sub(r"[^A-Za-z0-9]", "-", str(folder)) / f"{sid}.jsonl"
        fp.parent.mkdir(parents=True, exist_ok=True)
        fp.write_text("".join(json.dumps(r, separators=(",", ":")) + "\n" for r in rows))
        return fp

    def antigravity_chat(self, cid: str, folder: Path | None, wrote: Path | None = None, app: str = "antigravity") -> None:
        log = self.agy / "brain" / cid / ".system_generated" / "logs" / "transcript.jsonl"
        log.parent.mkdir(parents=True)
        calls = [{"name": "write_to_file", "args": {"TargetFile": str(wrote)}}] if wrote else []
        log.write_text("".join(json.dumps(r) + "\n" for r in (
            {"type": "USER_INPUT", "content": "<USER_REQUEST>\nPaint it\n</USER_REQUEST>"},
            {"type": "PLANNER_RESPONSE", "content": "Painted.", "tool_calls": calls})))
        db = sqlite3.connect(self.agy / "conversation_summaries.db")
        db.execute("create table if not exists conversation_summaries (conversation_id, title, preview, workspace_uris, app_data_dir)")
        if folder is not None:
            db.execute("insert into conversation_summaries values (?, 'Paint job', '', ?, ?)", (cid, json.dumps([folder.as_uri()]), app))
        db.commit()
        db.close()

    def cards(self) -> dict[str, chat_index.Card]:
        return {c.id: c for c in chat_index.cards(self.store.cfg.state_dir)}


@pytest.fixture
def home(tmp_path, monkeypatch) -> Home:
    h = Home(tmp_path)
    monkeypatch.setattr(claude_log, "claude_home", lambda: h.claude)
    monkeypatch.setattr(app_chats, "antigravity_home", lambda: h.agy)
    chat_index._home.cache_clear()
    return h


def test_chats_of_both_apps_are_found_with_the_files_they_wrote(home):
    home.claude_chat("s1", home.repo, home.repo / "ui" / "view.py")
    home.antigravity_chat("a1", home.repo, home.repo / "ui" / "view.py")
    got = home.cards()
    assert {k: (c.title, c.repo, c.files, c.turns) for k, c in got.items()} == {
        "claude:s1": ("Fix the view", "app", ("ui/view.py",), 1),
        "antigravity:a1": ("Paint job", "app", ("ui/view.py",), 1)}
    assert got["claude:s1"].last == "Fixed it."


def test_files_changed_by_a_shell_command_count_once_they_are_added_to_git(home):
    fp = home.claude_chat("s1", home.repo)
    call = {"type": "tool_use", "name": "Bash", "input": {"command": "sed -i x ui/view.py && git add ui/view.py -A 'ui/b.py' src . *.md && git commit -qm x"}}
    fp.write_text(fp.read_text() + json.dumps({"type": "assistant", "cwd": str(home.repo), "message": {"content": [call]}}, separators=(",", ":")) + "\n")
    assert home.cards()["claude:s1"].files == ("ui/view.py", "ui/b.py")


def test_runs_that_rat_started_are_not_counted_twice(home):
    home.claude_chat("s1", home.repo, origin="sdk")
    home.antigravity_chat("a1", home.repo, app="antigravity-cli")
    home.claude_chat("s2", home.repo)
    assert [c for c in home.cards() if c.startswith("claude")] == ["claude:s2"]


def test_a_worktree_a_renamed_and_a_deleted_repo_keep_their_chats(home, monkeypatch):
    tree = home.repo / ".claude" / "worktrees" / "x"
    home.claude_chat("s1", tree, tree / "ui" / "view.py")
    home.claude_chat("s2", home.github / "old-name")
    home.claude_chat("s3", home.github / "gone", home.github / "gone" / "lib" / "a.py")
    monkeypatch.setitem(chat_index._RENAMED_REPOS, "old-name", "app")
    got = home.cards()
    assert (got["claude:s1"].repo, got["claude:s1"].files) == ("app", ("ui/view.py",))
    assert got["claude:s2"].repo == "app"
    assert (got["claude:s3"].repo, got["claude:s3"].files) == ("gone", ("lib/a.py",))


def test_a_chat_opened_above_the_repos_goes_where_it_wrote(home):
    home.claude_chat("s1", home.github, home.repo / "ui" / "view.py")
    (home.github / "NOTES.md").write_text("x")
    home.claude_chat("s2", home.github, home.github / "NOTES.md")
    home.antigravity_chat("a1", None)
    got = home.cards()
    assert got["claude:s1"].repo == "app"
    assert got["claude:s2"].repo == got["antigravity:a1"].repo == chat_index.OTHER


def test_a_chat_that_moved_to_a_worktree_is_one_chat(home):
    old = home.claude_chat("s1", home.repo, prompt="start here")
    os.utime(old, (1, 1))
    home.claude_chat("s1", home.repo / ".claude" / "worktrees" / "x", prompt="go on there")
    [card] = chat_index.cards(home.store.cfg.state_dir)
    assert card.title == "go on there"
    assert chat_index.messages("claude:s1")[0]["content"] == "go on there"


def test_a_chat_that_only_worked_on_another_repo_is_with_that_repo(home, monkeypatch):
    other = home.github / "other"
    (other / ".git").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(home.github.parent))
    fp = home.claude_chat("s1", home.repo)
    call = {"type": "tool_use", "name": "Bash", "input": {"command": "cd ~/Github/other && git add lib/a.py; cd $X && git add b.py"}}
    fp.write_text(fp.read_text() + json.dumps({"type": "assistant", "cwd": str(home.repo), "message": {"content": [call]}}, separators=(",", ":")) + "\n")
    assert (home.cards()["claude:s1"].repo, home.cards()["claude:s1"].files[0]) == ("other", "lib/a.py")


def test_an_unchanged_transcript_is_read_once(home, monkeypatch):
    home.claude_chat("s1", home.repo)
    changed = home.claude_chat("s2", home.repo)
    home.cards()
    read = []
    real = app_chats.read_claude
    monkeypatch.setattr(app_chats, "read_claude", lambda fp: read.append(fp.stem) or real(fp))
    changed.write_text(changed.read_text() + "\n")
    assert len(home.cards()) == 2 and read == ["s2"]


def test_a_long_first_read_is_finished_by_the_next_calls(home):
    for n in range(3):
        home.claude_chat(f"s{n}", home.repo)
    state = home.store.cfg.state_dir
    assert chat_index.cards(state, seconds=-1) == []
    assert len(chat_index.cards(state)) == 3


def test_a_damaged_index_is_read_again(home):
    home.claude_chat("s1", home.repo)
    home.cards()
    (home.store.cfg.state_dir / chat_index.FILE).write_text('{"a": 1}')
    assert len(home.cards()) == 1


def test_a_secret_in_a_chat_stays_out(home):
    key = "sk-ant-api03-" + "a1B2" * 24
    home.claude_chat("s1", home.repo, prompt=f"use {key}")
    assert key not in home.cards()["claude:s1"].title
    assert key not in json.dumps(chat_index.messages("claude:s1"))


def test_one_chat_can_be_read(home):
    home.claude_chat("s1", home.repo)
    home.antigravity_chat("a1", home.repo)
    assert [(m["role"], m["content"]) for m in chat_index.messages("claude:s1")] == [("user", "Fix the view"), ("assistant", "Fixed it.")]
    assert [m["content"] for m in chat_index.messages("antigravity:a1")] == ["Paint it", "Painted."]
    assert chat_index.messages("claude:nope") == []


def test_a_renamed_repo_takes_its_old_chats_along(home):
    """The transcript does not change when the folder gets a new name."""
    home.claude_chat("s1", home.repo, home.repo / "ui" / "view.py")
    home.cards()
    home.repo.rename(home.github / "better-name")
    home.repo.symlink_to("better-name")
    chat_index._home.cache_clear()
    assert (home.cards()["claude:s1"].repo, home.cards()["claude:s1"].files) == ("better-name", ("ui/view.py",))


def test_rats_chats_from_before_a_rename_are_on_the_line(home):
    _rat_chats(home, 2)
    home.repo.rename(home.github / "better-name")
    home.repo.symlink_to("better-name")
    home.store.record_project_visit(home.github / "better-name", home.sessions.state)
    got = {p["project"]: {j["id"] for j in p["jobs"]} for p in line(home.store, include_all_archived=True)["projects"]}
    assert got["better-name"] == {"c-0", "c-1"}


def test_two_folders_of_one_repo_may_each_have_a_default_chat(home):
    tree = home.github / "side"
    _git(home.repo, "worktree", "add", "-q", str(tree))
    for folder, prompt in ((home.repo, "old one"), (tree, "new one")):
        home.store.record_project_visit(folder, home.sessions.state)
        home.store.append_turn(folder, SessionTurn.make("claude", prompt, "Done.", "verified"), chat_id="default")
    [app] = [p for p in line(home.store, include_all_archived=True)["projects"] if p["project"] == "app"]
    assert sorted(j["title"] for j in app["jobs"]) == ["new one", "old one"]
    assert len({j["id"] for j in app["jobs"]}) == 2


# ── the graphs ──────────────────────────────────────────────────────────────

def _rat_chats(home: Home, count: int) -> None:
    for n in range(count):
        home.store.append_turn(home.repo, SessionTurn.make("claude", f"job {n}", "Done.", "verified"), chat_id=f"c-{n}")
        home.store.archive_chat(home.repo, f"c-{n}", home.sessions.state)


def test_the_line_holds_every_chat(home):
    _rat_chats(home, 85)  # more than the old limit of 80
    os.utime(home.claude_chat("s1", home.repo, home.repo / "ui" / "view.py"), (time.time() - 300,) * 2)
    home.antigravity_chat("a1", home.github / "gone")
    got = {p["project"]: {j["id"]: j for j in p["jobs"]} for p in line(home.store, include_all_archived=True)["projects"]}
    assert {f"c-{n}" for n in range(85)} | {"claude:s1"} <= set(got["app"])
    job = got["app"]["claude:s1"]
    assert (job["source"], job["archived"], job["state"], job["files"]) == ("claude", True, "finished", ["ui/view.py"])
    assert set(got["gone"]) == {"antigravity:a1"}


def test_the_short_line_stays_rats_own(home):
    home.claude_chat("s1", home.repo)
    assert all("source" not in j for p in line(home.store)["projects"] for j in p["jobs"])


def test_areas_and_the_project_map_hold_the_other_apps_too(home):
    home.claude_chat("s1", home.repo, home.repo / "ui" / "view.py")
    home.antigravity_chat("a1", home.repo, home.repo / "ui" / "view.py")
    kw = {"cfg": home.store.cfg, "store": home.store}
    tied = {c["id"] for n in build_capability_graph(home.repo, **kw)["nodes"] for c in n["chats"]}
    assert tied == {"claude:s1", "antigravity:a1"}
    made = build_project_map(home.repo, **kw)
    assert {c["source"] for s in made["subsystems"] for c in s["chats"]} == {"claude", "antigravity"}


def test_a_known_index_is_fast(home):
    for n in range(200):
        home.claude_chat(f"s{n}", home.repo)
    home.cards()
    start = time.monotonic()
    assert len(home.cards()) == 200
    assert time.monotonic() - start < 1


def test_a_fresh_start_leaves_out_the_other_apps_chats_from_before_it(tmp_path, monkeypatch):
    home = Home(tmp_path)
    monkeypatch.setattr(claude_log, "claude_home", lambda: home.claude)
    monkeypatch.setattr(app_chats, "antigravity_home", lambda: home.agy)
    old, new = home.claude_chat("old", home.repo, prompt="From before"), home.claude_chat("new", home.repo, prompt="From after")
    now = time.time()
    os.utime(old, (now - 7200, now - 7200))
    state_dir = home.store.cfg.state_dir
    assert {c.id for c in chat_index.cards(state_dir)} == {"claude:old", "claude:new"}
    chat_index.start_fresh_at(state_dir, now - 3600)
    assert [c.id for c in chat_index.cards(state_dir)] == ["claude:new"]
    os.utime(old, (now, now))  # talked to again: it is part of the new start
    assert {c.id for c in chat_index.cards(state_dir)} == {"claude:old", "claude:new"}
    assert new.exists()


def _row(kind: str, content, **message) -> dict:
    return {"type": kind, "message": {"content": content, **message}}


ASKED = _row("user", [{"type": "text", "text": "And the footer?"}])
CALLS = _row("assistant", [{"type": "tool_use", "name": "Bash", "input": {}}], stop_reason="tool_use")
RESULT = _row("user", [{"type": "tool_result", "content": "ok"}])
ANSWER = _row("assistant", [{"type": "text", "text": "Done."}], stop_reason="end_turn")
NOTE = {"type": "last-prompt"}


@pytest.mark.parametrize(("rows", "silent_for", "working"), [
    ([ASKED], 0, True),
    ([ASKED, CALLS, NOTE], 400, True),  # a command that runs for minutes
    ([ASKED, CALLS, RESULT], 0, True),
    ([ASKED, CALLS, RESULT, ANSWER, NOTE], 0, False),  # ended a moment ago
    ([ASKED, CALLS, _row("user", [{"type": "text", "text": "[Request interrupted by user]"}])], 0, False),
    ([ASKED, ANSWER, _row("user", "<command-name>/model</command-name>")], 0, False),
    ([ASKED, CALLS], 3600, False),  # the app was closed in the middle
])
def test_a_claude_chat_is_at_work_until_its_turn_ends(home, rows, silent_for, working):
    fp = home.claude_chat("s1", home.repo)
    fp.write_text(fp.read_text() + "".join(json.dumps(r) + "\n" for r in rows))
    os.utime(fp, (time.time() - silent_for,) * 2)
    assert home.cards()["claude:s1"].working is working


def test_an_antigravity_chat_at_work_is_a_running_job(home):
    home.antigravity_chat("a1", home.repo, home.repo / "ui" / "view.py")
    home.claude_chat("s1", home.repo)
    out = line(home.store, home.sessions.state, fallback=home.repo, include_all_archived=True)
    jobs = {j["id"]: j for p in out["projects"] for j in p["jobs"]}
    assert (jobs["antigravity:a1"]["state"], jobs["antigravity:a1"]["step"]) == ("running", "do")  # its last step calls a tool
    assert (jobs["claude:s1"]["state"], jobs["claude:s1"]["archived"]) == ("finished", True)


def test_a_chat_at_work_is_where_it_writes_now(home):
    def edit(name: str, minute: int) -> dict:
        at = datetime.fromtimestamp(time.time() - 60 * minute, timezone.utc).isoformat().replace("+00:00", "Z")
        return {**_row("assistant", [{"type": "tool_use", "name": "Edit", "input": {"file_path": str(home.repo / name)}}], stop_reason="tool_use"), "timestamp": at}

    fp = home.claude_chat("s1", home.repo)
    rows = [edit("ui/old.py", 300), *(edit(f"ui/m{n}.py", 30 - n) for n in range(20)), edit("ui/m3.py", 1)]
    fp.write_text(fp.read_text() + "".join(json.dumps(r, separators=(",", ":")) + "\n" for r in rows))
    out = line(home.store, home.sessions.state, fallback=home.repo, include_all_archived=True)
    files = next(j for p in out["projects"] for j in p["jobs"] if j["id"] == "claude:s1")["files"]
    assert files[:2] == ["ui/m3.py", "ui/m19.py"] and len(files) == 20 and "ui/old.py" not in files
