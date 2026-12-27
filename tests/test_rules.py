"""rules: what a project never wants to see in a change, checked by code on the added lines."""
from __future__ import annotations

import json
import time

import pytest

from rat.rules import Rule, RulesError, hits_in_diff, hits_in_project, load_rules, rule_errors, save_rules


def _diff(path, *lines, start=1):
    body = "".join(f"{ln}\n" for ln in lines)
    return f"diff --git a/{path} b/{path}\n--- a/{path}\n+++ b/{path}\n@@ -{start},1 +{start},9 @@\n{body}"


PRINT = Rule("pattern", "**/*.py", r"\bprint\(", "no print")


def test_only_added_lines_count():
    diff = _diff("a.py", " print(1)", "-print(2)", "+x = 1")
    assert hits_in_diff([PRINT], diff) == []
    assert hits_in_diff([PRINT], _diff("a.py", "+print(2)")) == ["a.py:1: no print"]


def test_line_numbers_are_of_the_new_file():
    diff = _diff("a.py", " a", "-b", "+c", " d", "+print(1)", start=10) + "@@ -40,1 +43,2 @@\n z\n+print(2)\n"
    assert hits_in_diff([PRINT], diff) == ["a.py:13: no print", "a.py:44: no print"]


def test_an_added_line_that_looks_like_a_header_is_a_line():
    assert hits_in_diff([Rule("pattern", "**", "x", "no x")], _diff("a.sql", "+++ x", "+x")) == ["a.sql:1: no x", "a.sql:2: no x"]


@pytest.mark.parametrize("files, path, hit", [
    ("src/**/*.py", "src/a.py", True), ("src/**/*.py", "src/b/c.py", True), ("src/**/*.py", "lib/a.py", False),
    ("**/*.py", "a.py", True), ("*.py", "a.py", True), ("*.py", "b/a.py", False), ("src/**", "src/x/y.ts", True),
    ("**", "any/thing", True), ("src/a.py", "src/a.py", True), ("src/a.py", "src/axpy", False),
    ("src/[ab].py", "src/b.py", True), ("src/{a,b}.py", "src/b.py", True),
])
def test_the_file_glob_limits_the_rule(files, path, hit):
    assert bool(hits_in_diff([Rule("pattern", files, "bad", "m")], _diff(path, "+bad"))) is hit


@pytest.mark.parametrize("path, line, hit", [
    ("x.py", "import a.b", True), ("x.py", "from a.b import c", True), ("x.py", "from a.b.c import d", True),
    ("x.py", "import a.bc", False), ("x.py", "from a import b", True), ("x.py", "import os, a.b as z", True),
    ("x.py", "    from a.b import c", True), ("x.py", "# import a.b", False), ("x.py", "from a import bc", False),
    ("x.ts", 'import { c } from "a/b"', True), ("x.js", "const c = require('a/b')", True), ("x.ts", 'import "a/b/c"', True),
    ("x.ts", 'import c from "a/bc"', False), ("x.ts", 'await import("a/b")', True),
])
def test_an_import_rule_reads_python_and_js(path, line, hit):
    name = "a.b" if path.endswith(".py") else "a/b"
    assert bool(hits_in_diff([Rule("import", "**", name, "m")], _diff(path, "+" + line))) is hit


def test_a_missing_file_is_no_rules_and_a_saved_one_comes_back(tmp_path):
    assert load_rules(tmp_path) == []
    save_rules(tmp_path, [PRINT])
    assert load_rules(tmp_path) == [PRINT] and (tmp_path / ".rat/rules.json").is_file()


@pytest.mark.parametrize("text", [
    "{", '"x"', "[1]", '{"rules": [{"kind": "pattern"}]}',
    json.dumps({"rules": [{"kind": "pattern", "files": "**", "match": "(", "message": "m"}]}),
    json.dumps({"rules": [{"kind": "pattern", "files": "**", "match": 3, "message": "m"}]}),
])
def test_an_unreadable_file_is_an_error(tmp_path, text):
    (tmp_path / ".rat").mkdir()
    (tmp_path / ".rat/rules.json").write_text(text)
    with pytest.raises(RulesError, match="rules.json"):
        load_rules(tmp_path)


