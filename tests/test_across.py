"""One job over many projects: a chat in each, on a branch of its own, one question at the end, and the merge after a yes."""
from __future__ import annotations

import os
import subprocess
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import across, children, desk_children, folder_lock, jobs, subchat
from rat.children import Refused, WAKE_HEAD
from rat.config import WakeupConfig
from rat.desk_chat import own_note
from rat.home_chat import PROJECTS
from rat.line import line
from rat.runtime import ExecutionManager, deliver_subchat_result, session_key
from rat.session import SessionManager
from rat.store import SessionTurn, WorkspaceStore

TOP = "home-Github"


def git(repo: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, text=True).stdout.strip()


class World:
    def __init__(self, tmp: Path, monkeypatch) -> None:
        self.base = (tmp / "Github").resolve()
        self.repos = {n: self._repo(n) for n in ("alpha", "beta", "gamma")}
        (self.base / "alias").symlink_to(self.base / "alpha")
        self.store = WorkspaceStore(WakeupConfig(state_dir=tmp / "state"))
        self.store.record_project_visit(self.repos["alpha"], self.store.load_state())
        self.em = ExecutionManager(SimpleNamespace(cfg=self.store.cfg, store=self.store), SessionManager(self.store))
        self.sent: list[tuple[str, str, str]] = []
        self.work = lambda folder, cid, prompt: (folder / "app.py").write_text("x = 1\n")
        self.says = lambda folder, cid: "Formatted."
        monkeypatch.setattr(self.em, "submit", self._submit)
        monkeypatch.setattr(folder_lock, "WAIT_S", 0.01)
        monkeypatch.setattr(across, "RAT_ROOT", self.repos["alpha"])

    def _repo(self, name: str) -> Path:
        repo = self.base / name
        repo.mkdir(parents=True)
        git(repo, "init", "-q", "-b", "main")
        git(repo, "config", "user.name", "T")
        git(repo, "config", "user.email", "t@example.com")
        (repo / "app.py").write_text("x=1\n")
        git(repo, "add", ".")
        git(repo, "commit", "-qm", "first")
        return repo

    def _submit(self, folder, chat_id, prompt, config=None, **kw):
        folder = Path(folder)
        self.sent.append((folder.name, chat_id, prompt))
        children.new_request(self.store, folder, chat_id, prompt)  # as the real one does
        if chat_id != TOP and not prompt.startswith(WAKE_HEAD):
            self.work(folder, chat_id, prompt)
        text = self.says(folder, chat_id)
        self.store.append_turn(folder, SessionTurn.make("claude", prompt, text, "verified", tokens=1000), chat_id=chat_id)
        deliver_subchat_result(self.store, folder, chat_id, chat_id, SimpleNamespace(response_text=text, result=SimpleNamespace(exit_code=0)), None)

    def open(self, *words: str) -> tuple[list[str], dict[str, str]]:
        return across.open_in_projects(self.store, self.base, TOP, list(words), owner=os.getpid())

    def run(self) -> None:
        desk_children.run_until_done(self.store, self.em, self.base, poll_s=0.001)

    def user_writes(self) -> None:
        children.new_request(self.store, self.base, TOP, "yes")

    def links(self) -> dict[str, dict]:
        return {Path(v["repo"]).name: {**v, "id": k} for k, v in subchat.load_links(self.store, self.base).items() if v.get("repo")}


@pytest.fixture
def w(tmp_path, monkeypatch) -> World:
    return World(tmp_path, monkeypatch)


