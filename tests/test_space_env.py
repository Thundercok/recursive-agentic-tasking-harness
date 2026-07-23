"""A process started for a step's worktree uses that worktree's code, and leaves the user's .venv alone."""
import os
import shutil
import subprocess
import sys
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import envfile, leaf_space, lifeline
from rat import tree as T
from rat.proof import prove_change
from rat.worktree import snapshot_tree
from tests.test_proof import git, write


def env_in(project, space):
    with envfile.use_space(project, space):
        return envfile.current_env()


@pytest.fixture
def folders(tmp_path, monkeypatch):
    monkeypatch.delenv("PYTHONPATH", raising=False)
    monkeypatch.delenv("UV_NO_SYNC", raising=False)
    project, space = tmp_path / "project", tmp_path / "space"
    write(project / "pyproject.toml", "")
    (project / ".venv").mkdir()
    space.mkdir()
    (space / ".venv").symlink_to(project / ".venv")
    return project, space


def test_the_spaces_code_comes_first_and_the_linked_venv_is_not_synced(folders):
    space = folders[1]
    assert (env_in(*folders)["PYTHONPATH"], env_in(*folders)["UV_NO_SYNC"]) == (str(space), "1")
    (space / "src").mkdir()
    assert env_in(*folders)["PYTHONPATH"] == str(space / "src")  # not the root: its platform/ would hide Python's
    assert "PYTHONPATH" not in os.environ and envfile.current_env() is None


def test_only_a_python_project_gets_a_path_and_only_a_linked_venv_stops_uv(folders):
    project, space = folders
    (project / "pyproject.toml").unlink()
    (space / ".venv").unlink()
    (space / ".venv").mkdir()  # its own: uv may fill it
    env = env_in(*folders)
    assert "PYTHONPATH" not in env and "UV_NO_SYNC" not in env
    write(project / "setup.cfg", "")
    assert env_in(*folders)["PYTHONPATH"] == str(space)


@pytest.mark.parametrize("where", ["process", ".env"])
def test_the_users_own_settings_are_kept_and_paths_in_the_project_are_mapped(folders, monkeypatch, where):
    project, space = folders
    path = os.pathsep.join([str(project / "lib"), "/elsewhere", "relative", f"{project}-other"])
    if where == "process":
        monkeypatch.setenv("PYTHONPATH", path)
        monkeypatch.setenv("UV_NO_SYNC", "0")
        env = env_in(*folders)
    else:
        write(space / ".env", f"PYTHONPATH={path}\nUV_NO_SYNC=0\nKEY=v\n")
        with envfile.use_space(project, space), envfile.use_project(space):  # as the engine does, further in
            env = envfile.current_env()
        assert env["KEY"] == "v"
    assert env["PYTHONPATH"].split(os.pathsep) == [str(space), str(space / "lib"), "/elsewhere", "relative",
                                                   f"{project}-other"]
    assert env["UV_NO_SYNC"] == "0"


def test_a_project_path_reached_through_a_link_is_mapped(folders, tmp_path, monkeypatch):
    project, space = folders
    (tmp_path / "alias").symlink_to(project)
    monkeypatch.setenv("PYTHONPATH", str(project / "lib"))
    assert env_in(tmp_path / "alias", space)["PYTHONPATH"].split(os.pathsep) == [str(space), str(space / "lib")]


def test_spaces_on_two_threads_do_not_mix(folders):
    project, space = folders
    both, seen = threading.Barrier(2), {}

    def step(name):
        with envfile.use_space(project, space / name):
            both.wait(5)
            seen[name] = envfile.current_env()["PYTHONPATH"]
            both.wait(5)

    threads = [threading.Thread(target=step, args=(n,)) for n in "ab"]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert seen == {"a": str(space / "a"), "b": str(space / "b")}


