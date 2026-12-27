"""Rules of a project, checked by code on the lines a turn added. Kept in the project's `.rat/rules.json`.

A rule says what must not be added, never what must be there, so it can be judged from the diff alone."""
from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import threading
import unicodedata
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import asdict, dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from rat.jsonio import file_lock
from rat.worktree import _git

MAX_LINE = 500  # a longer line is generated code, and a slow regex could hang the turn on it
_MAX_FILE = 1_000_000
_OWN = ".rat/"  # the rules file itself holds every pattern
_MAX_CORRECTION = 240  # a longer message is a task, not a correction
# "don't use X" said to the agent, at the start of a sentence or clause: not "I don't know" or "users never read it".
_CORRECTION = re.compile(
    r"""(?:^|[.,;:!?\n]\s*|\b(?:and|but|please|pls|so|ok|okay|no|then|just)\s+)
        (?:don['’]?t|do\s+not|never|(?:stop|quit|avoid)\s+\w+ing)\s+(?!(?:mind|worry|know|care|think)\b)\w
      | \b(?:must\s+not|should\s+not|shouldn['’]t|no\s+more)\s+\w
      | (?:^|\s)(?:đừng(?!\s+lo\b)|cấm)\s+\w
      | (?:^|\s)không\s+được\s+(?:dùng|xài|thêm|viết|in|import|gọi|sửa|xoá|xóa|tạo|để)\b""",
    re.I | re.X,
)


@dataclass(frozen=True)
class Rule:
    kind: Literal["pattern", "import"]
    files: str  # glob on the path inside the project
    match: str  # a regex, or the imported module
    message: str


class RulesError(Exception):
    """The rules file cannot be used; nothing is known about the change."""


def rules_file(workdir: Path) -> Path:
    return workdir / ".rat" / "rules.json"


def load_rules(workdir: Path) -> list[Rule]:
    fp = rules_file(workdir)
    try:
        text = fp.read_text(encoding="utf-8")
    except FileNotFoundError:
        return []
    except (OSError, UnicodeDecodeError) as exc:
        raise RulesError(f".rat/rules.json: {exc}") from exc
    try:
        rules = [Rule(**{k: row[k] for k in ("kind", "files", "match", "message")}) for row in json.loads(text)["rules"]]
    except (ValueError, KeyError, TypeError) as exc:
        raise RulesError(f".rat/rules.json: {type(exc).__name__} {exc}") from exc
    for n, rule in enumerate(rules, 1):
        if errors := rule_errors(rule):
            raise RulesError(f".rat/rules.json, rule {n}: {errors[0]}")
    return rules


