"""/tree's scheduler: independent steps at the same time, each in its own worktree, merged back one by one."""
from __future__ import annotations

import json
import os
import queue
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import leaf_space
from rat import tree as T
from rat.tree import CallResult, CheckOutcome, Hooks, TreeRun, new_tree
from tests.test_tree import leaf, plan

GIVE_UP = '{"give_up": true}'
WAIT = 5


def git(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout


@pytest.fixture
def repo(tmp_path):
    r = tmp_path / "repo"
    r.mkdir()
    git(r, "init", "-q", "-b", "main")
    git(r, "config", "user.name", "t")
    git(r, "config", "user.email", "t@t")
    (r / "base.txt").write_text("base\n")
    git(r, "add", "-A")
    git(r, "commit", "-qm", "init")
    return r


def worktrees(repo):
    folder = repo / leaf_space.WORKTREES
    registered = git(repo, "worktree", "list", "--porcelain").count("worktree ") - 1
    return registered, sorted(p.name for p in folder.iterdir()) if folder.is_dir() else []


class Steps:
    """`do[leaf id](folder, attempt)` is the agent: it writes real files, and returns False when it did not finish.
    `replies` holds the planner's answers: the plan first (key "root"), then replacements by leaf id."""

    def __init__(self, repo, leaves, do=None, replies=None, cost=0.0, check=None):
        self.repo, self.do, self.cost = repo, do or {}, cost
        self.replies = {"root": plan(*leaves), **(replies or {})}
        self.attempts: dict[str, int] = {}
        self.prompts: dict[str, list[str]] = {}
        self.folders: dict[str, list[Path | None]] = {}
        self.events: list[dict] = []
        self.ask = None
        self.run_check = check

    def call(self, prompt, role, mode, meta):
        nid = meta["node_id"]
        self.prompts.setdefault(f"{role}:{nid}", []).append(prompt)
        if role == "planner":
            return CallResult(text=self.replies.get(nid, GIVE_UP), ok=True, cost_usd=self.cost, tokens=1)
        n = self.attempts[nid] = self.attempts.get(nid, 0) + 1
        self.folders.setdefault(nid, []).append(meta.get("workdir"))
        ok = self.do.get(nid, lambda folder, n: None)(meta.get("workdir") or self.repo, n) is not False
        return CallResult(text="ok", ok=ok, cost_usd=self.cost, tokens=1, error="" if ok else f"Error: {nid} broke")

    def check(self, cmd, cwd=None):
        if self.run_check is not None:
            return self.run_check(cmd, cwd)
        p = subprocess.run(cmd, shell=True, cwd=cwd or self.repo, capture_output=True, text=True)
        return CheckOutcome(p.returncode == 0, p.returncode, p.stdout + p.stderr)

    def hooks(self, spaces=True):
        n = iter(range(1000))

        def open_space(node, finished):
            return leaf_space.open_space(self.repo, f"tree-{self.tree.id}-{node.id}-{next(n)}",
                                         files=node.files, finished=finished)
        return Hooks(call=self.call, check=self.check, ask=self.ask, open_space=open_space if spaces else None)

    def run(self, tree=None, spaces=True, cancel=None, on_event=None, **kw):
        self.tree = tree or new_tree("goal", self.repo, "true", force_split=True, **kw)
        TreeRun(self.tree, self.hooks(spaces), self.state, on_event=on_event or self.events.append,
                cancel_event=cancel).run()
        return self.tree

    @property
    def state(self):
        return self.repo.parent / "state"

    def status(self):
        return {n.id: n.status for n in self.tree.nodes}


def put(name, text="x\n"):
    return lambda folder, n: (folder / name).write_text(text) and None


# ── at the same time ─────────────────────────────────────────────────────────

def test_independent_steps_overlap_and_both_land(repo):
    both = threading.Barrier(2)

    def work(name):
        def do(folder, n):
            both.wait(WAIT)  # breaks unless the other step runs now
            (folder / name).write_text(name)
        return do

    s = Steps(repo, [leaf("a", files=["a.txt"]), leaf("b", files=["b.txt"])], {"a": work("a.txt"), "b": work("b.txt")})
    before = git(repo, "rev-parse", "HEAD"), git(repo, "diff", "--cached"), git(repo, "branch")
    t = s.run()
    assert t.status == "done", t.reason
    assert (repo / "a.txt").read_text() == "a.txt" and (repo / "b.txt").read_text() == "b.txt"
    assert [n.changed_files for n in t.nodes] == [["a.txt"], ["b.txt"]]
    assert t.nodes[0].diff_stat == "a.txt +1 -0"
    assert (git(repo, "rev-parse", "HEAD"), git(repo, "diff", "--cached"), git(repo, "branch")) == before
    assert worktrees(repo) == (0, [])


def test_never_more_than_parallel_at_once(repo):
    lock, two = threading.Lock(), threading.Event()
    now, most = 0, 0

    def do(folder, n):
        nonlocal now, most
        with lock:
            now += 1
            most = max(most, now)
            if now == 2:
                two.set()
        assert two.wait(WAIT)
        with lock:
            now -= 1

    ids = [f"s{i}" for i in range(5)]
    t = Steps(repo, [leaf(i, files=[i]) for i in ids], dict.fromkeys(ids, do)).run(parallel=2)
    assert t.status == "done", t.reason
    assert most == 2


def test_steps_on_one_file_never_overlap_and_the_second_sees_the_first(repo):
    def second(folder, n):
        assert (folder / "Same.txt").read_text() == "one\n"
        (folder / "Same.txt").write_text("one\ntwo\n")

    s = Steps(repo, [leaf("a", files=["Same.txt"]), leaf("b", files=["same.txt"])],
              {"a": put("Same.txt", "one\n"), "b": second})
    assert s.run().status == "done", s.tree.nodes
    assert (repo / "Same.txt").read_text() == "one\ntwo\n"


def test_a_dependent_step_starts_from_its_dependencys_result(repo):
    s = Steps(repo, [leaf("a", files=["a.txt"]), leaf("b", deps=["a"], files=["b.txt"])],
              {"a": put("a.txt", "from a\n"),
               "b": lambda folder, n: (folder / "b.txt").write_text((folder / "a.txt").read_text()) and None})
    assert s.run().status == "done", s.tree.nodes
    assert (repo / "b.txt").read_text() == "from a\n"


# ── a step's own files ───────────────────────────────────────────────────────

def test_a_file_outside_the_step_fails_it_and_never_reaches_the_folder(repo):
    def do(folder, n):
        (folder / "a.txt").write_text("a")
        (folder / "other.txt").write_text("stray")

    s = Steps(repo, [leaf("a", files=["a.txt"])], {"a": do})
    assert s.run().status == "failed"
    line = "changed other.txt, which is not one of this step's files"
    assert line in s.prompts["planner:a"][0].splitlines()
    assert s.tree.nodes[0].error_lines == [line]
    assert not (repo / "other.txt").exists() and not (repo / "a.txt").exists()


def test_what_the_check_writes_neither_fails_the_step_nor_reaches_the_folder(repo):
    s = Steps(repo, [leaf("a", files=["a.txt"], check="echo x > report.txt; echo x >> base.txt; test -f fixed")],
              {"a": lambda folder, n: (folder / "a.txt").write_text("a") and None},
              {"a": json.dumps({"id": "a", "goal": "again", "files": ["a.txt"], "check":
                                "echo x > report.txt; echo x >> base.txt"})})
    assert s.run().status == "done", s.tree.nodes
    assert (repo / "a.txt").exists() and not (repo / "report.txt").exists()
    assert (repo / "base.txt").read_text() == "base\n"


@pytest.mark.parametrize("files", [["pkg/"], []])
def test_python_caches_neither_fail_a_step_nor_reach_the_folder(repo, files):
    def do(folder, n):
        for name in ("pkg/__pycache__", "__pycache__"):
            (folder / name).mkdir(parents=True)
            (folder / name / "m.cpython-312.pyc").write_bytes(b"\0")
        (folder / "old.pyc").write_bytes(b"\0")
        (folder / "pkg" / "m.py").write_text("m = 1\n")

    check = "mkdir -p tests/__pycache__; touch tests/__pycache__/t.pyc"
    s = Steps(repo, [leaf("a", files=files, check=check)], {"a": do})
    assert s.run().status == "done", s.tree.nodes
    assert s.tree.nodes[0].changed_files == ["pkg/m.py"] and s.attempts == {"a": 1}
    assert (repo / "pkg" / "m.py").exists() and not list(repo.rglob("*.pyc"))


def test_a_cache_file_the_step_names_is_merged(repo):
    s = Steps(repo, [leaf("a", files=["old.pyc"])], {"a": put("old.pyc")})
    assert s.run().status == "done", s.tree.nodes
    assert (repo / "old.pyc").exists()


def test_a_check_that_turns_a_file_into_a_folder_does_not_fail_the_step(repo):
    s = Steps(repo, [leaf("a", files=["a.txt"], check="rm base.txt; mkdir base.txt; touch base.txt/x")],
              {"a": put("a.txt")})
    assert s.run().status == "done", s.tree.nodes
    assert (repo / "a.txt").exists() and (repo / "base.txt").read_text() == "base\n"


def test_the_retry_continues_in_the_same_space(repo):
    found = []

    def do(folder, n):
        found.append((folder / "a.txt").exists())
        (folder / "a.txt").write_text(f"attempt {n}\n")
        return n == 2

    s = Steps(repo, [leaf("a", files=["a.txt"])], {"a": do},
              {"a": json.dumps({"id": "a", "goal": "again", "files": ["a.txt"], "no_check": "t"})})
    assert s.run().status == "done", s.tree.nodes
    assert found == [False, True] and len(set(s.folders["a"])) == 1
    assert (repo / "a.txt").read_text() == "attempt 2\n"


def test_a_failed_step_leaves_a_patch_and_an_untouched_folder(repo):
    s = Steps(repo, [leaf("a", files=["base.txt"], check="false")], {"a": put("base.txt", "changed\n")})
    t = s.run()
    fp = s.state / "trees" / f"{t.id}.a.patch"
    assert t.status == "failed" and str(fp) in t.nodes[0].result
    assert git(repo, "status", "--porcelain") == ""
    git(repo, "apply", str(fp))
    assert (repo / "base.txt").read_text() == "changed\n"
    assert worktrees(repo) == (0, [])


def test_the_users_edit_during_a_step_survives_and_the_step_starts_again_from_it(repo):
    def do(folder, n):
        if n == 1:
            (repo / "base.txt").write_text("the user's\n")
            (folder / "base.txt").write_text("the step's\n")
        else:
            (folder / "base.txt").write_text((folder / "base.txt").read_text() + "and the step's\n")

    s = Steps(repo, [leaf("a", files=["base.txt"])], {"a": do},
              {"a": json.dumps({"id": "a", "goal": "again", "files": ["base.txt"], "no_check": "t"})})
    assert s.run().status == "done", s.tree.nodes
    assert "could not be merged" in s.prompts["planner:a"][0]
    assert (repo / "base.txt").read_text() == "the user's\nand the step's\n"
    assert len(set(s.folders["a"])) == 2


def test_the_retry_does_not_fail_on_a_stray_file_of_the_first_attempt(repo):
    def do(folder, n):
        (folder / "a.txt").write_text("a")
        if n == 1:
            (folder / "scratch.txt").write_text("notes")

    s = Steps(repo, [leaf("a", files=["a.txt"])], {"a": do},
              {"a": json.dumps({"id": "a", "goal": "again", "files": ["a.txt"], "no_check": "t"})})
    assert s.run().status == "done", s.tree.nodes
    assert (repo / "a.txt").exists() and not (repo / "scratch.txt").exists()


def test_a_project_in_a_subfolder_names_its_files_from_there(repo):
    sub = repo / "app"
    sub.mkdir()
    (sub / "in.txt").write_text("in\n")
    s = Steps(sub, [leaf("a", files=["a.txt"]), leaf("b", files=["b.txt"])],
              {"a": put("a.txt"), "b": lambda folder, n: (folder.parent / "base.txt").write_text("out") and None})
    s.run()
    assert s.status() == {"a": "done", "b": "failed"}
    assert s.tree.nodes[1].error_lines == ["changed ../base.txt, which is not one of this step's files"]
    assert (sub / "a.txt").exists() and (repo / "base.txt").read_text() == "base\n"


# ── work that git does not show ─────────────────────────────────────────────

def again(name, files, **kw):
    return json.dumps({"id": name, "goal": "again", "files": files, **(kw or {"no_check": "t"})})


def test_a_declared_file_that_git_ignores_reaches_the_folder(repo):
    (repo / ".gitignore").write_text("data/\n")
    s = Steps(repo, [leaf("a", files=["data/seed.json"], check="test -s data/seed.json"), leaf("b", files=["b.txt"])],
              {"a": lambda folder, n: (folder / "data").mkdir() or put("data/seed.json", "{}")(folder, n),
               "b": put("b.txt")})
    assert s.run().status == "done", s.tree.nodes
    assert (repo / "data" / "seed.json").read_text() == "{}" and s.tree.nodes[0].changed_files == ["data/seed.json"]


def test_a_project_in_an_ignored_folder_runs_in_the_folder(repo):
    (repo / ".gitignore").write_text("scratch/\n")
    inner = repo / "scratch" / "proj"
    inner.mkdir(parents=True)
    (inner / "app.py").write_text("V = 1\n")
    s = Steps(inner, [leaf("a", files=["app.py"], check="grep -q 2 app.py"), leaf("b", files=["n.py"])],
              {"a": put("app.py", "V = 2\n"), "b": put("n.py")})
    assert s.run().status == "done", s.tree.nodes
    assert (inner / "app.py").read_text() == "V = 2\n" and (inner / "n.py").exists()
    assert s.folders == {"a": [None], "b": [None]}


@pytest.fixture
def nested(repo, tmp_path):
    """`lib` is a submodule, `own` a repository that the outer one does not know."""
    for folder in (tmp_path / "lib", repo / "own"):
        folder.mkdir()
        git(folder, "init", "-q")
        (folder / "l.py").write_text("V = 1\n")
        git(folder, "add", "-A")
        git(folder, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "l")
    git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", str(tmp_path / "lib"), "lib")
    git(repo, "commit", "-qm", "lib", "--", "lib", ".gitmodules")
    return repo


@pytest.mark.parametrize("name", ["lib/l.py", "own/l.py"])
def test_a_step_in_a_submodule_or_nested_repo_makes_the_steps_run_in_the_folder_one_at_a_time(nested, name):
    now = []

    def do(file):
        def work(folder, n):
            now.append(file)
            assert len(now) == 1
            time.sleep(0.05)
            put(file, "V = 2\n")(folder, n)
            now.remove(file)
        return work

    s = Steps(nested, [leaf("a", files=[name], check=f"grep -q 2 {name}"), leaf("b", files=["b.txt"])],
              {"a": do(name), "b": do("b.txt")})
    assert s.run().status == "done", s.tree.nodes
    assert (nested / name).read_text() == "V = 2\n" and s.folders == {"a": [None], "b": [None]}


def test_a_replacement_that_names_a_submodule_goes_on_in_the_folder(nested):
    def do(folder, n):
        (folder / "lib" / "l.py").write_text("V = 2\n")

    s = Steps(nested, [leaf("a", files=[])], {"a": do}, {"a": again("a", ["lib/l.py"])})
    assert s.run().status == "done", s.tree.nodes
    assert "lib/" in s.prompts["planner:a"][0] and s.folders["a"][1] is None and len(s.folders["a"]) == 2
    assert (nested / "lib" / "l.py").read_text() == "V = 2\n"


def test_a_tracked_env_file_is_merged(repo):
    (repo / ".env").write_text("PORT=1\n")
    git(repo, "add", "-f", ".env")
    git(repo, "commit", "-qm", "env")
    s = Steps(repo, [leaf("a", files=[".env"], check="grep -q PORT=2 .env")], {"a": put(".env", "PORT=2\n")})
    assert s.run().status == "done", s.tree.nodes
    assert (repo / ".env").read_text() == "PORT=2\n"


def test_a_step_whose_only_work_is_ignored_fails_and_names_it_and_may_then_declare_it(repo):
    (repo / ".gitignore").write_text("*.log\n")
    (repo / "out.log").write_text("the user's\n")

    def do(folder, n):
        with (folder / "out.log").open("a") as f:
            f.write("the step's\n")

    check = "grep -q step out.log"
    s = Steps(repo, [leaf("a", files=["a.txt"], check=check)], {"a": do}, {"a": again("a", ["out.log"], check=check)})
    line = "git ignores these, they were not taken over: out.log; a step that must deliver one has to declare it"
    assert s.run().status == "done", s.tree.nodes
    assert line in s.prompts["planner:a"][0].splitlines()
    assert (repo / "out.log").read_text() == "the user's\nthe step's\n"  # it started from the user's
    (repo / "out.log").write_text("the user's\n")
    s = Steps(repo, [leaf("a", files=["a.txt"], check=check)], {"a": do})
    assert s.run().status == "failed" and s.tree.nodes[0].error_lines == [line]


@pytest.mark.parametrize("check", ["test -f base.txt", ""])
def test_a_step_that_rightly_changes_nothing_is_done_whatever_its_agent_built(repo, check):
    (repo / ".gitignore").write_text("dist/\n")

    def do(folder, n):
        (folder / "dist").mkdir()
        put("dist/x.js")(folder, n)

    s = Steps(repo, [leaf("a", files=["base.txt"], check=check)], {"a": do})
    assert s.run().status == "done", s.tree.nodes
    assert s.attempts == {"a": 1} and not (repo / "dist").exists()
    assert s.tree.nodes[0].result.endswith("; git ignores these, they were not taken over: dist/x.js; "
                                           "a step that must deliver one has to declare it")


@pytest.mark.parametrize("name, status", [("build/dep", "done"), ("own", "failed")])
def test_a_repository_that_a_step_made_is_build_output_only_where_git_ignores_it(repo, name, status):
    (repo / ".gitignore").write_text("build/\n")

    def do(folder, n):
        (folder / name).mkdir(parents=True)
        git(folder / name, "init", "-q")
        put(f"{name}/f.txt")(folder, n)
        git(folder / name, "add", "-A")
        git(folder / name, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "own")

    s = Steps(repo, [leaf("a", files=[])], {"a": do})
    assert s.run().status == status, s.tree.nodes
    assert f"they were not taken over: {name}/" in s.tree.nodes[0].result


def test_a_cancel_while_the_check_runs_in_the_folder_is_a_cancel(repo):
    (repo / ".gitignore").write_text("*.log\n")
    cancel = threading.Event()

    def check(cmd, cwd=None):
        cancel.set()
        return CheckOutcome(False, -15, "")

    s = Steps(repo, [leaf("a", files=["base.txt"], check="true")], {"a": put("x.log")}, check=check)
    assert s.run(cancel=cancel).status == "cancelled" and s.status() == {"a": "waiting"}


def test_a_dependent_step_sees_its_dependencys_ignored_file_but_may_not_change_it(repo):
    (repo / ".gitignore").write_text("data/\n")

    def make(folder, n):
        (folder / "data").mkdir()
        put("data/seed.json", "{}")(folder, n)

    steps = [leaf("a", files=["data/seed.json"]),
             leaf("b", files=["b.txt"], deps=["a"], check="test -s data/seed.json")]
    s = Steps(repo, steps, {"a": make, "b": put("b.txt")})
    assert s.run().status == "done", s.tree.nodes
    assert s.tree.nodes[1].changed_files == ["b.txt"]
    (repo / "data" / "seed.json").unlink()
    (repo / "data").rmdir()
    s = Steps(repo, steps, {"a": make, "b": put("data/seed.json", "b's")})
    assert s.run().status == "failed"
    assert s.tree.nodes[1].error_lines == ["changed data/seed.json, which is not one of this step's files"]
    assert (repo / "data" / "seed.json").read_text() == "{}"


def test_a_declared_key_file_that_a_step_writes_fails_it(repo):
    (repo / ".gitignore").write_text(".env*\n")

    def do(folder, n):
        put("a.txt")(folder, n)
        put(".env.local", "K=2\n")(folder, n)

    s = Steps(repo, [leaf("a", files=["a.txt", ".env.local"])], {"a": do})
    assert s.run().status == "failed"
    assert s.tree.nodes[0].error_lines == ["changed .env.local, a file for keys that git ignores: RAT never takes one "
                                           "over, so it must be changed by hand"]
    s = Steps(repo, [leaf("a", files=["a.txt"])], {"a": do})  # not declared: a note
    assert s.run().status == "done" and "not taken over: .env.local" in s.tree.nodes[0].result


def test_only_merged_ignored_files_are_an_unknown_change_not_none(repo):
    (repo / ".gitignore").write_text("*.log\n")
    for do, status, proof in ((put("a.log"), "done", "unknown"), (lambda folder, n: None, "unverified", "no_change")):
        s = Steps(repo, [leaf("a", files=["a.log"])], {"a": do})
        s.tree = new_tree("goal", repo, "true", force_split=True)
        hooks = s.hooks()
        hooks.snapshot, hooks.prove = lambda: "start", lambda start, cmd: "no_change"
        TreeRun(s.tree, hooks, s.state).run()
        assert (s.tree.status, s.tree.proof) == (status, proof)


# ── paths of the user's folder ───────────────────────────────────────────────

def test_the_prompts_name_the_space_and_what_is_kept_names_the_folder(repo):
    check = f"cd {repo} && echo Error: $PWD/x && test -f done.txt"
    spaces = []

    def do(folder, n):
        spaces.append(folder)
        if n == 2:
            put("done.txt")(folder, n)

    def reply(folder):
        return json.dumps({"id": "a", "goal": f"again in {folder}/sub", "files": ["done.txt"],
                           "check": f"cd {folder} && test -f done.txt"})

    s = Steps(repo, [{**leaf("a", files=["done.txt"], check=check), "goal": f"fix {repo}/a.py"}], {"a": do})
    first = s.replies["root"]
    s.replies = SimpleNamespace(get=lambda nid, _: first if nid == "root" else reply(spaces[0]))
    s.tree = new_tree(f"goal in {repo}.", repo, "true", force_split=True)
    events = []
    TreeRun(s.tree, s.hooks(), s.state, on_event=events.append).run()
    node = s.tree.nodes[0]
    assert s.tree.status == "done", node
    assert (node.goal, node.check) == (f"again in {repo}/sub", f"cd {repo} && test -f done.txt")
    prompts = [*s.prompts["leaf:a"], *s.prompts["planner:a"]]
    assert len(prompts) == 3
    for text in prompts:
        assert str(repo) not in text.replace(str(spaces[0]), "")
    assert f"Your step: fix {spaces[0]}/a.py" in prompts[0] and f"exits 0: cd {spaces[0]} && echo" in prompts[0]
    (told,) = [e["detail"] for e in events if e["kind"] == "replan_start"]
    assert told == f"Error: {repo}/x"  # what is kept outlives the space


def test_without_a_space_the_prompt_is_as_written(repo):
    s = Steps(repo, [leaf("a", files=["a.txt"], check=f"cd {repo}")])
    s.run(spaces=False)
    assert f"exits 0: cd {repo}" in s.prompts["leaf:a"][0].splitlines()[-2]


def test_ignored_files_beside_a_real_change_are_a_note_and_a_checks_own_are_nothing(repo):
    (repo / ".gitignore").write_text("*.log\n")

    def do(folder, n):
        put("a.txt", "a" * n)(folder, n)
        put("agent.log")(folder, n)

    s = Steps(repo, [leaf("a", files=["a.txt"], check="touch check.log; grep -q aa a.txt")], {"a": do},
              {"a": again("a", ["a.txt"], check="grep -q aa a.txt")})
    assert s.run().status == "done", s.tree.nodes
    assert s.tree.nodes[0].result == ("check passed: grep -q aa a.txt; git ignores these, they were not taken over: "
                                      "agent.log; a step that must deliver one has to declare it")


def test_a_tracked_file_replaced_by_a_link_into_node_modules_fails_the_step(repo):
    (repo / ".gitignore").write_text("node_modules\n")
    (repo / "node_modules").mkdir()
    (repo / "node_modules" / "m.js").write_text("m\n")

    def do(folder, n):
        (folder / "base.txt").unlink()
        (folder / "base.txt").symlink_to(repo / "node_modules" / "m.js")

    s = Steps(repo, [leaf("a", files=["base.txt"])], {"a": do})
    assert s.run().status == "failed"
    assert s.tree.nodes[0].error_lines == [
        "replaced base.txt by a link to a file of the user's, which cannot be merged"]
    assert (repo / "base.txt").read_text() == "base\n"


def test_a_check_that_names_the_project_judges_the_step(repo):
    check = f"cd {repo} && grep -q base base.txt"
    s = Steps(repo, [leaf("a", files=["base.txt"], check=check)], {"a": put("base.txt", "broken\n")})
    assert s.run().status == "failed"
    assert s.tree.nodes[0].check == check and T._clip(check, 120) in s.tree.nodes[0].result
    assert (repo / "base.txt").read_text() == "base\n"


# ── the user's stash ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("how, status", [("done", "done"), ("failed", "failed"), ("cancelled", "cancelled")])
def test_a_stash_entry_a_step_takes_is_put_back(repo, how, status):
    (repo / "base.txt").write_text("the user's\n")
    git(repo, "stash", "push", "-qm", "mine")
    before, cancel = leaf_space.stashed(repo), threading.Event()

    def do(folder, n):
        if n == 1:
            git(folder, "stash", "pop", "-q")
        if how == "cancelled":
            cancel.set()
        return how != "failed"

    s = Steps(repo, [leaf("a", files=["base.txt"])], {"a": do})
    assert s.run(cancel=cancel).status == status
    assert leaf_space.stashed(repo) == before
    (ev,) = [e for e in s.events if e["kind"] == "stash_restored"]
    assert T.format_event(ev) == "  ! put back what a step took from your git stash: On main: mine"
    assert "Do not use `git stash`" in s.prompts["leaf:a"][0]


# ── one run at a time ────────────────────────────────────────────────────────

def test_a_running_tree_cannot_be_resumed_and_keeps_its_spaces(repo):
    inside, go_on = threading.Event(), threading.Event()

    def do(folder, n):
        inside.set()
        assert go_on.wait(WAIT)
        put("a.txt")(folder, n)

    s = Steps(repo, [leaf("a", files=["a.txt"])], {"a": do})
    runner = threading.Thread(target=s.run)
    runner.start()
    try:
        assert inside.wait(WAIT)
        fp = T.tree_file(s.state, s.tree.id)
        saved = fp.read_bytes()
        eng = SimpleNamespace(cfg=SimpleNamespace(state_dir=s.state))
        with pytest.raises(T.StillRunning, match=f"{s.tree.id} is still running"):
            T.run_tree(eng, repo, resume_id=s.tree.id, hooks=s.hooks())
        with pytest.raises(T.StillRunning):
            TreeRun(T.load_tree(s.state, s.tree.id), s.hooks(), s.state).run()
        assert fp.read_bytes() == saved and worktrees(repo)[0] == 1
    finally:
        go_on.set()
        runner.join()
    assert s.tree.status == "done", s.tree.nodes


def test_a_process_a_step_leaves_behind_does_not_keep_the_lock(repo):
    left = []

    def do(folder, n):
        left.append(subprocess.Popen(["sleep", "30"], close_fds=False, start_new_session=True))
        return False

    s = Steps(repo, [leaf("a", files=["a.txt"])], {"a": do})
    try:
        assert s.run().status == "failed"
        with T.running_lock(s.state, s.tree.id):
            pass
    finally:
        for proc in left:
            proc.kill()
            proc.wait()


def test_without_fcntl_there_is_no_lock(repo, monkeypatch):
    monkeypatch.setattr(T, "fcntl", None)
    with T.running_lock(repo, "t"), T.running_lock(repo, "t"):
        pass


# ── a cap between an attempt and its replan ──────────────────────────────────

def test_a_cap_before_the_replan_keeps_the_attempts_patch_and_the_replan(repo):
    s = Steps(repo, [leaf("a", files=["base.txt"], check="false")], {"a": put("base.txt", "work\n")}, cost=0.5)
    t = s.run(max_usd=1.0)
    fp = s.state / "trees" / f"{t.id}.a.patch"
    assert t.status == "stopped" and (t.nodes[0].status, t.nodes[0].replans) == ("waiting", 0)
    assert str(fp) in t.nodes[0].result and "+work" in fp.read_text()


def test_a_resume_gives_a_failed_step_its_replan_again(repo):
    s = Steps(repo, [leaf("a", files=["a.txt"])], {"a": lambda folder, n: n == 4}, {"a": again("a", ["a.txt"])})
    assert s.run().status == "failed" and s.tree.nodes[0].replans == 1
    t = s.run(tree=T.load_tree(s.state, s.tree.id))
    assert t.status == "done", t.nodes  # attempts 3 and 4
    assert s.attempts == {"a": 4}


# ── failures ─────────────────────────────────────────────────────────────────

def test_a_step_ordered_after_a_failed_one_still_runs(repo):
    order = []

    def fails(folder, n):
        order.append("a")
        return False

    again = json.dumps({"id": "a", "goal": "again", "files": ["x.txt"], "no_check": "t"})
    s = Steps(repo, [leaf("a", files=["x.txt"]), leaf("b", files=["x.txt"])],
              {"a": fails, "b": lambda folder, n: order.append("b")}, {"a": again})
    s.run()
    assert s.status() == {"a": "failed", "b": "done"}
    assert order == ["a", "a", "b"]  # never beside a's retry


def test_what_depends_on_a_failed_step_is_skipped_through_groups_too(repo):
    s = Steps(repo, [leaf("g", children=[leaf("g1", files=["1"]), leaf("g2", files=["2"])]),
                     leaf("b", deps=["g"], files=["3"]), leaf("c", deps=["b"], files=["4"])],
              {"g1": lambda folder, n: False})
    s.run()
    assert s.status() == {"g": "failed", "g1": "failed", "g2": "done", "b": "skipped", "c": "skipped"}


def test_a_replacement_that_shares_a_file_with_a_running_step_waits_for_it(repo):
    a_replanned, b_started = threading.Event(), threading.Event()

    def a(folder, n):
        if n == 1:
            assert b_started.wait(WAIT)
            return False
        (folder / "b.txt").write_text((folder / "b.txt").read_text() + "a\n")

    def b(folder, n):
        b_started.set()
        assert a_replanned.wait(WAIT)
        (folder / "b.txt").write_text("b\n")

    s = Steps(repo, [leaf("a", files=["a.txt"]), leaf("b", files=["b.txt"])], {"a": a, "b": b},
              {"a": json.dumps({"id": "a", "goal": "again", "files": ["b.txt"], "no_check": "t"})})
    seen = {}

    def listen(ev):
        if ev["kind"] == "replan_end":
            seen["status"] = ev["status"]
            a_replanned.set()

    assert s.run(on_event=listen).status == "done", s.tree.nodes
    assert seen["status"] == "waiting"
    assert (repo / "b.txt").read_text() == "b\na\n"


def test_a_replacement_that_needs_a_file_finished_meanwhile_starts_in_a_fresh_space(repo):
    b_ended = threading.Event()

    def a(folder, n):
        if n == 1:
            assert b_ended.wait(WAIT)
            return False
        (folder / "b.txt").write_text((folder / "b.txt").read_text() + "a\n")

    s = Steps(repo, [leaf("a", files=["a.txt"]), leaf("b", files=["b.txt"])], {"a": a, "b": put("b.txt", "b\n")},
              {"a": json.dumps({"id": "a", "goal": "again", "files": ["b.txt"], "no_check": "t"})})

    def listen(ev):
        if ev["kind"] == "node_end" and ev["node"] == "b":
            b_ended.set()

    assert s.run(on_event=listen).status == "done", s.tree.nodes
    assert (repo / "b.txt").read_text() == "b\na\n"


@pytest.mark.parametrize("where", ["open_space", "changed_files", "patch", "call"])
def test_an_error_in_one_step_fails_that_step_only(repo, monkeypatch, where):
    s = Steps(repo, [leaf("a", files=["a.txt"]), leaf("b", files=["b.txt"])], {"b": put("b.txt")})
    real = {name: getattr(leaf_space, name) for name in ("open_space", "changed_files", "patch")}

    def broken(first, *args, **kw):
        if "-a-" in str(args[0] if args else first.path):
            raise OSError("disk on fire")
        return real[where](first, *args, **kw)

    if where == "call":
        def boom(folder, n):
            raise KeyError("a bug")
        s.do["a"] = boom
    else:
        monkeypatch.setattr(leaf_space, where, broken)
    t = s.run()
    assert t.status == "failed" and s.status() == {"a": "failed", "b": "done"}
    assert ("KeyError: 'a bug'" if where == "call" else "disk on fire") in t.nodes[0].result
    assert T.load_tree(s.state, t.id).status == "failed"
    assert worktrees(repo) == (0, [])


def test_a_listener_that_raises_ends_the_run_with_every_space_closed(repo):
    s = Steps(repo, [leaf("a", files=["a"]), leaf("b", files=["b"])])

    def listen(ev):
        if ev["kind"] == "node_end":
            raise ValueError("bad listener")

    with pytest.raises(ValueError, match="bad listener"):
        s.run(on_event=listen)
    assert worktrees(repo) == (0, [])


# ── the cap, stops and cancel ────────────────────────────────────────────────

def _both_then_fail(ids):
    """Every step fails its first attempt once all of them run, so all need a planner call at the same time."""
    gate = threading.Barrier(len(ids))

    def do(folder, n):
        if n == 1:
            gate.wait(WAIT)
            return False
    return dict.fromkeys(ids, do)


def _again(i):
    return json.dumps({"id": i, "goal": "again", "files": [i], "no_check": "t"})


def _ask_with_both_waiting(s, answer):
    """An `ask` that answers only once both steps have seen that the $3 cap is reached."""
    asked, both, seen = [], threading.Event(), set()
    s.tree = t = new_tree("goal", s.repo, "true", force_split=True, max_usd=3.0)
    stop_reason = t.budget.stop_reason

    def watched():
        why = stop_reason()
        if why:
            seen.add(threading.get_ident())
            if len(seen) == 2:
                both.set()
        return why

    t.budget.stop_reason = watched

    def ask(kind, question):
        asked.append(kind)
        assert both.wait(WAIT)
        s.cost = 0.0  # what follows is free, so a second question could only come from the second step
        return answer
    s.ask = ask
    return asked


def test_two_steps_at_the_cap_ask_once(repo):
    s = Steps(repo, [leaf("a", files=["a"]), leaf("b", files=["b"])], _both_then_fail(["a", "b"]),
              {"a": _again("a"), "b": _again("b")}, cost=1.0)
    asked = _ask_with_both_waiting(s, True)
    t = s.run(s.tree)
    assert (asked, t.status, t.budget.max_usd) == (["budget"], "done", 6.0)


def test_one_no_is_enough_for_both_and_the_tree_can_resume(repo):
    s = Steps(repo, [leaf("a", files=["a"]), leaf("b", files=["b"])], _both_then_fail(["a", "b"]), cost=1.0)
    asked = _ask_with_both_waiting(s, False)
    t = s.run(s.tree)
    assert (asked, t.status) == (["budget"], "stopped")
    assert s.status() == {"a": "waiting", "b": "waiting"}
    assert worktrees(repo) == (0, [])


def test_a_stop_keeps_the_sibling_that_was_running(repo):
    stopped, b_started = threading.Event(), threading.Event()

    def b(folder, n):
        b_started.set()
        assert stopped.wait(WAIT)
        (folder / "b").write_text("b")

    s = Steps(repo, [leaf("a", files=["a"]), leaf("b", files=["b"]), leaf("c", files=["c"])], {"b": b})
    real = s.call

    def call(prompt, role, mode, meta):
        if meta["node_id"] == "a":
            assert b_started.wait(WAIT)
            return CallResult(text="", ok=False, blocked="quota is under the floor")
        return real(prompt, role, mode, meta)

    s.call = call
    s.tree = t = new_tree("goal", repo, "true", force_split=True, parallel=2)
    run = TreeRun(t, s.hooks(), s.state)
    need_yes = run._need_yes

    def tell(*args):
        try:
            need_yes(*args)
        finally:
            stopped.set()

    run._need_yes = tell
    run.run()
    assert (t.status, t.reason) == ("paused", "quota is under the floor")
    assert s.status() == {"a": "waiting", "b": "done", "c": "waiting"}
    assert (repo / "b").read_text() == "b" and "c" not in s.attempts


def test_cancel_ends_running_calls_and_checks_quickly_and_leaves_no_worktree(repo):
    """a is inside its agent and b inside its check, both through the real hooks, when the user cancels."""
    cancel, in_call = threading.Event(), threading.Event()
    in_check = repo.parent / "in_check"

    class Engine:
        cfg = SimpleNamespace(state_dir=repo.parent / "state", default_timeout=60.0)
        store = SimpleNamespace(get_check_cmd=lambda wd: "true")

        def execute_once(self, lane, prompt, workdir, *, mode, call_meta, cancel_event, **kw):
            if mode == "plan":
                text = plan(leaf("a", files=["a"]), leaf("b", files=["b"], check=f"touch {in_check}; sleep 50"))
            else:
                text = "ok"
                if call_meta["node_id"] == "a":
                    in_call.set()
                    assert cancel_event.wait(20)
            return SimpleNamespace(response_text=text, result=SimpleNamespace(
                exit_code=0, cost_usd=0.0, total_tokens=1, diff="", cancelled=cancel_event.is_set()))

    out = {}
    th = threading.Thread(target=lambda: out.update(tree=T.run_tree(
        Engine(), repo, "goal", force_split=True, planner="claude", builder="claude", cancel_event=cancel)))
    th.start()
    end = time.monotonic() + 20
    while not (in_call.is_set() and in_check.exists()) and time.monotonic() < end:
        threading.Event().wait(0.01)
    assert in_call.is_set() and in_check.exists()
    t0 = time.monotonic()
    cancel.set()
    th.join(20)
    assert time.monotonic() - t0 < 10
    assert out["tree"].status == "cancelled"
    assert [n.status for n in out["tree"].nodes] == ["waiting", "waiting"]
    assert worktrees(repo) == (0, [])


def in_time(run):
    """Run it on a thread and return what it raised; a hang fails the test instead of stopping the suite."""
    raised = []

    def work():
        try:
            run()
        except BaseException as exc:  # noqa: BLE001 - handed to the test
            raised.append(exc)
    th = threading.Thread(target=work, daemon=True)
    th.start()
    th.join(20)
    assert not th.is_alive(), "the tree hangs"
    return raised[0] if raised else None


INTERRUPTED = """
import json, signal, sys, threading
from pathlib import Path
from types import SimpleNamespace
from rat import tree as T
from tests.test_tree import leaf, plan

signal.signal(signal.SIGINT, signal.default_int_handler)  # ignored when the tests run in the background of a shell
repo, state = Path(sys.argv[1]), Path(sys.argv[2])

class Engine:
    cfg = SimpleNamespace(state_dir=state, default_timeout=60.0)
    store = SimpleNamespace(get_check_cmd=lambda wd: "true")

    def execute_once(self, lane, prompt, workdir, *, mode, call_meta, cancel_event, **kw):
        if mode == "build":
            print("in " + call_meta["node_id"], flush=True)
            assert cancel_event.wait(20)
        text = plan(leaf("a", files=["a"]), leaf("b", files=["b"]))
        return SimpleNamespace(response_text=text, result=SimpleNamespace(
            exit_code=0, cost_usd=0.0, total_tokens=1, diff="", cancelled=cancel_event.is_set()))

t = T.run_tree_interruptible(Engine(), repo, "goal", force_split=True, planner="claude", builder="claude",
                             on_cancel=lambda: print("cancelling", flush=True))
print(t.id, t.status, flush=True)
"""


def test_ctrl_c_cancels_the_tree_and_waits_for_its_end(repo):
    state, root = repo.parent / "state", Path(__file__).resolve().parent.parent
    p = subprocess.Popen([sys.executable, "-c", INTERRUPTED, str(repo), str(state)], cwd=root, text=True,
                         env=dict(os.environ, PYTHONPATH=str(root)), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                         start_new_session=True)
    try:
        assert {p.stdout.readline(), p.stdout.readline()} == {"in a\n", "in b\n"}
        os.killpg(p.pid, signal.SIGINT)  # as a terminal does: the whole group
        out, err = p.communicate(timeout=30)
    finally:
        p.kill()
    assert p.returncode == 0, err
    assert out.splitlines()[0] == "cancelling" and out.split()[-1] == "cancelled"
    saved = T.load_tree(state, out.split()[-2])
    assert (saved.status, [n.status for n in saved.nodes]) == ("cancelled", ["waiting", "waiting"])
    assert worktrees(repo) == (0, [])


@pytest.mark.parametrize("event_first", [True, False])
@pytest.mark.parametrize("git_says", ["error", "no repository"])
def test_a_git_command_ended_by_the_same_ctrl_c_is_a_cancel_not_a_failure(repo, monkeypatch, event_first, git_says):
    cancel = threading.Event()
    s = Steps(repo, [leaf("a", files=["a"])])

    def interrupted(*args, **kw):
        if event_first:
            cancel.set()
        else:
            threading.Timer(0.05, cancel.set).start()  # the signal reached git first
        if git_says == "error":
            raise RuntimeError("git was interrupted")

    monkeypatch.setattr(leaf_space, "open_space", interrupted)
    t = s.run(cancel=cancel)
    assert (t.status, s.status(), s.attempts) == ("cancelled", {"a": "waiting"}, {})


def test_a_merge_ended_by_the_same_ctrl_c_is_a_cancel_and_costs_no_replan(repo, monkeypatch):
    cancel = threading.Event()

    def interrupted(space):
        threading.Timer(0.05, cancel.set).start()
        return False, "git apply exit -2"

    monkeypatch.setattr(leaf_space, "merge", interrupted)
    s = Steps(repo, [leaf("a", files=["a"])], {"a": put("a")})
    t = s.run(cancel=cancel)
    assert (t.status, s.status(), t.nodes[0].replans) == ("cancelled", {"a": "waiting"}, 0)


def test_a_worktree_whose_removal_was_interrupted_goes_after_the_cancel(repo, monkeypatch):
    cancel = threading.Event()
    monkeypatch.setattr(leaf_space, "cleanup_worktree", lambda wt, real=leaf_space.cleanup_worktree: (
        real(wt) if cancel.is_set() and closed else closed.append(wt)))
    closed = []
    s = Steps(repo, [leaf("a", files=["a"])], {"a": lambda folder, n: cancel.set()})
    assert s.run(cancel=cancel).status == "cancelled"
    assert closed and worktrees(repo) == (0, [])


def test_a_cancel_during_the_last_attempts_check_leaves_the_step_to_the_resume(repo):
    cancel, checks = threading.Event(), []

    def check(cmd, cwd):
        checks.append(cmd)
        if len(checks) == 2:
            cancel.set()  # which ends the check
        return CheckOutcome(False, -9, "killed")

    s = Steps(repo, [leaf("a", files=["a"], check="x")], {"a": put("a")},
              {"a": json.dumps({"id": "a", "goal": "again", "files": ["a"], "check": "x"})}, check=check)
    t = s.run(cancel=cancel)
    assert (len(checks), t.status, s.status()) == (2, "cancelled", {"a": "waiting"})


def test_a_cancel_during_the_root_check_resumes_at_the_root_check(repo):
    cancel = threading.Event()

    def check(cmd, cwd):
        cancel.set()
        return CheckOutcome(False, -9, "killed")

    s = Steps(repo, [leaf("a", files=["a"])], {"a": put("a")}, check=check)
    t = s.run(cancel=cancel)
    assert (t.status, t.phase, s.status()) == ("cancelled", "root_check", {"a": "done"})
    s2 = Steps(repo, [])
    assert s2.run(T.load_tree(s.state, t.id)).status == "done"
    assert s2.attempts == {}


@pytest.mark.parametrize("error", [KeyboardInterrupt, SystemExit])
def test_what_was_spent_is_saved_before_a_crash_is_raised(repo, error):
    def check(cmd, cwd):
        raise error

    s = Steps(repo, [leaf("a", files=["a"], check="x")], cost=0.25, check=check)
    assert isinstance(in_time(s.run), error)
    saved = T.load_tree(s.state, s.tree.id)
    assert (saved.budget.spent_usd, saved.budget.calls) == (0.5, 2)
    assert worktrees(repo) == (0, [])


@pytest.mark.parametrize("started", [True, False])
@pytest.mark.parametrize("error", [KeyboardInterrupt, RuntimeError])
def test_an_error_while_a_step_starts_ends_the_run_and_closes_every_space(repo, monkeypatch, started, error):
    real = threading.Thread.start

    def start(self):
        ours = self.name == "rat-step-b"
        if started or not ours:
            real(self)
        if ours:
            raise error("here")

    close = leaf_space.close

    def slow_close(space):
        if "-b-" in space.path.name:
            threading.Event().wait(1)  # b outlives a: the run must wait for it
        close(space)

    monkeypatch.setattr(threading.Thread, "start", start)
    monkeypatch.setattr(leaf_space, "close", slow_close)
    s = Steps(repo, [leaf("a", files=["a"]), leaf("b", files=["b"])])
    assert isinstance(in_time(s.run), error)
    for thread in threading.enumerate():
        if thread.name == "rat-step-b":
            thread.join(0.5)  # it only has to return
            assert not thread.is_alive()
    assert worktrees(repo) == (0, [])


def test_ctrl_c_right_after_a_step_reported_its_end_does_not_hang(repo, monkeypatch):
    real = queue.SimpleQueue

    class Queue:
        def __init__(self):
            self.q, self.raised = real(), False
            self.put = self.q.put

        def get(self):
            out = self.q.get()
            if not self.raised:
                self.raised = True
                raise KeyboardInterrupt
            return out

    monkeypatch.setattr(T.queue, "SimpleQueue", Queue)
    s = Steps(repo, [leaf("a", files=["a"])])
    assert isinstance(in_time(s.run), KeyboardInterrupt)


# ── resume ───────────────────────────────────────────────────────────────────

def test_resume_after_a_kill_removes_leftovers_and_reruns_only_unfinished_steps(repo):
    s = Steps(repo, [leaf("a", files=["a"]), leaf("b", files=["b"])], {"a": put("a"), "b": put("b")})
    t = s.run()
    (repo / "b").unlink()
    t.status, t.phase, t.nodes[1].status = "running", "leaves", "running"  # as saved when RAT was killed in b
    leaf_space.open_space(repo, f"tree-{t.id}-b-0")
    other = leaf_space.open_space(repo, "tree-another-b")
    s2 = Steps(repo, [], {"b": put("b")})
    assert s2.run(T.Tree.from_dict(t.to_dict())).status == "done", s2.tree.reason
    assert s2.attempts == {"b": 1} and (repo / "b").exists()
    assert worktrees(repo) == (1, [other.path.name])


def _old(t):
    """The tree as a RAT from before parallel steps saved it."""
    d = json.loads(json.dumps(t.to_dict()))
    del d["parallel"]
    for n in [d["root"], *d["nodes"]]:
        del n["after"], n["no_check"]
    return T.Tree.from_dict(d)


def test_a_tree_saved_before_this_change_still_resumes(repo):
    s = Steps(repo, [leaf("a", files=["x"]), leaf("b", files=["x"])], dict.fromkeys("ab", lambda folder, n: False))
    s.run()
    old = _old(s.tree)
    assert old.parallel == 3

    def b(folder, n):
        (folder / "x").write_text((folder / "x").read_text() + "b\n")

    s2 = Steps(repo, [], {"a": put("x", "a\n"), "b": b})
    assert s2.run(old).status == "done", s2.tree.nodes  # b finds no x unless it waits for a
    assert (repo / "x").read_text() == "a\nb\n"


def test_a_resume_keeps_two_steps_apart_when_the_one_between_them_is_done(repo):
    """a, b, c on one file are ordered a-b-c. With b done, c no longer waits for anything but must not join a."""
    s = Steps(repo, [leaf(i, files=["x"]) for i in "abc"],
              {"a": lambda f, n: False, "b": put("x", "b\n"), "c": lambda f, n: False})
    s.run()
    assert s.status() == {"a": "failed", "b": "done", "c": "failed"}

    def add(i):
        return lambda folder, n: (folder / "x").write_text((folder / "x").read_text() + i) and None

    s2 = Steps(repo, [], {"a": add("a\n"), "c": add("c\n")})
    s2.run(T.Tree.from_dict(s.tree.to_dict()))
    assert (repo / "x").read_text() == "b\na\nc\n"


# ── repair and ask, with real folders ────────────────────────────────────────

def test_a_repair_works_in_the_folder_itself_on_what_the_steps_merged(repo):
    def fix(folder, n):
        assert folder == repo and worktrees(repo) == (0, [])
        (folder / "b").write_text((folder / "a").read_text())

    s = Steps(repo, [leaf("a", files=["a"])], {"a": put("a"), "fix1": fix})
    s.run(new_tree("goal", repo, "test -f b", force_split=True))
    assert (s.tree.status, s.folders["fix1"], s.status()) == ("done", [None], {"a": "done", "fix1": "done"})


def test_steps_tried_again_after_a_yes_stay_apart_and_start_from_the_folder_as_it_is(repo):
    """a, b, c on one file. b is done, so nothing but a new order keeps the retried a and c apart."""
    def add(i):
        def do(folder, n):
            if n == 1:
                return False
            (folder / "x").write_text((folder / "x").read_text() + i)
        return do

    s = Steps(repo, [leaf(i, files=["x"]) for i in "abc"], {"a": add("a\n"), "b": put("x", "b\n"), "c": add("c\n")})
    asked = []
    s.ask = lambda kind, question: asked.append(kind) or True
    assert s.run().status == "done", s.tree.nodes
    assert (asked, s.attempts) == (["stuck"], {"a": 2, "b": 1, "c": 2})
    assert (repo / "x").read_text() == "b\na\nc\n" and worktrees(repo) == (0, [])


# ── events, and the ways back to one at a time ───────────────────────────────

def test_events_reach_the_listener_in_order(repo):
    ids = [f"s{i}" for i in range(6)]
    s = Steps(repo, [leaf(i, files=[i]) for i in ids])
    t = s.run(parallel=6)
    assert [e["seq"] for e in s.events] == list(range(1, t.seq + 1))
    assert T.read_events(s.state, t.id) == s.events


def test_an_event_waits_until_the_listener_is_done_with_the_one_before(repo):
    heard, in_first, overtaken = [], threading.Event(), threading.Event()

    def listen(ev):
        if ev["kind"] == "first":
            in_first.set()
            overtaken.wait(0.3)  # room for the second event, which must not come
        else:
            overtaken.set()
        heard.append(ev["kind"])

    run = TreeRun(new_tree("goal", repo, "true"), Hooks(call=None, check=None), repo.parent / "state", on_event=listen)
    th = threading.Thread(target=run.emit, args=("first",))
    th.start()
    assert in_first.wait(WAIT)
    run.emit("second")
    th.join(WAIT)
    assert heard == ["first", "second"]


@pytest.mark.parametrize("why", ["fork", "no git", "no hook"])
def test_fork_and_folders_without_git_run_one_at_a_time_in_the_folder(tmp_path, repo, why):
    folder = tmp_path / "plain" if why == "no git" else repo
    folder.mkdir(exist_ok=True)
    busy = threading.Lock()

    def do(cwd, n):
        assert busy.acquire(blocking=False), "two steps at once"
        threading.Event().wait(0.02)
        (cwd / "stray.txt").write_text("no file limit here")
        busy.release()

    s = Steps(folder, [leaf(i, files=[i]) for i in "abc"], dict.fromkeys("abc", do))
    t = s.run(fork=why == "fork", spaces=why != "no hook")
    assert t.status == "done", t.nodes
    assert s.attempts == {"a": 1, "b": 1, "c": 1}
    assert {w for ws in s.folders.values() for w in ws} == {None}
    assert (folder / "stray.txt").exists()


@pytest.mark.parametrize("passes", [True, False])
def test_a_step_reports_its_end_before_a_dependent_starts_or_is_skipped(repo, monkeypatch, passes):
    closing, b_heard, heard = threading.Event(), threading.Event(), []
    real = leaf_space.close

    def close(space):
        if "-a-" in space.path.name:
            closing.set()
            b_heard.wait(0.7)  # room for b's event, which must not come yet
        real(space)

    def listen(ev):
        if ev["kind"] in ("node_start", "node_end"):
            heard.append((ev["kind"], ev["node"]))
            if ev["node"] == "b":
                b_heard.set()

    monkeypatch.setattr(leaf_space, "close", close)
    s = Steps(repo, [leaf("a", files=["a"]), leaf("b", deps=["a"], files=["b"]), leaf("c", files=["c"])],
              {"a": lambda folder, n: passes, "c": lambda folder, n: closing.wait(WAIT)})  # c's end wakes the scheduler
    s.run(on_event=listen)
    first_b = next(i for i, (_, node) in enumerate(heard) if node == "b")
    assert heard.index(("node_end", "a")) < first_b


# ── wiring ───────────────────────────────────────────────────────────────────

def test_a_step_runs_its_agent_hooks_and_check_in_its_space_and_is_recorded_under_the_project(repo, monkeypatch):
    import rat.hooks

    seen, hooked = [], []

    class Engine:
        cfg = SimpleNamespace(default_timeout=30.0)

        def execute_once(self, lane, prompt, workdir, **kw):
            seen.append((workdir, kw.get("record_workdir"), kw["call_meta"]))
            return SimpleNamespace(response_text="", result=SimpleNamespace(
                exit_code=0, cost_usd=0.0, total_tokens=1, diff=""))

    monkeypatch.setattr(rat.hooks, "run_hooks", lambda ev, wd, cwd=None, **kw: hooked.append((wd, cwd)) or [])
    hooks = T.engine_hooks(Engine(), repo, builder="claude", quota_floor=False, tree_id="t1")
    one, two = hooks.open_space(T.Node("a.b", "x"), []), hooks.open_space(T.Node("a_b", "x"), [])
    assert one.path != two.path and one.path.name.startswith("tree-t1-")
    hooks.call("x", "leaf", "build", {"node_id": "a", "workdir": one.path})
    hooks.call("x", "leaf", "build", {"node_id": "root"})
    assert seen == [(one.path, repo, {"node_id": "a"}), (repo, None, {"node_id": "root"})]
    assert hooked == [(repo, one.path), (repo, repo)]
    assert hooks.check("pwd", one.path).output == str(one.path.resolve())
    assert hooks.check("pwd").output == str(repo.resolve())


def test_execute_once_records_the_run_under_record_workdir(tmp_path, monkeypatch):
    from rat import engine as E
    from rat.adapters.base import AgentResult
    from rat.config import WakeupConfig

    res = AgentResult(stdout="hi", stderr="", exit_code=0, diff="", reported_claims=[], tokens=1, wall_seconds=0.1,
                      agent_name="claude", agent_version="t")
    ran_in = []
    monkeypatch.setattr(E.turn_adapter, "call_adapter",
                        lambda pool, adp, agent, prompt, run_dir, b, **kw: (ran_in.append(run_dir) or res, 0))
    eng = E.WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    step = tmp_path / "step"
    step.mkdir()
    out = eng.execute_once("claude", "x", step, use_worktree=False, record_workdir=tmp_path)
    assert ran_in == [step]
    assert json.loads(out.raw_path.read_text())["workdir"] == str(tmp_path)


def test_parallel_is_saved_and_a_resume_may_change_it(repo):
    s = Steps(repo, [leaf("a", files=["a"])])
    hooks = Hooks(call=s.call, check=s.check)
    eng = SimpleNamespace(cfg=SimpleNamespace(state_dir=s.state),
                          store=SimpleNamespace(get_check_cmd=lambda wd: "true"))
    assert T.run_tree(eng, repo, "g", force_split=True, hooks=hooks).parallel == 3
    t = T.run_tree(eng, repo, "g", force_split=True, hooks=hooks, parallel=5)
    assert T.load_tree(s.state, t.id).parallel == 5
    assert T.run_tree(eng, repo, resume_id=t.id, hooks=hooks).parallel == 5
    assert T.run_tree(eng, repo, resume_id=t.id, hooks=hooks, parallel=1).parallel == 1


def test_parallel_option():
    assert T.parse_tree_args(["--parallel", "8", "x"])["parallel"] == 8
    for bad in (["0"], ["9"], ["x"], ["-1"], []):
        with pytest.raises(ValueError, match="1 to 8"):
            T.parse_tree_args(["x", "--parallel", *bad])


# ── the proof, in real worktrees ─────────────────────────────────────────────

class Worker:
    """An engine whose agent runs `do(folder)`; the project check is `cmd`."""

    def __init__(self, repo, cmd, do=lambda folder: None):
        self.cfg = SimpleNamespace(state_dir=repo.parent / "state", default_timeout=30.0)
        self.store = SimpleNamespace(get_check_cmd=lambda wd: cmd)
        self.do = do

    def execute_once(self, lane, prompt, workdir, *, mode, **kw):
        if mode == "build":
            self.do(workdir)
        return SimpleNamespace(response_text=plan(leaf("a", files=["app", "tests"])),
                               result=SimpleNamespace(exit_code=0, cost_usd=0.0, total_tokens=1, diff=""))

    def run(self, repo, goal="goal", **kw):
        return T.run_tree(self, repo, goal, planner="claude", builder="claude", quota_floor=False, **kw)


@pytest.mark.parametrize("split", [False, True])
@pytest.mark.parametrize("test, status, result", [
    ("grep -q new app", "done", "proven"), ("grep -q . app", "unverified", "not_proven")])
def test_the_proof_runs_the_new_test_on_the_folder_as_it_was(repo, tmp_path, split, test, status, result):
    (repo / "app").write_text("old, not committed\n")
    where = tmp_path / "where"

    def do(folder):
        (folder / "app").write_text("new\n")
        (folder / "tests").mkdir(exist_ok=True)
        (folder / "tests" / "t.sh").write_text(test)

    t = Worker(repo, f"pwd >> '{where}'; sh tests/t.sh", do).run(repo, force_split=split)
    assert (t.status, t.proof) == (status, result), t.reason
    names = [Path(p).name for p in where.read_text().splitlines()]
    assert names[0] == "repo" and len(names) == (3 if result == "proven" else 2)
    assert all(n.startswith(f"tree-{t.id}-proof-") for n in names[1:])  # so a resume after a kill removes them
    assert worktrees(repo) == (0, []) and git(repo, "status", "--porcelain").split() == ["??", "app", "??", "tests/"]


def test_a_cancel_during_the_proofs_check_ends_it_soon_and_a_resume_proves_it(repo, tmp_path):
    cancel, slow = threading.Event(), tmp_path / "slow"
    slow.touch()
    cmd = f"[ -e new ] || {{ if [ -e '{slow}' ]; then touch '{slow}.in'; sleep 30; fi; false; }}"

    def when_in_the_proof():
        while not Path(f"{slow}.in").exists() and not cancel.wait(0.05):
            pass
        cancel.set()

    threading.Thread(target=when_in_the_proof, daemon=True).start()
    worker = Worker(repo, cmd, lambda folder: (folder / "new").write_text("x"))
    t0 = time.monotonic()
    t = worker.run(repo, cancel_event=cancel)
    assert (t.status, t.phase, t.proof) == ("cancelled", "root_check", "") and time.monotonic() - t0 < 20
    assert worktrees(repo) == (0, [])
    slow.unlink()
    t = worker.run(repo, None, resume_id=t.id)
    assert (t.status, t.proof, t.root.attempts) == ("done", "proven", 1)


def test_a_folder_without_git_ends_as_before(tmp_path):
    t = Worker(tmp_path / "p", "true").run(tmp_path)
    assert (t.status, t.reason, t.proof) == ("done", "root check passed: true", "")