def test_reformat_everything(w: World):
    (w.repos["gamma"] / "app.py").write_text("half done")
    opened, left = w.open("*=format: reformat all files")
    assert (opened, left) == (["alpha", "beta"], {"gamma": "it has uncommitted work"})  # the alias is alpha, not a fourth one
    w.run()
    assert [(f, c == TOP) for f, c, _ in w.sent] == [("alpha", False), ("beta", False), ("Github", True)]
    told = w.sent[-1][2]
    assert "2 done, 1 skipped" in told and "[gamma · left out: it has uncommitted work]" in told
    assert "[alpha · done: 1 file changed, on branch rat/format-" in told and "do yourself what failed" not in told

    for name in ("alpha", "beta"):  # nothing in the projects before the yes
        assert (w.repos[name] / "app.py").read_text() == "x=1\n" and git(w.repos[name], "status", "--porcelain") == ""
    with pytest.raises(Refused, match="ask the user first"):
        across.merge(w.store, w.base, TOP)
    w.user_writes()
    assert across.merge(w.store, w.base, TOP) == ["alpha: merged into main", "beta: merged into main"]
    for name in ("alpha", "beta"):
        assert (w.repos[name] / "app.py").read_text() == "x = 1\n"
        assert git(w.repos[name], "log", "-1", "--format=%s|%an") == "format|T"
        assert git(w.repos[name], "branch", "--format=%(refname:short)") == "main" and git(w.repos[name], "worktree", "list").count("\n") == 0
    assert (w.repos["gamma"] / "app.py").read_text() == "half done"
    assert across.merge(w.store, w.base, TOP) == ["there is nothing left to merge"]


def test_a_conflict_leaves_the_project_as_it_was(w: World):
    w.open("alpha=format: reformat", "beta=format: reformat")
    w.run()
    (w.repos["alpha"] / "app.py").write_text("x=2\n")
    git(w.repos["alpha"], "commit", "-qam", "mine")
    w.user_writes()
    first, second = across.merge(w.store, w.base, TOP)
    assert first.startswith("alpha: not merged: it conflicts with main in app.py; the branch is rat/format-")
    assert second == "beta: merged into main"
    assert (w.repos["alpha"] / "app.py").read_text() == "x=2\n" and git(w.repos["alpha"], "status", "--porcelain") == ""


def test_a_project_with_nothing_to_change_is_not_asked_about(w: World):
    w.work = lambda *a: None
    w.open("alpha=format: reformat")
    w.run()
    assert "[alpha · done: nothing to change]" in w.sent[-1][2] and "There is nothing to merge" in w.sent[-1][2]


def test_a_failed_chat_is_named_and_not_merged(w: World, monkeypatch):
    git(w.repos["alpha"], "config", "core.hooksPath", str(w.base / "hooks"))
    (w.base / "hooks").mkdir()
    hook = w.base / "hooks" / "pre-commit"
    hook.write_text("#!/bin/sh\necho 'tests are red' >&2\nexit 1\n")
    hook.chmod(0o755)
    w.open("alpha=format: reformat")
    w.run()
    assert "git did not take the commit: tests are red" in w.sent[-1][2] and "1 failed" in w.sent[-1][2]
    w.user_writes()
    assert across.merge(w.store, w.base, TOP) == ["there is nothing left to merge"]


def test_a_chat_in_a_project_opens_smaller_ones_there(w: World, monkeypatch):
    def work(folder, cid, prompt):
        if "big job" in prompt:
            children.open_children(w.store, folder, cid, ["part: do a part"], owner=os.getpid())
        (folder / f"{cid}.txt").write_text("x")

    w.work = work
    w.open("alpha=big: big job", "beta=small: small job")
    w.run()
    big, small = w.links()["alpha"]["id"], w.links()["beta"]["id"]
    order = [c for _, c, _ in w.sent]
    assert order[0] == big and order.count(big) == 2 and order[-1] == TOP and small in order
    assert w.sent[-1][2].count(" · done: ") == 2
    # every token counts towards the one request
    links = subchat.load_links(w.store, w.base)
    assert children.spent(w.store, w.base, links, w.links()["alpha"]["family"]) == 4000
    copy = Path(w.links()["alpha"]["in"])
    assert children.spent(w.store, copy, subchat.load_links(w.store, copy), w.links()["alpha"]["family"]) == 4000


