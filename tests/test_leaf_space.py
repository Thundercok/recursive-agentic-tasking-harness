import os
import re
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor

import pytest

from rat import leaf_space
from rat.leaf_space import changed_files, close, merge, open_space, patch, put_back, remove_leftovers


def git(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data if isinstance(data, bytes) else data.encode())


@pytest.fixture
def repo(tmp_path):
    r = tmp_path / "repo"
    r.mkdir()
    git(r, "init", "-q")
    git(r, "config", "user.name", "t")
    git(r, "config", "user.email", "t@t")
    write(r / "a.txt", "one\ntwo\n")
    write(r / "gone.txt", "bye\n")
    write(r / "sub" / "s.txt", "s\n")
    write(r / ".gitignore", "node_modules/\n*.log\n")
    git(r, "add", "-A")
    git(r, "commit", "-qm", "init")
    return r


def state(r):
    return git(r, "rev-parse", "HEAD"), git(r, "diff", "--cached"), git(r, "branch"), git(r, "stash", "list")


def test_the_space_has_uncommitted_and_untracked_work(repo):
    write(repo / "a.txt", "edited\n")
    write(repo / "new.txt", "new\n")
    s = open_space(repo, "leaf-1")
    assert (s.path / "a.txt").read_text() == "edited\n"
    assert (s.path / "new.txt").read_text() == "new\n"
    assert changed_files(s) == [] and patch(s) == b""
    assert merge(s) == (True, "")


def test_merge_brings_text_binary_new_and_deleted_files_and_leaves_head_index_and_branches_alone(repo):
    write(repo / "staged.txt", "staged\n")
    git(repo, "add", "staged.txt")
    before = state(repo)
    s = open_space(repo, "leaf-1")
    write(s.path / "a.txt", "one\nTWO\n")
    write(s.path / "bin.dat", b"\0\1\2\xff")
    write(s.path / "dir mới" / "tệp có dấu.txt", "chào\n")
    (s.path / "gone.txt").unlink()
    assert changed_files(s) == ["a.txt", "bin.dat", "dir mới/tệp có dấu.txt", "gone.txt"]
    assert merge(s) == (True, "")
    assert (repo / "a.txt").read_text() == "one\nTWO\n"
    assert (repo / "bin.dat").read_bytes() == b"\0\1\2\xff"
    assert (repo / "dir mới" / "tệp có dấu.txt").read_text() == "chào\n"
    assert not (repo / "gone.txt").exists()
    assert state(repo) == before


def test_commits_in_the_space_still_count_and_ignored_files_do_not(repo):
    s = open_space(repo, "leaf-1")
    write(s.path / "a.txt", "committed\n")
    write(s.path / "x y.txt", "x\n")
    git(s.path, "add", "-A")
    git(s.path, "commit", "-qm", "agent")
    write(s.path / "run.log", "noise\n")
    assert changed_files(s) == ["a.txt", "x y.txt"]
    assert merge(s) == (True, "")
    assert (repo / "x y.txt").read_text() == "x\n" and not (repo / "run.log").exists()


def test_linked_folders_work_in_the_space_and_never_reach_the_patch(repo):
    write(repo / "node_modules" / "pkg" / "i.js", "js\n")
    write(repo / ".env", "K=1\n")  # not ignored: the snapshot carries it as a plain file
    s = open_space(repo, "leaf-1")
    assert (s.path / "node_modules").is_symlink()
    assert (s.path / "node_modules" / "pkg" / "i.js").read_text() == "js\n"
    assert changed_files(s) == [] and patch(s) == b""
    git(s.path, "add", "-A")  # "node_modules/" does not ignore a link, so an agent can commit it
    git(s.path, "commit", "-qm", "agent")
    assert changed_files(s) == [] and patch(s) == b""
    write(s.path / ".env", "K=2\n")
    assert changed_files(s) == [".env"]
    assert merge(s) == (True, "")
    assert (repo / ".env").read_text() == "K=2\n"
    assert not (repo / "node_modules").is_symlink()
    close(s)
    assert not s.wt.path.exists()
    assert (repo / "node_modules" / "pkg" / "i.js").read_text() == "js\n"


def test_a_user_edit_made_meanwhile_survives_and_the_merge_fails(repo):
    s = open_space(repo, "leaf-1")
    write(s.path / "a.txt", "step\ntwo\n")
    write(s.path / "other.txt", "other\n")
    (s.path / "gone.txt").unlink()
    write(repo / "a.txt", "user\ntwo\n")
    ok, why = merge(s)
    assert not ok and "a.txt" in why
    assert (repo / "a.txt").read_text() == "user\ntwo\n"
    assert not (repo / "other.txt").exists() and (repo / "gone.txt").exists()


