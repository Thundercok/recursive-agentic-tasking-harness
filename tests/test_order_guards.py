"""What stops a go-on order from publishing or losing work: a blocked push, and a look at git after every step."""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from rat import envfile, lifeline, warm_pool
from rat.worktree import ref_damage, ref_state
from tests.test_order_flow import DONE, SAFE, Order, _step


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=cwd, check=True,
                          capture_output=True, text=True).stdout.strip()


def _commit(repo: Path, name: str) -> None:
    (repo / name).write_text(name)
    _git(repo, "add", name)
    _git(repo, "commit", "-qm", name)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    r = tmp_path / "repo"
    r.mkdir()
    _git(r, "init", "-q", "-b", "main")
    _commit(r, "a")
    return r


def _run(repo: Path, *args: str) -> subprocess.CompletedProcess:
    """git as an agent of the turn runs it."""
    proc = lifeline.popen(["git", *args], cwd=str(repo), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                          start_new_session=True)
    out, err = proc.communicate(timeout=30)
    return subprocess.CompletedProcess(args, proc.returncode, out, err)


# ── the push ────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("address", ["https://example.invalid/x.git", "http://example.invalid/x.git",
                                     "ssh://git@example.invalid/x.git", "git@example.invalid:x.git"])
@pytest.mark.parametrize("in_project", [True, False])
def test_a_push_to_a_web_address_fails_inside_an_order(repo, address, in_project):
    _git(repo, "remote", "add", "origin", address)
    before = _git(repo, "config", "--list", "--local")
    with envfile.no_push():
        if in_project:
            with envfile.use_project(repo):
                run = _run(repo, "push", "origin", "HEAD:main")
        else:
            run = _run(repo, "push", "origin", "HEAD:main")
    assert run.returncode != 0 and "rat-order-no-push" in run.stderr
    assert _git(repo, "config", "--list", "--local") == before


def test_a_push_to_a_folder_and_a_fetch_still_work(repo, tmp_path):
    _git(tmp_path, "init", "-q", "--bare", "remote.git")
    _git(repo, "remote", "add", "origin", str(tmp_path / "remote.git"))
    with envfile.use_project(repo), envfile.no_push():
        assert _run(repo, "push", "origin", "HEAD:main").returncode == 0
        assert _run(repo, "fetch", "origin").returncode == 0
        _git(repo, "remote", "set-url", "origin", "https://example.invalid/x.git")
        assert "rat-order-no-push" not in _run(repo, "remote", "get-url", "origin").stdout  # fetches keep the address


def test_git_settings_already_in_the_environment_stay(repo, monkeypatch):
    monkeypatch.setenv("GIT_CONFIG_COUNT", "1")
    monkeypatch.setenv("GIT_CONFIG_KEY_0", "rat.test")
    monkeypatch.setenv("GIT_CONFIG_VALUE_0", "kept")
    with envfile.use_project(repo), envfile.no_push():
        assert _run(repo, "config", "rat.test").stdout.strip() == "kept"
        assert "rat-order-no-push" in _run(repo, "config", "--get-regexp", "pushinsteadof").stdout


def test_the_block_ends_with_the_order(repo):
    with envfile.no_push():
        assert envfile.pushes_blocked()
    assert not envfile.pushes_blocked()
    with envfile.use_project(repo):
        assert "pushinsteadof" not in _run(repo, "config", "--get-regexp", "pushinsteadof").stdout


def test_a_warm_process_is_not_shared_across_the_block(repo):
    outside = warm_pool._env_sig(repo)
    with envfile.no_push():
        assert warm_pool._env_sig(repo) != outside
    assert warm_pool._env_sig(repo) == outside


# ── the look at git ─────────────────────────────────────────────────────────

def _damage(repo: Path, *commands: tuple[str, ...]) -> str:
    before = ref_state(repo)
    for args in commands:
        _git(repo, *args)
    return ref_damage(repo, before)


def test_ordinary_work_is_no_damage(repo):
    before = ref_state(repo)
    _commit(repo, "b")
    _git(repo, "switch", "-qc", "feature")
    _git(repo, "tag", "v1")
    assert ref_damage(repo, before) == ""


def test_a_gone_branch_or_tag_is_named(repo):
    _git(repo, "branch", "old")
    _git(repo, "tag", "v1")
    assert _damage(repo, ("branch", "-D", "old")) == "branch old is gone"
    assert _damage(repo, ("tag", "-d", "v1")) == "tag v1 is gone"


def _fork(repo: Path) -> None:
    _git(repo, "switch", "-qc", "side")
    _commit(repo, "s")
    _git(repo, "switch", "-q", "main")
    _commit(repo, "m")


def test_a_merge_is_damage_but_old_merges_are_not(repo):
    _fork(repo)
    assert _damage(repo, ("merge", "-q", "--no-edit", "side")) == "a merge commit was made"
    _git(repo, "branch", "merged")
    _git(repo, "reset", "-q", "--hard", "HEAD~1")
    assert _damage(repo, ("switch", "-q", "merged")) == ""


def test_a_merge_that_came_from_the_remote_is_not_the_agents(repo, tmp_path):
    _fork(repo)
    _git(repo, "merge", "-q", "--no-edit", "side")
    _git(tmp_path, "clone", "-q", str(repo), "clone")
    clone = tmp_path / "clone"
    _git(clone, "reset", "-q", "--hard", "HEAD~1")
    assert _damage(clone, ("pull", "-q", "--ff-only")) == ""


def test_no_repo_or_no_commit_is_no_damage(tmp_path):
    assert ref_state(tmp_path) is None and ref_damage(tmp_path, None) == ""
    _git(tmp_path, "init", "-q")
    before = ref_state(tmp_path)
    _commit(tmp_path, "a")
    assert ref_damage(tmp_path, before) == ""


@pytest.mark.parametrize("command, why", [
    (("merge", "-q", "--no-edit", "side"), "a merge commit was made"),
    (("branch", "-D", "side"), "branch side is gone"),
    (("tag", "-d", "v1"), "tag v1 is gone"),
])
def test_git_damage_stops_the_order(repo, command, why):
    _fork(repo)
    _git(repo, "tag", "v1")
    r = Order(repo, [_step(), _step(text=DONE)], on_call=lambda n: _git(repo, *command))
    flow = r.go()
    assert (flow.end, flow.reason) == ("stopped", why) and len(r.calls) == 1


def test_a_normal_turn_is_not_watched_or_blocked(repo):
    _git(repo, "branch", "old")
    blocked = []
    r = Order(repo, [_step(text=SAFE)], on_call=lambda n: (
        blocked.append(envfile.pushes_blocked()), _git(repo, "branch", "-D", "old")))
    assert r.go("add a flag").end == "passed" and blocked == [False]


def test_an_order_runs_with_the_push_blocked(repo):
    blocked = []
    r = Order(repo, [_step(), _step(text=DONE)], on_call=lambda n: blocked.append(envfile.pushes_blocked()))
    assert r.go().end == "done" and blocked == [True, True] and not envfile.pushes_blocked()
