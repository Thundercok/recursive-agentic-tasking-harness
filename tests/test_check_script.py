"""tools/check.sh, RAT's own project check: it runs every test once, fails when a part fails, names the failures last."""
import collections
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from rat.verifier import failing_lines, failing_name

ROOT = Path(__file__).resolve().parent.parent
BUN = """#!/bin/sh
[ "$2" = "$BROKEN" ] || exit 0
[ "$2" = lint ] && echo "src/a.ts(3,5): error TS2322: Type 'x' is wrong"
[ "$2" = test ] && printf 'ok 1 - fine\\nnot ok 2 - a route answers\\n'
exit 1
"""


def _script(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8")
    path.chmod(0o755)


@pytest.fixture
def project(tmp_path, monkeypatch):
    """A project with the real script, a `bun` that fails at $BROKEN and a `uv` that runs this Python."""
    for name in ("tools", "tests", "bin"):
        (tmp_path / name).mkdir()
    shutil.copy(ROOT / "tools" / "check.sh", tmp_path / "tools" / "check.sh")
    (tmp_path / "pytest.ini").write_text("[pytest]\n", encoding="utf-8")
    _script(tmp_path / "bin" / "bun", BUN)
    _script(tmp_path / "bin" / "uv", f'#!/bin/sh\nshift 3\nexec "{sys.executable}" "$@"\n')
    monkeypatch.setenv("PATH", f"{tmp_path / 'bin'}{os.pathsep}{os.environ['PATH']}")
    return tmp_path


def _check(project: Path) -> subprocess.CompletedProcess:
    return subprocess.run([str(project / "tools" / "check.sh")], cwd=project, text=True, check=False,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)


def test_every_test_file_of_rat_runs_once(project):
    names = sorted(p.name for p in (ROOT / "tests").glob("test_*.py"))
    for name in names:
        (project / "tests" / name).touch()
    _script(project / "bin" / "uv", f'#!/bin/sh\nfor a; do printf "%s\\t" "$a"; done >"{project}/part.$$"\n')
    assert _check(project).returncode == 0
    runs = collections.defaultdict(list)  # file -> the -k of each part it is in
    for part in project.glob("part.*"):
        args = part.read_text(encoding="utf-8").rstrip("\t").split("\t")
        only = args[args.index("-k") + 1] if "-k" in args else ""
        for arg in args:
            if arg.startswith("tests/"):
                runs[Path(arg).name].append(only)
    assert sorted(runs) == names
    for name, only in runs.items():  # one part has it all, or two have "x" and "not x"
        whole = only == [""]
        halves = len(only) == 2 and "not " + min(only, key=len) == max(only, key=len)
        assert whole or halves, (name, only)


@pytest.mark.parametrize("broken, named", [
    ("", set()),
    ("lint", {"src/a.ts(3,5): error TS2322: Type 'x' is wrong"}),
    ("test", {"a route answers"}),
    ("pytest", {"tests/test_b.py::test_b"}),
    ("import", {"tests/test_b.py"}),
])
def test_a_failing_part_fails_the_check_and_is_named_last(project, monkeypatch, broken, named):
    monkeypatch.setenv("BROKEN", broken)
    body = {"pytest": "def test_b(): assert 0", "import": "import no_such_module"}.get(broken, "def test_b(): pass")
    (project / "tests" / "test_a.py").write_text("def test_a(): pass\n", encoding="utf-8")
    (project / "tests" / "test_b.py").write_text(body + "\n", encoding="utf-8")
    done = _check(project)
    assert (done.returncode == 0) == (not broken), done.stdout
    last = "\n".join(done.stdout.splitlines()[-len(named):]) if named else ""
    assert {failing_name(line) for line in failing_lines(last)} == named


def test_a_part_that_dies_without_a_word_fails_the_check(project):
    (project / "tests" / "test_a.py").write_text("import os\nos._exit(7)\n", encoding="utf-8")
    assert _check(project).returncode != 0


FLAKY = """import pathlib, pytest
@pytest.mark.parametrize("name", {names})
def test_late(name):
    seen = pathlib.Path(__file__).with_name(name + ".seen")
    if not seen.exists():
        seen.touch()
        raise AssertionError("too slow - this time")
"""


def test_a_test_that_passes_on_a_second_try_is_named_and_does_not_fail_the_check(project):
    (project / "tests" / "test_a.py").write_text(FLAKY.format(names=["a b"]), encoding="utf-8")
    done = _check(project)
    assert done.returncode == 0, done.stdout
    assert done.stdout.splitlines()[-1] == "passed on a second try: tests/test_a.py::test_late[a b]"


def test_only_the_test_that_fails_twice_is_named_as_failed(project):
    (project / "tests" / "test_a.py").write_text(FLAKY.format(names=["x"]), encoding="utf-8")
    (project / "tests" / "test_b.py").write_text("def test_b(): assert 0\n", encoding="utf-8")
    done = _check(project)
    last = "\n".join(done.stdout.splitlines()[-2:])
    assert done.returncode != 0 and {failing_name(ln) for ln in failing_lines(last)} == {"tests/test_b.py::test_b"}
    assert "passed on a second try: tests/test_a.py::test_late[x]" in last


def test_many_failures_get_no_second_try(project):
    (project / "tests" / "test_a.py").write_text(FLAKY.format(names=list("abcdef")), encoding="utf-8")
    done = _check(project)
    assert done.returncode != 0 and "second try" not in done.stdout


def test_a_second_try_does_not_hide_a_part_that_died(project):
    (project / "tests" / "test_proof.py").write_text(FLAKY.format(names=["x"]).replace("test_late", "test_the_late"), encoding="utf-8")
    (project / "tests" / "test_a.py").write_text("import os\nos._exit(7)\n", encoding="utf-8")
    assert _check(project).returncode != 0


def test_the_tests_get_the_git_behind_apples_launcher(project):
    _script(project / "bin" / "xcrun", f'#!/bin/sh\necho "{project}/real/git"\n')
    (project / "real").mkdir()
    _script(project / "real" / "git", "#!/bin/sh\necho the real one\n")
    _script(project / "bin" / "uv", f'#!/bin/sh\ngit >"{project}/git.txt"\n')
    (project / "tests" / "test_a.py").touch()
    _check(project)
    assert (project / "git.txt").read_text(encoding="utf-8") == "the real one\n"