def save_rules(workdir: Path, rules: Sequence[Rule]) -> None:
    fp = rules_file(workdir)
    fp.parent.mkdir(parents=True, exist_ok=True)
    # A temp name per writer: two shells adding a rule at once shared `.rat/rules.tmp`, and one crashed on the rename.
    tmp = fp.with_name(f".{fp.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    try:
        tmp.write_text(json.dumps({"rules": [asdict(r) for r in rules]}, ensure_ascii=False, indent=2) + "\n",
                       encoding="utf-8")
        os.replace(tmp, fp)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def _lock_file(fp: Path) -> Path:
    """Outside the project: a `.rat/rules.json.lock` would show up in the user's git status."""
    d = Path(tempfile.gettempdir()) / "rat-locks"
    d.mkdir(exist_ok=True)
    return d / (hashlib.sha1(os.path.abspath(fp).encode()).hexdigest()[:16] + ".lock")


def add_rule(workdir: Path, rule: Rule) -> bool:
    """Append `rule` unless it is there already; False when it was. The file is read again under a lock: saving a
    list read before the agent call and the y/N question lost a rule another shell kept meanwhile."""
    fp = rules_file(workdir)
    with file_lock(fp, _lock_file(fp)):
        rules = load_rules(workdir)
        if rule in rules:
            return False
        save_rules(workdir, [*rules, rule])
        return True


def remove_rule(workdir: Path, rule: Rule) -> bool:
    """Remove `rule` (by value, not by its place in a list read earlier); False when it is not there."""
    fp = rules_file(workdir)
    with file_lock(fp, _lock_file(fp)):
        rules = load_rules(workdir)
        if rule not in rules:
            return False
        rules.remove(rule)
        save_rules(workdir, rules)
        return True


def rule_errors(rule: Rule) -> list[str]:
    """Why the rule cannot be used; empty when it can."""
    if not all(isinstance(v, str) for v in asdict(rule).values()):
        return ["every field must be text"]
    errors = [f"{name} is empty" for name in ("files", "match", "message") if not getattr(rule, name).strip()]
    if rule.kind not in ("pattern", "import"):
        errors.append(f"unknown kind {rule.kind!r}")
    if errors:
        return errors
    try:
        _glob(rule.files)
    except re.error as exc:
        errors.append(f"bad files glob: {exc}")
    if rule.kind == "pattern":
        try:
            rx = re.compile(rule.match)
        except re.error as exc:
            return [*errors, f"bad regex: {exc}"]
        if rx.search(""):
            errors.append("the regex matches every line")
        elif _may_hang(rule.match):
            errors.append("the regex has a repeat or a choice inside an endless repeat, which can take forever")
    return errors


def _may_hang(pattern: str) -> bool:
    """Something that can match in several ways inside an endless repeat, like (a+)+ or (a|ab)*: its time can double with every character."""
    from re import _constants as c  # type: ignore[attr-defined]
    from re import _parser  # type: ignore[attr-defined]

    def walk(node: Any, inside: bool) -> bool:
        if isinstance(node, _parser.SubPattern):
            return any(walk(item, inside) for item in node.data)
        if isinstance(node, tuple) and len(node) == 2 and node[0] in (c.MAX_REPEAT, c.MIN_REPEAT):
            low, high, body = node[1]
            return inside and low != high or walk(body, inside or high is c.MAXREPEAT)
        if inside and isinstance(node, tuple) and node and node[0] is c.BRANCH:
            return True
        return isinstance(node, (tuple, list)) and any(walk(item, inside) for item in node)

    return walk(_parser.parse(pattern), False)


@lru_cache(maxsize=256)
def _glob(glob: str) -> re.Pattern[str]:
    """`*` stays inside a folder, `**` does not, `{a,b}` is either."""
    out, i, depth = "", 0, 0
    glob = glob.removeprefix("./")
    while i < len(glob):
        ch = glob[i]
        if glob.startswith("**/", i):
            out, i = out + "(?:.*/)?", i + 3
            continue
        if glob.startswith("**", i):
            out, i = out + ".*", i + 2
            continue
        end = glob.find("]", i + 2) if ch == "[" else -1
        if end > 0:
            body = glob[i + 1:end].replace("\\", "\\\\")
            out, i = f"{out}[{'^' + body[1:] if body[0] == '!' else body}]", end + 1
            continue
        if ch == "{" and "}" in glob[i:]:
            out, depth = out + "(?:", depth + 1
        elif ch == "}" and depth:
            out, depth = out + ")", depth - 1
        elif ch == "," and depth:
            out += "|"
        else:
            out += {"*": "[^/]*", "?": "[^/]"}.get(ch, re.escape(ch))
        i += 1
    return re.compile(out)


@lru_cache(maxsize=256)
def _import_regex(name: str, python: bool) -> re.Pattern[str]:
    mod = re.escape(name)
    if not python:
        return re.compile(rf"""(?:\bfrom\s*|\brequire\(\s*|\bimport\s*\(?\s*)["']{mod}(?:/[^"']*)?["']""")
    parent, _, last = name.rpartition(".")
    ways = [rf"from\s+{mod}(?:\.[\w.]+)?\s+import\b", rf"import\s+(?:[^#]*,\s*)?{mod}(?![\w])"]
    if parent:
        ways.append(rf"from\s+{re.escape(parent)}\s+import\b[^#]*\b{re.escape(last)}\b")
    return re.compile(rf"^\s*(?:{'|'.join(ways)})")


def _breaks(rule: Rule, path: str, line: str) -> bool:
    if path.startswith(_OWN) or len(line) > MAX_LINE or not _glob(rule.files).fullmatch(path):
        return False
    if rule.kind == "import":
        return bool(_import_regex(rule.match, path.endswith((".py", ".pyi"))).search(line))
    return bool(re.search(rule.match, line))


def _hits(rules: Sequence[Rule], lines: Iterable[tuple[str, int, str]]) -> list[str]:
    return [f"{path}:{n}: {r.message}" for path, n, line in lines for r in rules if _breaks(r, path, line)]


def is_correction_prompt(text: str) -> bool:
    """Does this short message tell the agent what not to do? Free: words only, no model."""
    t = unicodedata.normalize("NFC", text).strip()
    return 0 < len(t) <= _MAX_CORRECTION and t[0] not in "/!" and bool(_CORRECTION.search(t))


def takes_back(before: str, now: str) -> bool:
    """Does the diff `now` remove a line that the diff `before` added? Blank lines and lone brackets do not count."""
    added = {text.strip() for _path, _n, text in _added(before)}
    return any(text in added and re.search(r"\w", text) for text in _removed(now))


def _removed(diff: str) -> Iterator[str]:
    in_header = True
    for ln in diff.split("\n"):
        if ln.startswith(("diff --git ", "@@")):
            in_header = ln.startswith("diff")
        elif not in_header and ln.startswith("-"):
            yield ln[1:].strip()


def _added(diff: str) -> Iterator[tuple[str, int, str]]:
    """(path, line number in the new file, text) of every added line."""
    path, number, in_header = "", 0, True
    for ln in diff.split("\n"):
        if ln.startswith("diff --git "):
            path, in_header = "", True
        elif ln.startswith("@@"):
            in_header = False
            found = re.search(r"\+(\d+)", ln)
            number = int(found.group(1)) if found else 1
        elif in_header:
            if ln.startswith("+++ "):
                path = ln[4:].rstrip("\t\r").strip('"').removeprefix("b/")
        elif ln.startswith("+"):
            yield path, number, ln[1:].rstrip("\r")
            number += 1
        elif not ln.startswith(("-", "\\")):
            number += 1


def hits_in_diff(rules: Sequence[Rule], diff: str, prefix: str = "") -> list[str]:
    """"path:line: message" for each added line that breaks a rule. `prefix` is the project's folder inside the repo."""
    return _hits(rules, ((p.removeprefix(prefix), n, ln) for p, n, ln in _added(diff) if p.startswith(prefix)))


def project_prefix(workdir: Path) -> str:
    return _git(workdir, "rev-parse", "--show-prefix").stdout.rstrip("\n")


def hits_in_project(rule: Rule, workdir: Path) -> list[str]:
    """The same, over every line of the files git knows or would add."""
    def lines() -> Iterator[tuple[str, int, str]]:
        for path in _git(workdir, "ls-files", "-z", "-co", "--exclude-standard").stdout.split("\0"):
            fp = workdir / path
            try:
                if not path or not _glob(rule.files).fullmatch(path) or fp.stat().st_size > _MAX_FILE:
                    continue
                text = fp.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                continue
            yield from ((path, n, ln) for n, ln in enumerate(text.split("\n"), 1))

    return _hits([rule], lines())