@pytest.mark.skipif(not hasattr(os, "geteuid") or os.geteuid() == 0, reason="needs file permissions")
def test_a_write_that_fails_half_way_is_rolled_back(repo):
    s = open_space(repo, "leaf-1")
    write(s.path / "a.txt", "step\n")
    write(s.path / "new.txt", "new\n")
    (s.path / "gone.txt").unlink()
    write(s.path / "sub" / "s.txt", "step\n")
    (repo / "sub").chmod(0o555)  # passes git's check, fails on write
    try:
        ok, why = merge(s)
    finally:
        (repo / "sub").chmod(0o755)
    assert not ok and "s.txt" in why
    assert (repo / "a.txt").read_text() == "one\ntwo\n"
    assert (repo / "gone.txt").read_text() == "bye\n"
    assert (repo / "sub" / "s.txt").read_text() == "s\n"
    assert not (repo / "new.txt").exists()


def test_the_users_git_config_does_not_change_the_patch(repo):
    for key, value in (("diff.context", "0"), ("diff.noprefix", "true"), ("apply.whitespace", "error")):
        git(repo, "config", key, value)
    s = open_space(repo, "leaf-1")
    write(s.path / "a.txt", "one\ntwo  \nthree\n")
    assert merge(s) == (True, "")
    assert (repo / "a.txt").read_text() == "one\ntwo  \nthree\n"


def test_a_project_in_a_subfolder_uses_its_own_paths(repo):
    write(repo / "sub" / "node_modules" / "m.js", "m\n")
    s = open_space(repo / "sub", "leaf-1")
    assert s.path == s.wt.path / "sub"
    assert (s.path / "node_modules" / "m.js").read_text() == "m\n"
    write(s.path / "s.txt", "S\n")
    write(s.path.parent / "a.txt", "A\n")
    assert changed_files(s) == ["../a.txt", "s.txt"]
    assert merge(s) == (True, "")
    assert (repo / "sub" / "s.txt").read_text() == "S\n" and (repo / "a.txt").read_text() == "A\n"


def test_a_latin1_file_and_a_3_mb_change_merge_byte_for_byte(repo):
    s = open_space(repo, "leaf-1")
    latin = "café\r\nnaïve\n".encode("latin-1")
    big = b"".join(b"line %d\n" % i for i in range(300_000))
    assert len(big) > 3_000_000
    write(s.path / "latin.txt", latin)
    write(s.path / "big.txt", big)
    assert merge(s) == (True, "")
    assert (repo / "latin.txt").read_bytes() == latin
    assert (repo / "big.txt").read_bytes() == big


def test_a_given_tree_is_the_start_and_parallel_spaces_work(repo):
    first = open_space(repo, "first")
    write(repo / "a.txt", "later\n")
    again = open_space(repo, "second", tree=first.base_tree)
    assert (again.path / "a.txt").read_text() == "one\ntwo\n"
    with ThreadPoolExecutor(4) as pool:
        spaces = list(pool.map(lambda i: open_space(repo, f"p-{i}"), range(4)))
    assert [changed_files(s) for s in spaces] == [[]] * 4
    assert git(repo, "status", "--porcelain").split() == ["M", "a.txt"]


def test_no_repo_or_no_commit_gives_none(tmp_path):
    assert open_space(tmp_path, "leaf-1") is None
    git(tmp_path, "init", "-q")
    assert open_space(tmp_path, "leaf-1") is None
    assert not (tmp_path / leaf_space.WORKTREES).exists()


def test_leftovers_with_the_prefix_go_and_others_stay(repo):
    write(repo / "node_modules" / "i.js", "js\n")
    mine = open_space(repo, "tree.1-a")
    lost = open_space(repo, "tree.1-b")
    other = open_space(repo, "tree2-a")
    subprocess.run(["rm", "-rf", str(lost.wt.path)], check=True)  # gone from disk, still registered in git
    remove_leftovers(repo, "")
    assert mine.wt.path.exists()
    remove_leftovers(repo, "tree.1-")
    assert not mine.wt.path.exists() and other.wt.path.exists()
    assert (repo / "node_modules" / "i.js").read_text() == "js\n"
    assert open_space(repo, "tree.1-b") is not None


def fail_half_way(repo, s):
    """Merge with `z/` read-only: git's check passes, the files before z/z.txt are written, then z/z.txt fails."""
    write(s.path / "z" / "z.txt", "Z\n")
    (repo / "z").chmod(0o555)
    try:
        return merge(s)
    finally:
        (repo / "z").chmod(0o755)