@pytest.mark.parametrize("venv, site", [(".venv", "lib/python3.12/site-packages"), ("venv", "Lib/site-packages")])
def test_folders_named_by_a_pth_file_in_the_linked_venv_come_first(folders, tmp_path, monkeypatch, venv, site):
    project, space = folders
    (project / "pyproject.toml").unlink()  # the .pth alone says what is imported
    (space / "src").mkdir()
    if venv == "venv":
        (space / "venv").symlink_to(project / "venv")
    write(project / venv / site / "a.pth", f"# {project / 'no'}\nimport os; os.path\n\n{project / 'packages/foo/src'}\n"
                                           f"{tmp_path / 'elsewhere'}\n{project}-other\ninside\n")
    write(project / venv / site / "b.pth", f"{project / 'python'}\r\n{project / 'packages/foo/src'}\n")
    write(project / venv / site / "bad.pth", b"\xff\xfe\x00")
    (project / venv / site / "gone.pth").symlink_to("nowhere")
    monkeypatch.setenv("PYTHONPATH", "/mine")
    assert env_in(*folders)["PYTHONPATH"].split(os.pathsep) == [str(space / "packages/foo/src"), str(space / "python"),
                                                                "/mine"]
    (space / venv).unlink()
    write(space / venv / site / "own.pth", f"{project / 'python'}\n")  # not the user's: nothing to correct
    write(project / "pyproject.toml", "")
    assert env_in(*folders)["PYTHONPATH"].split(os.pathsep) == [str(space / "src"), "/mine"]


# ── with real uv and an editable install ─────────────────────────────────────

needs_uv = pytest.mark.skipif(shutil.which("uv") is None, reason="uv is not installed")
WHICH = "import demo; print(demo.__file__)"


def pyproject(root, extra=""):
    return ('[project]\nname = "demo"\nversion = "0.1"\nrequires-python = ">=3.11"\n'
            '[build-system]\nrequires = ["uv_build>=0.8,<1"]\nbuild-backend = "uv_build"\n'
            f'[tool.uv.build-backend]\nmodule-root = "{root}"\n{extra}')


def sync(repo):
    made = subprocess.run(["uv", "sync", "--all-packages"], cwd=repo, capture_output=True, text=True, check=False)
    if made.returncode != 0:
        pytest.skip(f"this uv cannot build offline: {made.stderr[-300:]}")


def commit(repo):
    git(repo, "init", "-q")
    git(repo, "config", "user.name", "t")
    git(repo, "config", "user.email", "t@t")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "init")


@pytest.fixture
def offline(tmp_path, monkeypatch):
    """No download: uv has its own build backend built in."""
    monkeypatch.setenv("UV_OFFLINE", "1")
    monkeypatch.setenv("UV_CACHE_DIR", str(tmp_path / "uv-cache"))
    monkeypatch.setenv("UV_PYTHON", sys.executable)
    for name in ("PYTHONPATH", "UV_NO_SYNC", "VIRTUAL_ENV", "UV_PROJECT_ENVIRONMENT"):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture(params=["flat", "src", "python", "workspace"])
def package(request, tmp_path, offline):
    """A repo whose package `demo` uv installed as editable into the project's .venv."""
    r = tmp_path / "repo"
    member = Path("packages/foo") if request.param == "workspace" else Path()
    root = {"flat": "", "python": "python"}.get(request.param, "src")
    write(r / "pyproject.toml", '[tool.uv.workspace]\nmembers = ["packages/*"]\n')
    write(r / member / root / "demo" / "__init__.py", "x = 1\n")
    write(r / member / "pyproject.toml", pyproject(root))
    write(r / ".gitignore", ".venv\n__pycache__\n")
    sync(r)
    commit(r)
    return SimpleNamespace(repo=r, init=member / root / "demo" / "__init__.py")


def imported_by_the_users_venv(repo):
    """What the user's own interpreter imports, away from the project's folder."""
    return subprocess.run([repo / ".venv" / "bin" / "python", "-c", WHICH], cwd="/", capture_output=True, text=True,
                          check=True).stdout.strip()