@pytest.mark.parametrize("rule", [
    Rule("pattern", "**", ".*", "m"), Rule("pattern", "**", "", "m"), Rule("pattern", "**", "(", "m"),
    Rule("pattern", "**", "x", " "), Rule("size", "**", "x", "m"), Rule("pattern", "", "x", "m"),
    Rule("import", "**", "", "m"),
])
def test_a_bad_rule_is_refused(rule):
    assert rule_errors(rule)


def test_a_good_rule_has_no_errors():
    assert rule_errors(PRINT) == [] and rule_errors(Rule("import", "src/**", "a.b", "m")) == []


def test_rules_work_in_a_subfolder_project():
    diff = _diff("web/src/a.py", "+bad") + _diff("other/src/a.py", "+bad")
    assert hits_in_diff([Rule("pattern", "src/*.py", "bad", "m")], diff, prefix="web/") == ["src/a.py:1: m"]


def test_a_very_long_line_is_skipped():
    slow = Rule("pattern", "**", r"(a+)+$", "m")
    t = time.monotonic()
    assert hits_in_diff([slow], _diff("a.js", "+" + "a" * 5000 + "b")) == []
    assert time.monotonic() - t < 1


def test_hits_in_project_reads_the_files_git_knows(tmp_path):
    import subprocess
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    (tmp_path / ".gitignore").write_text("out\n")
    (tmp_path / "out").mkdir()
    (tmp_path / "out/a.py").write_text("print(1)\n")
    (tmp_path / "a.py").write_text("x = 1\nprint(1)\n")
    (tmp_path / "b.bin").write_bytes(b"\xff\x00print(")
    assert hits_in_project(PRINT, tmp_path) == ["a.py:2: no print"]


@pytest.mark.parametrize("match", ["(a+)+$", r"(?:x\w*)*y", r"(\s*,)*?"])
def test_a_regex_that_can_hang_is_refused(match):
    assert rule_errors(Rule("pattern", "**", match, "m"))


def test_the_rules_file_does_not_break_its_own_rule():
    assert hits_in_diff([Rule("pattern", "**", "bad", "m")], _diff(".rat/rules.json", "+bad")) == []


@pytest.mark.parametrize("match", ["(a|a)+$", "(?:ab|a)*c", r"(\w{1,5})+$", "(a?)+b"])
def test_a_choice_inside_an_endless_repeat_is_refused(match):
    assert rule_errors(Rule("pattern", "**", match, "m"))


@pytest.mark.parametrize("match", [r"\bprint\(", "(?:foo|bar)=", r"[ab]+", r"(?:\d\d)+x", r"console\.(log|warn)\(.*\)"])
def test_common_patterns_are_allowed(match):
    assert rule_errors(Rule("pattern", "**", match, "m")) == []


def test_a_line_just_under_the_limit_is_quick():
    line = "+print(" + "," * 480 + "x"
    t = time.monotonic()
    hits_in_diff([Rule("pattern", "**", r"print\(.*,.*,.*\)$", "m")], _diff("a.py", line, "+print(" + "," * 1900))
    assert time.monotonic() - t < 0.3


def test_rules_added_at_once_from_many_threads_are_all_kept(tmp_path):
    from concurrent.futures import ThreadPoolExecutor

    from rat.rules import add_rule
    rules = [Rule("pattern", "**/*.py", rf"\bbad{i}\b", f"no bad{i}") for i in range(24)]
    with ThreadPoolExecutor(max_workers=8) as pool:
        added = list(pool.map(lambda r: add_rule(tmp_path, r), rules))
    assert all(added)
    assert sorted(load_rules(tmp_path), key=lambda r: r.match) == sorted(rules, key=lambda r: r.match)
    assert add_rule(tmp_path, rules[0]) is False  # already there
    assert not list((tmp_path / ".rat").glob("*.lock")), "a lock file was left in the project"