def test_projects_are_worked_on_side_by_side_but_a_folder_by_one_chat_at_a_time(w: World, monkeypatch):
    for name in ("delta", "epsilon"):
        w.repos[name] = w._repo(name)
    now: list[Path] = []
    seen: list[list[Path]] = []

    def work(folder, cid, prompt):
        if "big job" in prompt:
            children.open_children(w.store, folder, cid, ["one: do a part", "two: do a part"], owner=os.getpid())
        time.sleep(0.15)

    def submit(folder, chat_id, prompt, config=None, **kw):
        folder, key = Path(folder), session_key(Path(folder), chat_id)
        w.em._runs[key] = SimpleNamespace(project_dir=folder)
        now.append(folder)
        seen.append(list(now))

        def turn():
            w._submit(folder, chat_id, prompt)
            now.remove(folder)
            del w.em._runs[key]

        threading.Thread(target=turn).start()

    w.work = work
    monkeypatch.setattr(w.em, "submit", submit)
    w.open("*=small: small job", "alpha=big: big job")
    w.run()

    def project_of(path: Path) -> str:
        parts = path.parts
        return parts[parts.index(".rat_worktrees") - 1] if ".rat_worktrees" in parts else path.name

    # Project copies still run at most AT_ONCE at a time. A project's own workers may run beside that copy, in worktrees.
    assert max(len({project_of(p) for p in at}) for at in seen) == children.AT_ONCE == 3
    assert seen[-1] == [w.base] and "5 done" in w.sent[-1][2]  # Projects goes on when all have ended, alone
    assert sum(f == "Github" for f, _, _ in w.sent) == 1


def _jobs(w: World) -> dict[str, dict]:
    return {p["project"]: p for p in line(w.store, include_all_archived=True, fallback=w.repos["alpha"])["projects"]}


def test_the_chats_stand_in_their_projects_before_and_after_the_merge(w: World):
    w.store.ensure_chat(w.base, TOP, "Projects")
    w.store.append_turn(w.base, SessionTurn.make("claude", "format", "Opened.", "verified"), chat_id=TOP)
    w.open("alpha=format: reformat")
    got = _jobs(w)
    [job] = got["alpha"]["jobs"]
    assert (job["title"], job["state"], job["note"], job.get("openedBy")) == ("format", "queued", "waits its turn", None)
    assert got[PROJECTS]["home"]["note"] == "0 of 1 smaller chats done"
    w.run()
    w.user_writes()
    across.merge(w.store, w.base, TOP)
    [job] = _jobs(w)["alpha"]["jobs"]
    assert (job["id"], job["state"]) == (w.links()["alpha"]["id"], "finished")


def test_what_the_user_adds_in_such_a_chat_is_merged_too(w: World):
    w.open("alpha=format: reformat")
    w.run()
    (Path(w.links()["alpha"]["in"]) / "more.py").write_text("y = 2\n")
    w.user_writes()
    assert across.merge(w.store, w.base, TOP) == ["alpha: merged into main"]
    assert (w.repos["alpha"] / "more.py").exists()


def test_jobs_are_checked_before_anything_is_opened(w: World):
    for words, why in ((["delta=x"], "no project 'delta'"), (["reformat"], "<project>=<job>"), (["alpha= "], "<project>=<job>")):
        with pytest.raises(Refused, match=why):
            w.open(*words)
    assert w.links() == {}
    w.open("*=format: all", "beta=name: rename it")
    assert {n: link["task"] for n, link in w.links().items()} == {"alpha": "format: all", "beta": "name: rename it", "gamma": "format: all"}
    with pytest.raises(Refused, match="already"):
        w.open("alpha=again: once more")


def test_stop_takes_the_unused_copies_away(w: World):
    w.open("*=format: reformat")
    assert desk_children.stop(w.store, w.base, TOP) == 3
    assert all(git(r, "worktree", "list").count("\n") == 0 and git(r, "branch", "--format=%(refname:short)") == "main" for r in w.repos.values())
    w.run()
    assert w.sent == []


def test_only_projects_is_told_how(w: World, monkeypatch):
    monkeypatch.setattr(jobs, "OWNER_PID", 1)
    with jobs.for_chat(w.store.cfg.state_dir, w.base, TOP):
        hint = across.prompt_hint(w.store, w.base, TOP)
        assert "alpha, beta, gamma" in hint and "rat.across open" in hint and "SMALLER CHATS" not in hint
    with jobs.for_chat(w.store.cfg.state_dir, w.repos["alpha"], "c-1"):
        assert "SMALLER CHATS" in across.prompt_hint(w.store, w.repos["alpha"], "c-1")