@needs_uv
@pytest.mark.parametrize("python", ["uv run python", ".venv/bin/python"])
def test_agent_hook_and_check_of_a_step_import_the_steps_code(package, tmp_path, monkeypatch, python):
    from rat import engine as E
    from rat import hooks as H
    from rat.adapters.base import AgentResult
    from rat.config import WakeupConfig

    repo, out = package.repo, tmp_path / "out"
    # run by path, so the current folder is not on sys.path and does not hide the question
    write(tmp_path / "which.py", WHICH)
    cmd = f"{python} '{tmp_path / 'which.py'}' >> '{out}'"
    H.add_hook(repo, "on_turn_complete", cmd)

    def agent(pool, adp, agent, prompt, run_dir, budget, **kw):
        p = lifeline.popen(cmd, shell=True, cwd=run_dir, start_new_session=True)
        lifeline.finish(p, 60)
        return AgentResult(stdout="", stderr="", exit_code=0, diff="", agent_name="claude"), 0

    monkeypatch.setattr(E.turn_adapter, "call_adapter", agent)
    engine = E.WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    hooks = T.engine_hooks(engine, repo, builder="claude", quota_floor=False, tree_id="t")
    space = hooks.open_space(T.Node("a", "x"), [])
    try:
        res = hooks.call("x", "leaf", "build", {"node_id": "a", "workdir": space.path})
        assert res.ok, res.error
        assert hooks.check(cmd, space.path).passed
        assert out.read_text().split() == [str(space.path.resolve() / package.init)] * 3  # agent, hook, check
    finally:
        leaf_space.close(space)
    user = str(repo.resolve() / package.init)
    assert imported_by_the_users_venv(repo) == user
    out.unlink()
    assert hooks.check(cmd).passed and out.read_text().split() == [user]  # in the folder itself nothing changed


@needs_uv
@pytest.mark.parametrize("python", ["uv run python", ".venv/bin/python"])
def test_the_proof_judges_the_old_code_of_an_editable_install(package, python):
    repo = package.repo
    cmd = f"{python} tests/test_x.py"
    write(repo / "tests" / "test_x.py", "import demo\nassert demo.x > 0\n")
    start = snapshot_tree(repo)
    write(repo / package.init, "x = 2\n")
    assert prove_change(repo, start, cmd, 60.0) == "not_proven"
    write(repo / "tests" / "test_x.py", "import demo\nassert demo.x == 2\n")
    assert prove_change(repo, start, cmd, 60.0) == "proven"
    assert imported_by_the_users_venv(repo) == str(repo.resolve() / package.init)


