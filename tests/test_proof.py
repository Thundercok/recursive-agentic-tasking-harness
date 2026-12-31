"""Does a test fail without the change: the project check, run on the old code with only the changed tests."""
import getpass
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import pytest

from rat import leaf_space, proof
from rat.proof import is_test_file, prove_change
from rat.worktree import snapshot_tree

# runs every tests/test_*.py from the project's folder, and fails when there is none
RUN_ALL = """import glob, runpy, sys
sys.path.insert(0, ".")
found = sorted(glob.glob("tests/test_*.py"))
for name in found:
    runpy.run_path(name)
sys.exit(0 if found else 5)
"""
CHECK = f"{shlex.quote(sys.executable)} -B run_all.py"


def git(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data if isinstance(data, bytes) else data.encode())


def project(folder):
    write(folder / "run_all.py", RUN_ALL)
    write(folder / "app.py", "def f():\n    return 1\n")
    write(folder / "tests" / "test_app.py", "import app\nassert app.f() > 0\n")


@pytest.fixture
def repo(tmp_path):
    r = tmp_path / "repo"
    r.mkdir()
    git(r, "init", "-q")
    git(r, "config", "user.name", "t")
    git(r, "config", "user.email", "t@t")
    project(r)
    write(r / ".gitignore", "node_modules\n")
    git(r, "add", "-A")
    git(r, "commit", "-qm", "init")
    return r


def fix(folder):
    write(folder / "app.py", "def f():\n    return 2\n")


def new_test(folder, body="import app\nassert app.f() == 2\n"):
    write(folder / "tests" / "test_new.py", body)


def state(r):
    files = {str(p): (os.readlink(p) if p.is_symlink() else p.read_bytes(), p.lstat().st_mode, p.lstat().st_mtime_ns)
             for p in r.rglob("*") if ".git" not in p.relative_to(r).parts and (p.is_symlink() or p.is_file())}
    # Two git calls for what HEAD, `diff --cached`, `branch`, `stash list` and `status` told: porcelain v2 gives HEAD's
    # commit and name, the stash count, and per changed path its modes and HEAD/index object names (so the staged
    # content); for-each-ref gives every branch, tag and the stash with their commits. Each git call is a process,
    # and this runs twice per prove().
    return (files, git(r, "status", "--porcelain=v2", "--branch", "--show-stash"),
            git(r, "for-each-ref", "--format=%(refname) %(objectname)"))


def spaces(r):
    folder = r / leaf_space.WORKTREES
    return git(r, "worktree", "list").count("\n") - 1, sorted(folder.iterdir()) if folder.is_dir() else []


def prove(repo, start, workdir=None, cmd=CHECK, timeout=60.0, **kw):
    """`prove_change`, which must leave the user's folder and git as they were and no worktree behind."""
    before = state(repo)
    result = prove_change(workdir or repo, start, cmd, timeout, **kw)
    assert state(repo) == before
    assert spaces(repo) == (0, [])
    return result


@pytest.mark.parametrize("path, expected", [
    ("tests/helper.py", True), ("a/test/data.bin", True), ("web/__tests__/x.js", True), ("test_x.py", True),
    ("conftest.py", True), ("pkg/conftest.py", True), ("pkg/x_test.py", True),
    ("pkg/x_test.go", True), ("src/x.test.ts", True), ("src/x.spec.tsx", True),
    ("rat/testing_tools.py", False), ("rat/latest_run.py", False), ("contest/x.py", False), ("tests", False),
    ("test_plan.md", False), ("src/spec.ts", False),
])
def test_is_test_file(path, expected):
    assert is_test_file(path) is expected


# ── one per result ───────────────────────────────────────────────────────────

def test_a_new_test_that_needs_the_change_proves_it(repo):
    write(repo / "mine.txt", "uncommitted work from before\n")
    start = snapshot_tree(repo)
    fix(repo)
    new_test(repo, "import app, os\nassert os.path.exists('mine.txt')\nassert app.f() == 2\n")
    assert prove(repo, start) == "proven"


def test_a_change_no_test_notices_is_not_proven(repo):
    start = snapshot_tree(repo)
    fix(repo)
    new_test(repo, "import app\nassert app.f() > 0\n")
    assert prove(repo, start) == "not_proven"


def test_only_tests_changed(repo):
    start = snapshot_tree(repo)
    new_test(repo)
    assert prove(repo, start, cmd="exit 1") == "tests_only"  # no check is run


def test_nothing_changed(repo):
    write(repo / "mine.txt", "uncommitted work from before\n")
    start = snapshot_tree(repo)
    assert prove(repo, start) == "no_change"