def test_the_commands_the_agent_runs(w: World, monkeypatch, capsys):
    monkeypatch.setenv("RAT_JOBS_DIR", str(w.store.cfg.state_dir / "jobs"))
    monkeypatch.setenv("RAT_JOB_PROJECT", str(w.base))
    monkeypatch.setenv("RAT_JOB_CHAT", TOP)
    (w.repos["gamma"] / "app.py").write_text("half done")
    assert across.main(["open", "--", "*=format: reformat"]) == 0
    out = capsys.readouterr().out
    assert "left out gamma: it has uncommitted work" in out and "opened a chat in: alpha, beta" in out
    assert across.main(["merge"]) == 1
    assert "have not ended" in capsys.readouterr().err
    monkeypatch.setenv("RAT_JOB_PROJECT", str(w.repos["alpha"]))
    assert across.main(["open", "--", "beta=x: y"]) == 1
    assert "only in the chat called Projects" in capsys.readouterr().err


def test_every_turn_of_projects_says_the_rule_and_a_direct_edit_is_named(w: World, monkeypatch):
    monkeypatch.setattr(jobs, "OWNER_PID", 1)
    with jobs.for_chat(w.store.cfg.state_dir, w.base, TOP):
        assert "Do not edit files inside the projects" in across.reminder(w.store, w.base)
        assert across.reminder(w.store, w.repos["alpha"]) == ""
    edits = ["beta/app.py", str(w.base / "alpha" / "app.py"), "NOTES.md", "../elsewhere/x.py"]
    assert across.edited_from_above(w.base, edits) == ["alpha", "beta"]
    assert own_note(f"{across.DIRECT_HEAD} alpha, beta") == ("Edited directly in the project, not on a branch: alpha, beta", "")


# ── one command in every project ────────────────────────────────────────────

FORMAT = "format: sed -i.bak 's/=/ = /' app.py && rm app.py.bak"


def test_one_command_in_every_project_without_a_chat(w: World):
    (w.repos["gamma"] / "app.py").write_text("half done")
    (w.repos["beta"] / "app.py").write_text("no sign\n")
    git(w.repos["beta"], "commit", "-qam", "nothing to format")
    lines, left = across.run_in_projects(w.store, w.base, TOP, [FORMAT])
    assert lines[0].startswith("alpha: 1 file changed, on branch rat/format-") and lines[1] == "beta: nothing to change"
    assert left == {"gamma": "it has uncommitted work"}
    assert (w.repos["alpha"] / "app.py").read_text() == "x=1\n" and git(w.repos["beta"], "worktree", "list").count("\n") == 0
    w.run()
    assert w.sent == []  # nobody is started or woken: the agent has the results already

    with pytest.raises(Refused, match="ask the user first"):
        across.merge(w.store, w.base, TOP)
    w.user_writes()
    assert across.merge(w.store, w.base, TOP) == ["alpha: merged into main"]
    assert (w.repos["alpha"] / "app.py").read_text() == "x = 1\n"
    assert git(w.repos["alpha"], "log", "-1", "--format=%s") == "format"


def test_a_command_that_fails_or_hangs_leaves_nothing(w: World, monkeypatch):
    monkeypatch.setattr(across, "COMMAND_S", 1)
    lines, _ = across.run_in_projects(w.store, w.base, TOP, ["bad: echo half > new.py; echo 'no such tool' >&2; exit 3", "alpha"])
    assert lines == ["alpha: failed, nothing kept: exit code 3: no such tool"]
    lines, _ = across.run_in_projects(w.store, w.base, TOP, ["slow: echo half > new.py; sleep 30", "alpha", "beta"])
    assert lines == [f"{n}: failed, nothing kept: it took longer than 1 seconds" for n in ("alpha", "beta")]
    for n in ("alpha", "beta"):
        assert git(w.repos[n], "worktree", "list").count("\n") == 0 and git(w.repos[n], "branch", "--format=%(refname:short)") == "main"
    assert w.links() == {}


def test_a_project_can_get_a_chat_where_the_command_failed_but_not_two_works_at_once(w: World):
    across.run_in_projects(w.store, w.base, TOP, [FORMAT, "alpha"])
    across.run_in_projects(w.store, w.base, TOP, ["bad: exit 1", "beta"])
    assert across.run_in_projects(w.store, w.base, TOP, [FORMAT, "alpha"]) == ([], {"alpha": "this request has work there already"})
    assert w.open("beta=format: reformat") == (["beta"], {})
    w.run()
    w.user_writes()
    assert sorted(across.merge(w.store, w.base, TOP)) == ["alpha: merged into main", "beta: merged into main"]