@needs_uv
def test_a_change_that_makes_the_uv_package_gives_no_verdict(offline, tmp_path):
    repo = tmp_path / "repo"
    write(repo / ".gitignore", ".venv\n__pycache__\n")
    commit(repo)
    start = snapshot_tree(repo)
    write(repo / "pyproject.toml", pyproject("src"))
    write(repo / "src" / "demo" / "__init__.py", "x = 2\n")
    write(repo / "tests" / "test_a.py", "import demo\nassert demo.x == 2\n")
    sync(repo)
    assert prove_change(repo, start, "uv run python tests/test_a.py", 60.0) == "unknown"


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_a_node_workspace_check_runs_the_spaces_package(tmp_path):
    repo = tmp_path / "repo"
    write(repo / ".gitignore", "node_modules\n")
    write(repo / "package.json", '{"workspaces": ["packages/*"]}')
    write(repo / "packages" / "foo" / "package.json", '{"name": "foo", "main": "i.js"}')
    write(repo / "packages" / "foo" / "i.js", "exports.x = 1\n")
    write(repo / "tests" / "a.js", "if (!(require('foo').x > 0)) process.exit(1)\n")
    commit(repo)
    (repo / "node_modules").mkdir()
    (repo / "node_modules" / "foo").symlink_to("../packages/foo")
    start = snapshot_tree(repo)
    write(repo / "packages" / "foo" / "i.js", "exports.x = 2\n")
    assert prove_change(repo, start, "node tests/a.js", 60.0) == "not_proven"
    write(repo / "tests" / "a.js", "if (require('foo').x !== 2) process.exit(1)\n")
    assert prove_change(repo, start, "node tests/a.js", 60.0) == "proven"
    space = leaf_space.open_space(repo, "leaf-1")
    write(space.path / "packages" / "foo" / "i.js", "exports.x = 3\n")
    hooks = T.engine_hooks(None, repo)
    assert hooks.check("node -e \"process.exit(require('foo').x === 3 ? 0 : 1)\"", space.path).passed
    leaf_space.close(space)


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_a_node_package_finds_its_own_dependencies_in_a_space(tmp_path):
    repo = tmp_path / "repo"
    write(repo / ".gitignore", "node_modules\n")
    write(repo / "packages" / "foo" / "index.js", "exports.x = require('bar').x + require('d').x\n")
    write(repo / "packages" / "bar" / "index.js", "exports.x = 1\n")
    commit(repo)
    for link, target in (("node_modules/foo", "../packages/foo"), ("packages/foo/node_modules/bar", "../../bar")):
        (repo / link).parent.mkdir()
        (repo / link).symlink_to(target)
    write(repo / "packages" / "foo" / "node_modules" / "d" / "index.js", "exports.x = 10\n")
    space = leaf_space.open_space(repo, "leaf-1")
    write(space.path / "packages" / "bar" / "index.js", "exports.x = 5\n")
    hooks = T.engine_hooks(None, repo)
    for cwd, x in ((None, 11), (space.path, 15)):
        assert hooks.check(f"node -e \"process.exit(require('foo').x === {x} ? 0 : 1)\"", cwd).passed
    leaf_space.close(space)


@needs_uv
def test_a_new_module_found_through_the_editable_install_gives_no_verdict(package):
    repo, root = package.repo, (package.repo / package.init).parent.parent
    start = snapshot_tree(repo)
    write(root / "newmod.py", "y = 2\n")
    write(repo / "tests" / "test_n.py", "import newmod\nassert newmod.y == 2\n")
    assert prove_change(repo, start, ".venv/bin/python tests/test_n.py", 60.0) == "unknown"
    (root / "newmod.py").unlink()
    write(root / "demo" / "sub.py", "y = 2\n")
    write(repo / "tests" / "test_n.py", "import demo.sub\n")
    assert prove_change(repo, start, ".venv/bin/python tests/test_n.py", 60.0) == "proven"


@pytest.mark.parametrize("cmd, expected", [
    ("cd /x/proj && t", "cd {} && t"), ("t /x/proj/a.py '/x/proj'", "t {}/a.py '{}'"),
    ("P=/x/proj:/x/proj/lib t --root=/x/proj", "P={}:{}/lib t --root={}"), ("cc -I/x/proj/inc", "cc -I{}/inc"),
    ("curl file:///x/proj/i.html", "curl file://{}/i.html"), ("(cd /x/proj)", "(cd {})"),
    ("t /x/proj2 /y/x/proj ~/x/proj /x/proj.bak ./x/proj /x/proj-old", None),
    ("cd /x/proj/.rat_worktrees/s/a", None), ("cd /x/proj/.rat_worktrees/s2", "cd {}/.rat_worktrees/s2"),
    ("true", None),
])
def test_the_projects_path_in_a_command_becomes_the_spaces(cmd, expected):
    space = "/x/proj/.rat_worktrees/s"
    want = cmd if expected is None else expected.replace("{}", space)
    assert envfile.command_in_space(cmd, Path("/x/proj"), Path(space)) == want