def test_a_check_that_needs_something_missing_from_a_clean_copy_is_unknown_not_proven(repo):
    write(repo / ".gitignore", "node_modules\nlocal.cfg\n")
    write(repo / "local.cfg", "x")
    start = snapshot_tree(repo)
    fix(repo)
    new_test(repo, "import app\nopen('local.cfg')\nassert app.f() == 2\n")
    assert prove(repo, start) == "unknown"


def test_a_time_out_is_unknown(repo):
    start = snapshot_tree(repo)
    fix(repo)
    new_test(repo, "import app, time\nif app.f() != 2:\n    time.sleep(30)\n")
    t0 = time.monotonic()
    assert prove(repo, start, timeout=1.0) == "unknown"
    assert time.monotonic() - t0 < 20


@pytest.mark.parametrize("ending", ["kill -9 $$", "exit 137", "exit 143"])
def test_a_check_killed_on_the_old_code_is_unknown(repo, ending):
    start = snapshot_tree(repo)
    fix(repo)
    assert prove(repo, start, cmd=f"if grep -q 'return 1' app.py; then {ending}; fi") == "unknown"


# ── config files a tool finds by walking up from the old code, in the user's folder ──

# as the `pytest` command does it: without the current folder on sys.path
PYTEST = (f"{shlex.quote(sys.executable)} -B -c 'import sys, pytest; sys.path.remove(\"\"); "
          "sys.exit(pytest.main([\"-q\", \"-p\", \"no:cacheprovider\"]))'")


def test_a_new_pytest_config_in_the_users_folder_gives_no_verdict(repo):
    start = snapshot_tree(repo)
    write(repo / "pyproject.toml", '[tool.pytest.ini_options]\npythonpath = ["."]\n')
    fix(repo)
    new_test(repo, "import app\ndef test_f():\n    assert app.f() == 2\n")
    assert prove(repo, start, cmd=PYTEST) == "unknown"