def test_the_run_command_says_what_comes_next(w: World, monkeypatch, capsys):
    monkeypatch.setenv("RAT_JOBS_DIR", str(w.store.cfg.state_dir / "jobs"))
    monkeypatch.setenv("RAT_JOB_PROJECT", str(w.base))
    monkeypatch.setenv("RAT_JOB_CHAT", TOP)
    monkeypatch.setattr(across.signal, "signal", lambda *a: None)
    assert across.main(["run", "--", FORMAT, "alpha"]) == 0
    out = capsys.readouterr().out
    assert "alpha: 1 file changed, on branch" in out and "Do not merge now" in out
    assert across.main(["run", "--", "sed x"]) == 1
    assert "'<short name>: <command>'" in capsys.readouterr().err
    assert across.main(["run", "--", "nothing: true", "beta"]) == 0
    assert "There is nothing to merge." in capsys.readouterr().out


def test_what_waits_for_a_yes_is_named_with_its_command_until_it_is_merged(w: World, monkeypatch):
    monkeypatch.setattr(jobs, "OWNER_PID", 1)
    across.run_in_projects(w.store, w.base, TOP, [FORMAT, "alpha", "beta"])
    with jobs.for_chat(w.store.cfg.state_dir, w.base, TOP):
        assert "yes to be merged: alpha, beta. If their message says yes, run `" in across.reminder(w.store, w.base)
        git(w.repos["alpha"], "merge", "-q", next(k["branch"] for n, k in w.links().items() if n == "alpha"))  # by hand
        assert "to be merged: beta." in across.reminder(w.store, w.base)
        w.user_writes()
        assert across.merge(w.store, w.base, TOP) == ["alpha: nothing to change", "beta: merged into main"]
        assert "to be merged" not in across.reminder(w.store, w.base)
    assert all(git(w.repos[n], "worktree", "list").count("\n") == 0 for n in ("alpha", "beta"))


def test_a_copy_that_was_merged_by_hand_is_taken_away_with_the_next_request(w: World):
    across.run_in_projects(w.store, w.base, TOP, [FORMAT, "alpha"])
    git(w.repos["alpha"], "merge", "-q", w.links()["alpha"]["branch"])
    w.user_writes()
    w.open("beta=x: y")
    assert git(w.repos["alpha"], "worktree", "list").count("\n") == 0 and git(w.repos["alpha"], "branch", "--format=%(refname:short)") == "main"


def test_when_the_cap_is_used_up_the_rest_waits_for_a_yes_and_all_is_merged_together(w: World, monkeypatch):
    monkeypatch.setenv("RAT_LOOP_TOKEN_BUDGET", "500")  # each chat takes 1000
    monkeypatch.setattr(children, "AT_ONCE", 1)
    w.open("*=format: reformat")
    w.run()
    assert [f for f, _, _ in w.sent] == ["alpha", "Github"]
    told = w.sent[-1][2]
    assert "[beta · not started: the shared cap of 500 tokens is used up]" in told and "1 done, 2 skipped" in told
    assert "beta, gamma" in told and "rat.across more" in told and "or not. Only when" not in told  # one question, not two

    def more():
        return across.more(w.store, w.base, TOP, owner=os.getpid())

    with pytest.raises(Refused, match="ask the user first"):
        more()
    w.user_writes()
    (w.repos["gamma"] / "app.py").write_text("half done")
    assert more() == (["beta"], {"gamma": "it has uncommitted work"})
    with pytest.raises(Refused, match="not ended"):
        more()
    w.work = lambda *a: None  # nothing to change in beta: alpha still waits to be merged
    w.run()
    assert [f for f, _, _ in w.sent[2:]] == ["beta", "Github"] and "rat.across merge" in w.sent[-1][2]
    with pytest.raises(Refused, match="ask the user first"):
        across.merge(w.store, w.base, TOP)

    git(w.repos["gamma"], "checkout", "-q", "app.py")
    w.user_writes()
    w.work = lambda folder, cid, prompt: (folder / "app.py").write_text("x = 1\n")
    assert more() == (["gamma"], {})
    w.run()
    w.user_writes()
    assert across.merge(w.store, w.base, TOP) == ["alpha: merged into main", "beta: nothing to change", "gamma: merged into main"]
    w.user_writes()
    with pytest.raises(Refused, match="nothing is left"):
        more()