@pytest.fixture
def zrepo(repo):
    if not hasattr(os, "geteuid") or os.geteuid() == 0:
        pytest.skip("needs file permissions")
    write(repo / "z" / "z.txt", "z\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "z")
    return repo


def test_rollback_returns_a_file_the_step_replaced_with_nested_folders(zrepo):
    write(zrepo / "a.txt", "USER UNCOMMITTED\n")
    s = open_space(zrepo, "leaf-1")
    (s.path / "a.txt").unlink()
    write(s.path / "a.txt" / "c" / "d", "d\n")
    write(s.path / "new" / "deep" / "n.txt", "n\n")
    write(s.path / "sub" / "more" / "m.txt", "m\n")
    ok, why = fail_half_way(zrepo, s)
    assert not ok and "could not restore" not in why
    assert (zrepo / "a.txt").read_text() == "USER UNCOMMITTED\n"
    assert not (zrepo / "new").exists() and not (zrepo / "sub" / "more").exists()
    assert (zrepo / "sub" / "s.txt").exists()


def test_a_file_that_cannot_be_restored_is_saved_and_named(zrepo, monkeypatch):
    write(zrepo / "a.txt", "USER\n")
    s = open_space(zrepo, "leaf-1")
    write(s.path / "a.txt", "step\n")

    def full_disk(*args):
        raise OSError("disk full")

    monkeypatch.setattr(leaf_space.os, "replace", full_disk)
    ok, why = fail_half_way(zrepo, s)
    assert not ok
    assert (zrepo / "a.txt").exists()  # never unlinked ahead of the write
    copy = re.search(r"a\.txt \(its earlier content: (.+?)\)", why).group(1)
    assert open(copy).read() == "USER\n"


def test_an_interrupted_apply_is_rolled_back(repo, monkeypatch):
    s = open_space(repo, "leaf-1")
    write(s.path / "a.txt", "step\n")
    write(s.path / "new" / "n.txt", "n\n")
    real = leaf_space._git

    def interrupted(cwd, *args, **kwargs):
        done = real(cwd, *args, **kwargs)
        if args[0] == "apply" and "--check" not in args:
            raise KeyboardInterrupt
        return done

    monkeypatch.setattr(leaf_space, "_git", interrupted)
    with pytest.raises(KeyboardInterrupt):
        merge(s)
    assert (repo / "a.txt").read_text() == "one\ntwo\n" and not (repo / "new").exists()


@pytest.mark.skipif(os.name != "posix", reason="needs file modes")
def test_a_merge_keeps_the_files_permissions(repo):
    (repo / "a.txt").chmod(0o600)
    (repo / "gone.txt").chmod(0o600)
    (repo / "sub" / "s.txt").chmod(0o750)
    s = open_space(repo, "leaf-1")
    write(s.path / "a.txt", "step\n")
    (s.path / "gone.txt").chmod(0o755)
    (s.path / "sub" / "s.txt").chmod(0o644)
    assert merge(s) == (True, "")
    assert [(repo / n).stat().st_mode & 0o777 for n in ("a.txt", "gone.txt", "sub/s.txt")] == [0o600, 0o700, 0o640]


@pytest.mark.parametrize("folder_gone", [False, True])
def test_a_worktree_left_locked_by_a_killed_add_is_removed(repo, folder_gone):
    s = open_space(repo, "tree-1-a")
    git(repo, "worktree", "lock", "--reason", "initializing", str(s.wt.path))
    if folder_gone:
        shutil.rmtree(s.wt.path)
    remove_leftovers(repo, "tree-1-")
    assert not s.wt.path.exists()
    assert open_space(repo, "tree-1-a") is not None


# ── putting files back ───────────────────────────────────────────────────────

def test_put_back_never_deletes_through_a_link_it_restores(repo, tmp_path):
    write(tmp_path / "elsewhere" / "r.txt", "the user's\n")
    (repo / "data").symlink_to(tmp_path / "elsewhere")
    s = open_space(repo, "leaf-1")
    (s.path / "data").unlink()
    write(s.path / "data" / "r.txt", "the step's\n")
    assert changed_files(s) == ["data", "data/r.txt"]
    put_back(s, changed_files(s))
    assert (tmp_path / "elsewhere" / "r.txt").read_text() == "the user's\n"
    assert (s.path / "data").is_symlink() and changed_files(s) == []


def test_put_back_refuses_a_name_that_leads_out_of_the_space(repo, tmp_path):
    write(tmp_path / "elsewhere" / "r.txt", "the user's\n")
    s = open_space(repo, "leaf-1")
    (s.path / "out").symlink_to(tmp_path / "elsewhere")
    for name in ("out/r.txt", "../../../elsewhere/r.txt"):
        with pytest.raises(RuntimeError, match="outside"):
            put_back(s, [name])
    assert (tmp_path / "elsewhere" / "r.txt").exists()


def test_put_back_undoes_every_kind_of_change_and_leaves_the_rest(repo, tmp_path):
    write(tmp_path / "elsewhere" / "r.txt", "the user's\n")
    s = open_space(repo, "leaf-1")
    (s.path / "a.txt").unlink()
    write(s.path / "a.txt" / "deep" / "x.txt", "a file became a folder\n")
    shutil.rmtree(s.path / "sub")
    write(s.path / "sub", "a folder became a file\n")
    (s.path / "gone.txt").unlink()
    write(s.path / "[ab] mới.txt", "new\n")
    write(s.path / "nested" / "n.txt", "n\n")
    (s.path / "nested" / "link").symlink_to(tmp_path / "elsewhere")
    git(s.path / "nested", "init", "-q")
    git(s.path / "nested", "add", "n.txt")
    git(s.path / "nested", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "n")
    write(s.path / "kept.txt", "kept\n")
    put_back(s, [f for f in changed_files(s) if f != "kept.txt"])
    assert changed_files(s) == ["kept.txt"]
    assert (s.path / "a.txt").read_text() == "one\ntwo\n" and (s.path / "sub" / "s.txt").read_text() == "s\n"
    assert not (s.path / "nested").exists() and (tmp_path / "elsewhere" / "r.txt").exists()


def test_put_back_in_a_subfolder_project(repo):
    s = open_space(repo / "sub", "leaf-1")
    write(s.path / "new.txt", "new\n")
    write(s.path.parent / "a.txt", "changed\n")
    write(s.path.parent / "top.txt", "new\n")
    put_back(s, changed_files(s))
    assert changed_files(s) == []


# ── node workspaces: node_modules links that lead into the project ───────────

@pytest.fixture
def workspace(repo):
    """What `npm install` makes of a workspace, with node_modules not ignored by git."""
    write(repo / ".gitignore", "*.log\n")
    git(repo, "commit", "-qam", "nothing ignored")
    for name in ("foo", "bar"):
        write(repo / "packages" / name / "cli.js", f"{name}\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "packages")
    write(repo / ".git" / "info" / "exclude", "node_modules\n")  # so that no snapshot carries it
    mods = repo / "node_modules"
    write(mods / "dep" / "i.js", "dep\n")
    write(mods / "@org" / "dep" / "i.js", "org dep\n")
    (mods / ".bin").mkdir()
    for link, target in {"foo": "../packages/foo", "@org/bar": "../../packages/bar", "inner": "dep",
                         ".bin/foo": "../foo/cli.js", ".bin/dep": "../dep/i.js"}.items():
        (mods / link).symlink_to(target)
    return repo


def files(folder):
    return {str(p.relative_to(folder)): os.readlink(p) if p.is_symlink() else p.is_file() and p.read_bytes()
            for p in folder.rglob("*")}


def test_a_node_workspace_gets_links_to_the_spaces_own_packages(workspace):
    s = open_space(workspace, "leaf-1")
    mods, top = s.path / "node_modules", os.path.realpath(s.wt.path)
    assert mods.is_dir() and not mods.is_symlink()
    for name, target in {"foo": "packages/foo", "@org/bar": "packages/bar", ".bin/foo": "packages/foo/cli.js"}.items():
        assert os.path.realpath(mods / name) == f"{top}/{target}"
    user = os.path.realpath(workspace)
    for name in ("dep", "@org/dep", ".bin/dep", "inner"):
        assert os.path.realpath(mods / name).startswith(f"{user}/node_modules/")
    write(s.path / "packages" / "foo" / "cli.js", "changed\n")
    assert (mods / "foo" / "cli.js").read_text() == "changed\n"
    assert (workspace / "packages" / "foo" / "cli.js").read_text() == "foo\n"


def test_a_node_workspace_is_never_a_change_and_closing_deletes_nothing_behind_a_link(workspace):
    (workspace / ".git" / "info" / "exclude").write_text("")
    tree = git(workspace, "rev-parse", "HEAD^{tree}").strip()  # without node_modules, and git does not ignore it
    s = open_space(workspace, "leaf-1", tree)
    before = files(workspace / "node_modules"), files(workspace / "packages")
    write(s.path / "node_modules" / "new" / "i.js", "installed by the step\n")
    assert (s.path / "node_modules" / "foo").is_symlink()
    assert changed_files(s) == [] and patch(s) == b""
    git(s.path, "add", "-A")
    git(s.path, "commit", "-qm", "agent")
    write(s.path / "a.txt", "step\n")
    assert changed_files(s) == ["a.txt"] and merge(s) == (True, "")
    close(s)
    assert not s.wt.path.exists()
    assert (files(workspace / "node_modules"), files(workspace / "packages")) == before
    s = open_space(workspace, "tree-1", tree)
    remove_leftovers(workspace, "tree-1")
    assert not s.wt.path.exists()
    assert (files(workspace / "node_modules"), files(workspace / "packages")) == before


def test_a_project_in_a_subfolder_gets_its_siblings_from_the_space(workspace):
    app = workspace / "packages" / "bar"
    (app / "node_modules").mkdir()
    (app / "node_modules" / "foo").symlink_to("../../foo")
    (app / "node_modules" / "dep").symlink_to("../../../node_modules/dep")
    s = open_space(app, "leaf-1")
    assert os.path.realpath(s.path / "node_modules" / "foo") == os.path.realpath(s.wt.path / "packages" / "foo")
    assert (s.path / "node_modules" / "dep" / "i.js").read_text() == "dep\n"


def test_without_links_into_the_project_node_modules_stays_one_link(repo, tmp_path):
    write(tmp_path / "elsewhere" / "i.js", "x\n")
    write(repo / "node_modules" / ".store" / "dep" / "i.js", "x\n")
    (repo / "node_modules" / "dep").symlink_to(".store/dep")
    (repo / "node_modules" / "out").symlink_to(tmp_path / "elsewhere")
    (repo / "node_modules" / "broken").symlink_to("nowhere")
    assert (open_space(repo, "leaf-1").path / "node_modules").is_symlink()


@pytest.fixture
def nested(workspace):
    """As pnpm does it: packages have a node_modules of their own, with links to each other. git ignores none of them."""
    (workspace / ".git" / "info" / "exclude").write_text("")
    foo, bar = workspace / "packages" / "foo", workspace / "packages" / "bar"
    write(foo / "node_modules" / "d" / "i.js", "d\n")
    (foo / "node_modules" / "bar").symlink_to("../../bar")
    (foo / "node_modules" / "dep").symlink_to("../../../node_modules/dep")
    write(bar / "node_modules" / "e" / "i.js", "e\n")
    (bar / "node_modules" / "me").symlink_to("../../foo")
    write(workspace / "other" / "node_modules" / "x" / "i.js", "x\n")  # no package the workspace links to
    return workspace, git(workspace, "rev-parse", "HEAD^{tree}").strip()


def test_the_packages_of_a_node_workspace_have_their_own_node_modules(nested):
    repo, tree = nested
    s = open_space(repo, "leaf-1", tree)
    mods, top, user = s.path / "packages" / "foo" / "node_modules", os.path.realpath(s.wt.path), os.path.realpath(repo)
    assert os.path.realpath(mods / "bar") == f"{top}/packages/bar"
    assert os.path.realpath(mods / "d") == f"{user}/packages/foo/node_modules/d"
    assert os.path.realpath(mods / "dep") == f"{user}/node_modules/dep"
    assert os.path.realpath(s.path / "packages/bar/node_modules/me") == f"{top}/packages/foo"
    assert not (s.path / "other").exists()


def test_a_packages_node_modules_is_never_a_change_and_what_is_behind_it_stays(nested):
    repo, tree = nested
    before = files(repo / "node_modules"), files(repo / "packages")
    s = open_space(repo, "leaf-1", tree)
    write(s.path / "packages" / "foo" / "node_modules" / "new" / "i.js", "installed by the step\n")
    git(s.path, "add", "-A")
    git(s.path, "commit", "-qm", "agent")
    assert changed_files(s) == [] and patch(s) == b""
    write(s.path / "other" / "node_modules" / "own.js", "not a folder RAT linked\n")
    assert changed_files(s) == ["other/node_modules/own.js"]
    close(s)
    assert not s.wt.path.exists()
    remove = open_space(repo, "tree-1", tree)
    remove_leftovers(repo, "tree-1")
    assert not remove.wt.path.exists()
    assert (files(repo / "node_modules"), files(repo / "packages")) == before


def test_a_package_that_is_missing_a_link_or_has_its_node_modules_in_git(nested, tmp_path):
    repo, _ = nested
    write(tmp_path / "outside" / "i.js", "the user's\n")
    foo = repo / "packages" / "foo"
    (repo / ".git" / "info" / "exclude").write_text("/node_modules\n/packages/foo\n/packages/bar\n")
    git(repo, "rm", "-rq", "--cached", "packages/foo", "packages/bar/cli.js")
    git(repo, "add", "-f", "packages/bar/node_modules/e")
    moved = tmp_path / "foo"
    foo.rename(moved)
    s = open_space(repo, "leaf-1")
    assert not (s.path / "packages" / "foo").exists()  # not made only to hold a node_modules
    assert files(s.path / "packages" / "bar" / "node_modules") == {"e": False, "e/i.js": b"e\n"}  # git's, left alone
    write(s.path / "packages" / "bar" / "node_modules" / "e" / "i.js", "step\n")
    assert changed_files(s) == ["packages/bar/node_modules/e/i.js"]
    # the start holds a link where the package's folder is now: nothing is made behind it
    foo.symlink_to(tmp_path / "outside")
    (repo / ".git" / "info" / "exclude").write_text("/node_modules\n")
    tree = leaf_space.snapshot_tree(repo)
    foo.unlink()
    moved.rename(foo)
    open_space(repo, "leaf-2", tree)
    assert files(tmp_path / "outside") == {"i.js": b"the user's\n"}


@pytest.mark.parametrize("workdir", ["", "packages/foo"])
def test_closing_deletes_nothing_behind_a_folder_the_step_made_a_link(nested, workdir):
    repo, tree = nested
    before = files(repo / "node_modules"), files(repo / "packages")
    s = open_space(repo / workdir, "leaf-1", tree)
    shutil.rmtree(s.wt.path / "packages")
    (s.wt.path / "packages").symlink_to(repo / "packages")
    close(s)
    assert not s.wt.path.exists()
    assert (files(repo / "node_modules"), files(repo / "packages")) == before


def test_closing_a_subfolder_space_does_not_drop_the_users_own_link(repo, tmp_path):
    write(tmp_path / "shared" / "i.js", "x\n")
    (repo / "sub" / "node_modules").symlink_to(tmp_path / "shared")
    s = open_space(repo / "sub", "leaf-1")
    shutil.rmtree(s.path)
    s.path.symlink_to(repo / "sub")
    close(s)
    assert (repo / "sub" / "node_modules" / "i.js").read_text() == "x\n"


COPIES = ["mv {} {}", "cp -R {} {}"]


@pytest.mark.parametrize("command", COPIES)
def test_a_link_rat_made_is_not_merged_from_where_the_step_took_it(repo, command):
    app = repo / "app"
    write(app / "a.txt", "a\n")
    write(app / "node_modules" / "m.js", "m\n")
    write(app / ".venv" / "v.py", "v\n")
    write(repo / ".gitignore", "node_modules/\n.venv/\n")  # with the slash git ignores the folder, not a link
    s = open_space(app, "leaf-1")
    subprocess.run(command.format("app", "moved"), shell=True, cwd=s.wt.path, check=True)
    moved = s.wt.path / "moved"
    assert (moved / "node_modules").is_symlink() and (moved / ".venv").is_symlink()
    (moved / "mine").symlink_to("a.txt")  # the step's own links are its changes
    (moved / "abs").symlink_to("/etc/hosts")
    assert {f for f in changed_files(s) if "moved" in f} == {"../moved/a.txt", "../moved/abs", "../moved/mine"}
    assert merge(s) == (True, "")
    assert files(repo / "moved") == {"a.txt": b"a\n", "abs": "/etc/hosts", "mine": "a.txt"}
    assert (app / "node_modules" / "m.js").exists()


@pytest.mark.parametrize("command", COPIES)
def test_a_folder_of_links_rat_made_is_not_merged_from_where_the_step_took_it(nested, command):
    repo, tree = nested
    s = open_space(repo, "leaf-1", tree)
    subprocess.run(command.format("packages/foo", "packages/new"), shell=True, cwd=s.path, check=True)
    subprocess.run(command.format("node_modules", "kept_modules"), shell=True, cwd=s.path, check=True)
    assert (s.path / "packages" / "new" / "node_modules" / "bar").is_symlink()
    assert (s.path / "kept_modules" / "@org" / "bar").is_symlink()
    (s.path / "packages" / "new" / "deep").symlink_to(repo / "node_modules" / "dep" / "i.js")  # into the user's
    gone = ["packages/foo/cli.js"] if command.startswith("mv") else []
    assert changed_files(s) == [*gone, "packages/new/cli.js"]
    assert merge(s) == (True, "")
    assert files(repo / "packages" / "new") == {"cli.js": b"foo\n"} and not (repo / "kept_modules").exists()


def test_a_link_to_something_the_space_does_not_have_leads_to_the_users(workspace):
    write(workspace / ".git" / "info" / "exclude", "node_modules\n/pkg\n")
    write(workspace / "package.json", "{}\n")  # the root's own says nothing about pkg/
    write(workspace / "pkg" / "w.js", "built\n")
    (workspace / "node_modules" / "wasm").symlink_to("../pkg")
    s = open_space(workspace, "leaf-1")
    assert (s.path / "node_modules" / "wasm" / "w.js").read_text() == "built\n"
    assert os.path.realpath(s.path / "node_modules" / "foo") == os.path.realpath(s.path / "packages" / "foo")


def test_node_modules_that_is_itself_a_link_to_an_ignored_folder(repo):
    write(repo / ".gitignore", "node_modules\n/cache\n")
    write(repo / "cache" / "nm" / "dep" / "i.js", "dep\n")
    (repo / "node_modules").symlink_to("cache/nm")
    s = open_space(repo, "leaf-1")
    assert (s.path / "node_modules").is_symlink()
    assert (s.path / "node_modules" / "dep" / "i.js").read_text() == "dep\n"


@pytest.fixture
def built(workspace):
    """A package whose command is ignored build output, and one that git ignores as a whole. The user has built both."""
    write(workspace / ".git" / "info" / "exclude", "node_modules\ndist/\n/packages/ignored\n")
    foo, ignored = workspace / "packages" / "foo", workspace / "packages" / "ignored"
    write(foo / "package.json", '{"name": "foo", "bin": "dist/cli.js"}\n')
    write(foo / "src.sh", "echo old\n")
    write(ignored / "package.json", "{}\n")
    for package in (foo, ignored):
        write(package / "dist" / "package.json", "{}\n")  # builds put one there to say what kind of modules it holds
        write(package / "dist" / "cli.js", "#!/bin/sh\necho the user\n")
        (package / "dist" / "cli.js").chmod(0o755)
    mods = workspace / "node_modules"
    (mods / ".bin" / "foo").unlink()
    (mods / ".bin" / "foo").symlink_to("../../packages/foo/dist/cli.js")
    (mods / "foo-dist").symlink_to("../packages/foo/dist")
    (mods / "ignored").symlink_to("../packages/ignored")
    (mods / ".bin" / "ignored").symlink_to("../../packages/ignored/dist/cli.js")
    return workspace


BUILD = ("mkdir -p packages/foo/dist && cp packages/foo/src.sh packages/foo/dist/cli.js && "
         "chmod +x packages/foo/dist/cli.js")


def run(folder, command):
    return subprocess.run(command, shell=True, cwd=folder, capture_output=True, text=True, check=False).stdout


def test_a_packages_command_is_the_one_the_space_builds(built):
    s = open_space(built, "leaf-1")
    write(s.path / "packages" / "foo" / "src.sh", "echo new\n")
    assert run(s.path, "node_modules/.bin/foo") == ""  # not built yet: not the user's either
    assert run(s.path, f"{BUILD} && node_modules/.bin/foo && node_modules/foo-dist/cli.js") == "new\nnew\n"
    assert run(built, "node_modules/.bin/foo") == "the user\n"
    assert changed_files(s) == ["packages/foo/src.sh"]


def test_a_package_git_ignores_as_a_whole_stays_the_users(built):
    s = open_space(built, "leaf-1")
    assert (s.path / "packages").is_dir() and not (s.path / "packages" / "ignored").exists()
    assert run(s.path, "node_modules/.bin/ignored && node_modules/ignored/dist/cli.js") == "the user\n" * 2


def test_the_proof_judges_the_command_each_space_builds(built):
    from rat.proof import prove_change

    start = leaf_space.snapshot_tree(built)
    write(built / "packages" / "foo" / "src.sh", "echo new\n")
    write(built / "tests" / "t.sh", f"{BUILD} && node_modules/.bin/foo | grep -q new\n")
    assert run(built, "sh tests/t.sh && echo ok") == "ok\n"
    assert prove_change(built, start, "sh tests/t.sh", 60.0) == "proven"


# ── what git does not show ───────────────────────────────────────────────────

def test_a_folder_the_repo_ignores_gives_none(repo):
    write(repo / ".gitignore", "scratch/\n")
    write(repo / "scratch" / "proj" / "app.py", "V = 1\n")
    assert open_space(repo / "scratch" / "proj", "leaf-1") is None
    assert open_space(repo / "sub", "leaf-1") is not None


def test_a_declared_ignored_file_starts_as_the_users_and_is_merged(repo):
    write(repo / ".gitignore", "data/\n*.log\n")
    write(repo / "data" / "seed.json", "old\n")
    write(repo / "data" / "other.json", "not declared\n")
    before = state(repo)
    s = open_space(repo, "leaf-1", files=["data/seed.json", "run.log"])
    assert (s.path / "data" / "seed.json").read_text() == "old\n" and not (s.path / "data" / "other.json").exists()
    write(s.path / "data" / "seed.json", "new\n")
    write(s.path / "run.log", "log\n")
    assert changed_files(s) == ["data/seed.json", "run.log"] and leaf_space.not_taken(s) == []
    assert merge(s) == (True, "")
    assert (repo / "data" / "seed.json").read_text() == "new\n" and (repo / "run.log").read_text() == "log\n"
    assert state(repo) == before and git(repo, "status", "--porcelain") == " M .gitignore\n"


def test_a_declared_ignored_folder_in_a_subfolder_project(repo):
    write(repo / ".gitignore", "/sub/out\n")
    write(repo / "sub" / "out" / "tệp cũ.txt", "old\n")
    s = open_space(repo / "sub", "leaf-1", files=["out/"])
    (s.path / "out" / "tệp cũ.txt").unlink()
    write(s.path / "out" / "deep" / "new.txt", "new\n")
    assert changed_files(s) == ["out/deep/new.txt", "out/tệp cũ.txt"]
    assert merge(s) == (True, "")
    assert not (repo / "sub" / "out" / "tệp cũ.txt").exists()
    assert (repo / "sub" / "out" / "deep" / "new.txt").read_text() == "new\n"


def test_the_users_keys_never_get_into_git_even_when_declared(repo):
    write(repo / ".gitignore", ".env\nconf/\n")
    for name in (".env", "conf/.env", "conf/a.txt"):
        write(repo / name, f"secret of {name}\n")
    s = open_space(repo, "leaf-1", files=[".env", "conf"])
    write(s.path / "conf" / ".env", "made by the step\n")
    assert changed_files(s) == []
    objects = subprocess.run(["git", "cat-file", "--batch-all-objects", "--batch"], cwd=repo, check=True,
                             capture_output=True).stdout
    assert b"secret of conf/a.txt" in objects
    assert b"secret of .env" not in objects and b"secret of conf/.env" not in objects and b"by the step" not in objects
    assert leaf_space.not_taken(s) == ["conf/.env"]
    (s.path / ".env").unlink()  # a link to the user's: an editor may write a new file over it
    write(s.path / ".env", "K=2\n")
    assert leaf_space.not_taken(s) == [".env", "conf/.env"]


def test_a_tracked_linked_name_is_a_file_like_any_other(repo):
    for name in (".env", "venv/x.txt", "node_modules/own.js"):
        write(repo / name, "1\n")
    git(repo, "add", "-f", ".env", "venv", "node_modules")
    git(repo, "commit", "-qm", "tracked")
    s = open_space(repo, "leaf-1")
    assert s.linked == []
    for name in (".env", "venv/x.txt", "node_modules/own.js"):
        write(s.path / name, "2\n")
    assert merge(s) == (True, "")
    assert [(repo / n).read_text() for n in (".env", "venv/x.txt", "node_modules/own.js")] == ["2\n"] * 3


def test_a_file_the_space_did_not_start_with_needs_a_new_space(repo):
    write(repo / "old.log", "the user's\n")
    s = open_space(repo, "leaf-1", files=["a.txt"])
    assert leaf_space.add_files(s, ["a.txt", "new.log", "b.txt"])  # the user has none of these ignored files
    write(s.path / "new.log", "x\n")
    assert changed_files(s) == ["new.log"]
    assert not leaf_space.add_files(s, ["old.log"])


def test_what_is_not_merged_is_named_without_caches_and_installed_folders(repo):
    write(repo / ".gitignore", "*.log\nout/\nnode_modules\n.venv\n__pycache__\n.pytest_cache\n")
    write(repo / ".venv" / "v.py", "v\n")
    s = open_space(repo / "sub", "leaf-1")
    for name in ("run.log", "out/a", "node_modules/m.js", "__pycache__/m.pyc", ".pytest_cache/v/x"):
        write(s.path / name, "x\n")
    write(s.path / "s.txt", "shown\n")
    git(s.path, "init", "-q", "own")
    write(s.path / "own" / "f.txt", "f\n")
    git(s.path / "own", "add", "-A")
    git(s.path / "own", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "own")
    assert leaf_space.not_taken(s) == ["out/a", "own/", "run.log"]


def test_a_tracked_file_or_folder_replaced_by_a_link_that_is_left_out_is_named(repo):
    write(repo / "node_modules" / "m.js", "m\n")
    s = open_space(repo, "leaf-1")
    assert leaf_space.replaced_by_links(s) == []
    (s.path / "gone.txt").unlink()
    shutil.rmtree(s.path / "sub")
    for name in ("gone.txt", "sub", "new"):
        (s.path / name).symlink_to(repo / "node_modules")
    assert leaf_space.replaced_by_links(s) == ["gone.txt", "sub"]


# ── the user's stash ─────────────────────────────────────────────────────────

def test_stash_entries_that_are_gone_come_back_with_their_message(repo):
    for n in ("one", "two", "three"):
        write(repo / "a.txt", f"{n}\n")
        git(repo, "stash", "push", "-qm", f"mine: {n}")
    before = leaf_space.stashed(repo)
    s = open_space(repo, "leaf-1")
    git(s.path, "stash", "drop", "-q", "stash@{2}")
    git(s.path, "stash", "pop", "-q")
    write(s.path / "a.txt", "the step's\n")
    git(s.path, "stash", "push", "-qm", "the step's")
    pushed = leaf_space.stashed(repo)[0]
    assert [m.split(": ", 1)[1] for m in leaf_space.restore_stash(repo, before)] == ["mine: one", "mine: three"]
    after = leaf_space.stashed(repo)
    assert set(after) == {*before, pushed} and len(after) == 4
    assert leaf_space.restore_stash(repo, before) == []


def test_a_space_starts_with_the_ignored_files_of_finished_steps_which_are_not_its_own(repo):
    write(repo / ".gitignore", "data/\n")
    write(repo / "data" / "seed.json", "from a\n")
    write(repo / "data" / "other.json", "nobody's\n")
    s = open_space(repo, "leaf-1", files=["a.txt"], finished=["data/seed.json"])
    assert (s.path / "data" / "seed.json").read_text() == "from a\n" and not (s.path / "data" / "other.json").exists()
    assert changed_files(s) == [] and leaf_space.not_taken(s) == []
    write(s.path / "data" / "seed.json", "changed\n")
    assert changed_files(s) == ["data/seed.json"]


def test_files_like_env_local_never_get_into_git_when_it_ignores_them(repo):
    write(repo / ".gitignore", ".env*\nconf/\n")
    for name in (".env.local", "conf/.env.prod", "conf/a.txt"):
        write(repo / name, f"secret of {name}\n")
    s = open_space(repo, "leaf-1", files=[".env.local", "conf"])
    write(s.path / ".env.local", "made by the step\n")
    assert changed_files(s) == [] and leaf_space.not_taken(s) == [".env.local"]
    objects = subprocess.run(["git", "cat-file", "--batch-all-objects", "--batch"], cwd=repo, check=True,
                             capture_output=True).stdout
    assert b"secret of conf/a.txt" in objects
    assert b"secret of .env" not in objects and b"secret of conf/.env" not in objects and b"by the step" not in objects