@pytest.mark.skipif(shutil.which("cargo") is None, reason="cargo is not installed")
def test_a_new_cargo_project_gives_no_verdict(repo, tmp_path, monkeypatch):
    monkeypatch.setenv("CARGO_TARGET_DIR", str(tmp_path / "target"))
    write(repo / ".gitignore", "Cargo.lock\n")
    start = snapshot_tree(repo)
    write(repo / "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n')
    write(repo / "src" / "lib.rs", "pub fn f() -> i32 { 2 }\n")
    write(repo / "tests" / "f.rs", "#[test] fn f() { assert_eq!(demo::f(), 2); }\n")
    subprocess.run(["cargo", "generate-lockfile", "--offline"], cwd=repo, check=True, capture_output=True)
    assert prove(repo, start, cmd="cargo test --offline") == "unknown"


# Go's own build cache, shared by every run of this test on this machine: a fresh one compiled the standard library's
# `testing` and its imports each time (7 s and more). The cache is keyed by content, so it changes no result.
_GOCACHE = Path(tempfile.gettempdir()) / f"rat-tests-gocache-{getpass.getuser()}"


@pytest.mark.skipif(shutil.which("go") is None, reason="go is not installed")
def test_a_new_go_module_gives_no_verdict(repo, tmp_path, monkeypatch):
    for key, value in {"GOCACHE": str(_GOCACHE), "GOPROXY": "off", "GOTOOLCHAIN": "local", "GOFLAGS": "",
                       "GOWORK": ""}.items():
        monkeypatch.setenv(key, value)
    start = snapshot_tree(repo)
    write(repo / "go.mod", "module demo\n\ngo 1.20\n")
    write(repo / "lib" / "l.go", "package lib\n\nfunc F() int { return 2 }\n")
    write(repo / "tests" / "l_test.go", 'package tests\n\nimport (\n\t"demo/lib"\n\t"testing"\n)\n\n'
                                        "func TestF(t *testing.T) {\n\tif lib.F() != 2 {\n\t\tt.Fatal()\n\t}\n}\n")
    assert prove(repo, start, cmd="cd tests && go test l_test.go") == "unknown"


@pytest.mark.parametrize("name", ["pyproject.toml", "pytest.ini", ".pytest.ini", "tox.ini", "setup.cfg", "package.json",
                                  "Cargo.toml", "go.mod", "go.work", "tsconfig.json", "vitest.config.ts",
                                  "vite.config.mjs", "jest.config.js"])
def test_only_an_added_config_in_the_root_takes_the_verdict_away(repo, name):
    sub = repo / "sub"
    project(sub)
    start = snapshot_tree(sub)
    fix(sub)
    elsewhere = "unknown" if name == "package.json" else "not_proven"  # it may be a new package of a node workspace
    for folder, result in ((repo, "unknown"), (sub, "unknown"), (repo / "other", elsewhere)):
        write(folder / name, "\n")
        assert prove(repo, start, workdir=sub) == result, folder
        (folder / name).unlink()
    write(repo / name, "\n")
    start = snapshot_tree(sub)
    write(repo / name, "\n\n")
    write(sub / "app.py", "def f():\n    return 3\n")
    assert prove(repo, start, workdir=sub) == "not_proven"  # the old code has its own


@pytest.mark.parametrize("name, result", [
    ("newmod.py", "unknown"), ("src/newpkg/__init__.py", "unknown"), ("src/newpkg/deep/m.py", "unknown"),
    ("pkg/sub.py", "not_proven"), ("pkg/deep/er/sub.py", "not_proven"), ("notes.txt", "not_proven"),
])
def test_an_added_module_the_old_code_may_have_found_in_the_users_folder(repo, name, result):
    write(repo / "pkg" / "__init__.py", "")
    start = snapshot_tree(repo)
    write(repo / name, "")
    if name.startswith("src/newpkg/deep"):
        write(repo / "src" / "newpkg" / "__init__.py", "")  # added too: it was no package at the start
    assert prove(repo, start) == result


def test_a_module_that_was_there_or_that_left_does_not_take_the_verdict_away(repo):
    write(repo / "old.py", "")
    write(repo / "tests" / "helper.py", "")
    start = snapshot_tree(repo)
    fix(repo)
    (repo / "old.py").unlink()
    write(repo / "tests" / "helper2.py", "")
    assert prove(repo, start) == "not_proven"


def test_a_check_that_fails_on_the_old_code_still_proves_a_change_with_a_new_config(repo):
    start = snapshot_tree(repo)
    write(repo / "pyproject.toml", "\n")
    fix(repo)
    new_test(repo)
    assert prove(repo, start) == "proven"


# ── what counts as a change ──────────────────────────────────────────────────

def test_caches_and_linked_names_are_no_change(repo):
    write(repo / ".gitignore", "")
    start = snapshot_tree(repo)
    for name in ("__pycache__/app.cpython-311.pyc", "pkg/__pycache__/note", "old.pyc", "node_modules/m.js",
                 ".venv/x.py", "venv/x.py", ".env"):
        write(repo / name, "x")
    assert prove(repo, start) == "no_change"
    new_test(repo)
    assert prove(repo, start) == "tests_only"


def test_linked_folders_are_there_for_the_check(repo):
    write(repo / "node_modules" / "m.js", "x")
    start = snapshot_tree(repo)
    fix(repo)
    new_test(repo, "import app\nopen('node_modules/m.js')\nassert app.f() == 2\n")
    assert prove(repo, start) == "proven"
    assert (repo / "node_modules" / "m.js").read_text() == "x"


def test_a_tracked_env_file_is_a_change(repo):
    write(repo / ".env", "PORT=1\n")
    git(repo, "add", "-f", ".env")
    git(repo, "commit", "-qm", "env")
    start = snapshot_tree(repo)
    write(repo / ".env", "PORT=2\n")
    assert prove(repo, start) == "not_proven"
    assert prove(repo, start, cmd="grep -q PORT=2 .env") == "proven"


def test_a_folder_the_repo_ignores_is_unknown_never_no_change(repo):
    write(repo / ".gitignore", "scratch/\n")
    inner = repo / "scratch" / "proj"
    project(inner)
    start = snapshot_tree(inner)
    fix(inner)
    assert prove(repo, start, workdir=inner) == "unknown"


def test_a_check_that_names_the_project_judges_each_clean_copy(repo):
    start = snapshot_tree(repo)
    fix(repo)
    new_test(repo)
    assert prove(repo, start, cmd=f"cd {repo} && {CHECK}") == "proven"


# ── the changed tests on the old code ────────────────────────────────────────

def test_a_deleted_test_does_not_fail_the_old_code(repo):
    write(repo / "tests" / "test_old.py", "raise SystemExit('was red before')\n")
    start = snapshot_tree(repo)
    (repo / "tests" / "test_old.py").unlink()
    fix(repo)
    assert prove(repo, start) == "not_proven"


def test_a_renamed_test_is_moved(repo):
    write(repo / "tests" / "test_old.py", "import app\nassert app.f() == 0\n" + "# same\n" * 20)  # red where it stays
    start = snapshot_tree(repo)
    (repo / "tests" / "test_old.py").unlink()
    write(repo / "tests" / "test_moved.py", "import app\nassert app.f() >= 1\n" + "# same\n" * 20)
    fix(repo)
    assert prove(repo, start) == "not_proven"
    write(repo / "tests" / "test_moved.py", "import app\nassert app.f() == 2\n" + "# same\n" * 20)
    assert prove(repo, start) == "proven"


def test_binary_executable_and_linked_test_files_arrive_as_they_are(repo):
    start = snapshot_tree(repo)
    data = bytes(range(256)) + b"\r\n\xff"
    write(repo / "tests" / "data \xe9\n.bin", data)
    write(repo / "tests" / "tool.sh", "#!/bin/sh\nexit 0\n")
    (repo / "tests" / "tool.sh").chmod(0o755)
    (repo / "tests" / "link.bin").symlink_to("data \xe9\n.bin")
    # red on the old code only if one of the files did not arrive whole; so all of them arrived when it is green
    new_test(repo, "import os, subprocess\n"
                   f"assert open('tests/data \\xe9\\n.bin', 'rb').read() == {data!r}\n"
                   "assert os.path.islink('tests/link.bin') and open('tests/link.bin', 'rb').read()\n"
                   "subprocess.run(['tests/tool.sh'], check=True)\n")
    fix(repo)
    assert prove(repo, start) == "not_proven"


@pytest.mark.parametrize("name", ["tests/data", "lib"])
def test_copying_a_test_never_writes_through_a_link(repo, tmp_path, name):
    outside = tmp_path / "outside"
    write(outside / "test_a.py", "the user's\n")
    (repo / name).symlink_to(outside)
    start = snapshot_tree(repo)
    (repo / name).unlink()
    write(repo / name / "test_a.py", "new\n")
    fix(repo)
    new_test(repo, f"import app\nassert open('{name}/test_a.py').read() == 'new\\n'\n")
    assert prove(repo, start) == "not_proven"  # the file did arrive
    assert (outside / "test_a.py").read_text() == "the user's\n"


def test_a_project_in_a_subfolder(repo):
    sub = repo / "sub"
    project(sub)
    write(repo / "tests" / "test_app.py", "raise SystemExit('not this one')\n")
    start = snapshot_tree(sub)
    assert prove(repo, start, workdir=sub) == "no_change"
    fix(sub)
    assert prove(repo, start, workdir=sub) == "not_proven"
    new_test(sub)
    assert prove(repo, start, workdir=sub) == "proven"


# ── errors and cancel ────────────────────────────────────────────────────────

def test_no_git_no_commit_or_a_start_git_no_longer_has_is_unknown(repo, tmp_path):
    plain = tmp_path / "plain"
    project(plain)
    assert prove_change(plain, "a" * 40, CHECK, 60.0) == "unknown"
    fix(repo)
    assert prove(repo, "a" * 40) == "unknown"
    git(plain, "init", "-q")
    start = snapshot_tree(plain)
    fix(plain)
    assert prove_change(plain, start, CHECK, 60.0) == "unknown"


@pytest.mark.parametrize("where", ["snapshot_tree", "open_space", "put_back", "run_check"])
def test_any_error_is_unknown_and_leaves_no_worktree(repo, monkeypatch, where):
    start = snapshot_tree(repo)
    fix(repo)
    new_test(repo)

    def full(*a, **kw):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(leaf_space if where in ("open_space", "put_back") else proof, where, full)
    assert prove(repo, start) == "unknown"


def test_a_worktree_that_cannot_be_removed_does_not_change_the_result(repo, monkeypatch):
    start = snapshot_tree(repo)
    fix(repo)
    new_test(repo)
    real = leaf_space.close

    def close(space):
        real(space)
        raise OSError("busy")

    monkeypatch.setattr(leaf_space, "close", close)
    assert prove(repo, start) == "proven"


@pytest.mark.parametrize("in_check", [1, 2])
def test_a_cancelled_check_does_not_count_as_a_failure(repo, monkeypatch, in_check):
    start = snapshot_tree(repo)
    fix(repo)
    new_test(repo)
    cancel, runs, real = threading.Event(), [], proof.run_check

    def run_check(cmd, cwd, **kw):
        runs.append(cwd)
        if len(runs) < in_check:
            return real(cmd, cwd, **kw)
        threading.Timer(0.3, cancel.set).start()
        return real("sleep 30", cwd, **kw)

    monkeypatch.setattr(proof, "run_check", run_check)
    t0 = time.monotonic()
    assert prove(repo, start, cancel_event=cancel) == "unknown"
    assert len(runs) == in_check and time.monotonic() - t0 < 15