def test_a_project_the_user_worked_on_in_its_copy_is_not_started_over(w: World, monkeypatch):
    monkeypatch.setenv("RAT_LOOP_TOKEN_BUDGET", "500")
    monkeypatch.setattr(children, "AT_ONCE", 1)
    w.open("alpha=format: reformat", "beta=format: reformat")
    w.run()
    w.user_writes()
    copy = Path(w.links()["beta"]["in"])
    with folder_lock.try_folder(w.store, copy):  # the user's turn runs there
        assert across.more(w.store, w.base, TOP, owner=os.getpid()) == ([], {"beta": "a chat is at work in its copy"})
    (copy / "app.py").write_text("mine\n")
    opened, left = across.more(w.store, w.base, TOP, owner=os.getpid())
    assert opened == [] and "work in its copy" in left["beta"] and (copy / "app.py").read_text() == "mine\n"


def test_every_turn_names_what_the_cap_kept_from_starting(w: World, monkeypatch):
    monkeypatch.setenv("RAT_LOOP_TOKEN_BUDGET", "500")
    monkeypatch.setattr(children, "AT_ONCE", 1)
    monkeypatch.setattr(jobs, "OWNER_PID", os.getpid())
    w.open("alpha=format: reformat", "beta=format: reformat")
    w.run()
    with jobs.for_chat(w.store.cfg.state_dir, w.base, TOP):
        said = across.reminder(w.store, w.base)
        assert "Not started, the cap was used up: beta." in said and "-m rat.across more" in said
        w.user_writes()
        across.more(w.store, w.base, TOP, owner=os.getpid())
        w.run()
        assert "Not started" not in across.reminder(w.store, w.base)


def test_a_run_stopped_half_way_records_the_branches_it_kept_and_starts_no_more(w: World, monkeypatch):
    monkeypatch.setattr(across, "AT_ONCE", 1)
    real = across._changes

    def changes(copy: Path, command: str) -> str:
        if copy.name == "beta":  # SIGTERM arrives while beta runs: sys.exit(143) in the main thread
            raise SystemExit(143)
        return real(copy, command)

    monkeypatch.setattr(across, "_changes", changes)
    with pytest.raises(SystemExit):
        across.run_in_projects(w.store, w.base, TOP, [FORMAT])
    assert set(w.links()) == {"alpha"}  # its branch is kept, so merge and tidy can find it
    assert git(w.repos["gamma"], "branch", "--format=%(refname:short)") == "main"  # never started


def test_a_chat_in_a_project_copy_counts_its_level_from_the_projects_chat(w: World):
    """The Projects chat is level 1 and its chat in a copy level 2: the copy's own links know only the copy, and counted
    that chat as level 1, so a chain under it reached level 4 when the deepest is 3."""
    w.open("alpha=big: big job")
    cid, copy = w.links()["alpha"]["id"], Path(w.links()["alpha"]["in"])
    (third,) = children.open_children(w.store, copy, cid, ["part: do a part"], owner=os.getpid())  # level 3
    with pytest.raises(Refused, match="deepest level"):
        children.open_children(w.store, copy, third, ["deeper: one more"], owner=os.getpid())  # would be level 4
    assert children.level(w.store, copy, third) == children.MAX_LEVELS


def test_a_chat_in_a_project_copy_shares_the_family_limit_of_the_request(w: World, monkeypatch):
    monkeypatch.setattr(children, "MAX_FAMILY", 4)
    w.open("alpha=a: job", "beta=b: job", "gamma=c: job")  # three chats of this request already
    cid, copy = w.links()["alpha"]["id"], Path(w.links()["alpha"]["in"])
    with pytest.raises(Refused, match="at most 4 chats"):
        children.open_children(w.store, copy, cid, ["x: one", "y: two"], owner=os.getpid())
    assert children.open_children(w.store, copy, cid, ["x: one"], owner=os.getpid())  # the fourth fits