def test_a_command_may_name_the_project_through_a_link_or_escaped(tmp_path):
    real, link = tmp_path.resolve() / "my proj", tmp_path.resolve() / "link"
    real.mkdir()
    link.symlink_to(real)
    space = real / ".rat_worktrees" / "s"
    space.mkdir(parents=True)
    escaped = str(space).replace(" ", "\\ ")
    for project in (link, real):
        assert envfile.command_in_space(f"cd '{project}'", project, space) == f"cd '{space}'"
        assert envfile.command_in_space(f"cd '{real}'", project, space) == f"cd '{space}'"
    assert envfile.command_in_space(f"cd {link}/a", link, space) == f"cd {escaped}/a"
    assert envfile.command_in_space("cd " + str(real).replace(" ", "\\ "), real, space) == f"cd {escaped}"


@pytest.fixture
def home(tmp_path, monkeypatch):
    """A project in ~/docs/proj, also reached as ~/gh/proj, and a space of it."""
    top = tmp_path.resolve()
    (top / "docs" / "proj" / ".rat_worktrees" / "s").mkdir(parents=True)
    (top / "gh").symlink_to(top / "docs")
    monkeypatch.setenv("HOME", str(top))
    return top


@pytest.mark.parametrize("cmd, expected", [
    ("cd ~/docs/proj && t", "cd {} && t"), ("cd ~/gh/proj/a", "cd {}/a"), ("cd $HOME/gh/proj", "cd {}"),
    ('cd "${HOME}/docs/proj"', 'cd "{}"'), ("cd <home>/gh/proj && t", "cd {} && t"),
    ("t --root=~/gh/proj", "t --root={}"),
    ("cd ~/gh/proj/.rat_worktrees/s", None), ("cd ~/gh/proj2 ~/gh ~ $HOME/x", None), ("ls / && cd /; echo 4 / 2", None),
    ("cd ~/gh/proj/../other", None),
])
def test_other_spellings_of_the_projects_path_are_replaced_too(home, cmd, expected):
    project = home / "docs" / "proj"
    space, cmd = project / ".rat_worktrees" / "s", cmd.replace("<home>", str(home))
    want = cmd if expected is None else expected.replace("{}", str(space))
    assert envfile.command_in_space(cmd, project, space) == want


def test_nothing_is_replaced_for_a_project_in_the_root_folder():
    for cmd in ("ls / && cat /etc/x", "/usr/bin/true"):
        assert envfile.command_in_space(cmd, Path("/"), Path("/.rat_worktrees/s")) == cmd


def test_the_repos_root_is_replaced_too_when_the_project_is_a_subfolder():
    space = Path("/x/.rat_worktrees/s")
    cmd = "cd /x && t /x/sub/a /x/lib /x/.rat_worktrees/s/sub"
    assert envfile.command_in_space(cmd, Path("/x/sub"), space / "sub") == \
        f"cd {space} && t {space}/sub/a {space}/lib /x/.rat_worktrees/s/sub"


def test_an_escaped_quote_opens_no_quote():
    space = "/a b/.rat_worktrees/s"
    assert envfile.command_in_space("echo don\\'t; cd /a\\ b; cd '/a b'", Path("/a b"), Path(space)) == \
        f"echo don\\'t; cd /a\\ b/.rat_worktrees/s; cd '{space}'"


def test_a_text_gets_the_spaces_path_without_shell_quoting_and_back():
    project, space = Path("/a b"), Path("/a b/.rat_worktrees/s")
    text = "it's in /a b/x.py, see /a b. Not /a bc"
    moved = f"it's in {space}/x.py, see {space}. Not /a bc"
    assert envfile.text_in_space(text, project, space) == moved
    assert envfile.text_from_space(moved, project, space) == text
    assert envfile.command_from_space("cd /a\\ b/.rat_worktrees/s/x", project, space) == "cd /a\\ b/x"


def test_a_text_with_a_nul_byte_after_a_path_is_left_alone():
    project, space = Path("/x/proj"), Path("/x/proj/.rat_worktrees/s")
    assert envfile.text_in_space("bad: /y/a\0b", project, space) == "bad: /y/a\0b"
    assert envfile.text_in_space("/y/a\0b in /x/proj/c", project, space) == f"/y/a\0b in {space}/c"
