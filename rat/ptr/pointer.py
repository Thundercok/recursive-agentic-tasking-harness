"""Pointer grammar. Pure.

    ptr://blob/<oid>[#L<a>-<b> | #sym=<name>]
    ptr://tree/<oid>[/<entry-name>...]
    ptr://repo/<path>[#L<a>-<b> | #sym=<name>]@<gitsha | wt>
    ptr://ref/<name>[@<oid>]                  @oid: pinned to what the sender saw
    ptr://derived/<fn>/v<n>/<oid>

<oid> may be a prefix (sha256: and at least 8 hex characters). ptr://agent/... is reserved for a later version.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

from rat.ptr.errors import PtrError

PtrScheme = Literal["blob", "tree", "repo", "ref", "derived"]
SCHEMES: tuple[str, ...] = ("blob", "tree", "repo", "ref", "derived")
OID_RE = re.compile(r"^sha256:[0-9a-f]{8,64}$")
_LINES_RE = re.compile(r"^L(\d+)-(\d+)$")
_SYM_RE = re.compile(r"^sym=([^\s#@/]+)$")
_GITSHA_RE = re.compile(r"^[0-9a-f]{4,40}$")
_DERIVED_RE = re.compile(r"^([a-z][a-z0-9_-]*)/v(\d+)/(.+)$")
_REF_RE = re.compile(r"^[a-z0-9][a-z0-9._-]*(/[a-z0-9._-]+)*$")


@dataclass(frozen=True)
class Pointer:
    scheme: PtrScheme
    target: str                 # oid | repo path | ref name | "fn/vN/oid" | "oid/entry/..."
    lines: tuple[int, int] | None = None
    symbol: str | None = None
    at: str | None = None       # gitsha | "wt" (repo) or pinned oid (ref)


def _bad(text: str, why: str) -> PtrError:
    return PtrError("BAD_PTR", f"{why}: {text!r}")


def _fragment(text: str, frag: str) -> tuple[tuple[int, int] | None, str | None]:
    if m := _LINES_RE.match(frag):
        a, b = int(m.group(1)), int(m.group(2))
        if a < 1 or b < a:
            raise _bad(text, "a line range is 1-based and ends at or after its start")
        return (a, b), None
    if m := _SYM_RE.match(frag):
        return None, m.group(1)
    raise _bad(text, "a fragment is #L<a>-<b> or #sym=<name>")


def _oid(text: str, value: str) -> str:
    if not OID_RE.match(value):
        raise _bad(text, "not an object id (sha256: and at least 8 hex characters)")
    return value


def _split_at(text: str, rest: str, scheme: str) -> tuple[str, str | None]:
    if "@" not in rest:
        if scheme == "repo":
            raise _bad(text, "a repo pointer ends in @<gitsha> or @wt")
        return rest, None
    rest, _, at = rest.rpartition("@")
    if scheme == "repo" and at != "wt" and not _GITSHA_RE.match(at):
        raise _bad(text, "a repo pointer ends in @<gitsha> or @wt")
    if scheme == "ref":
        _oid(text, at)
    return rest, at


def _check_target(text: str, scheme: str, target: str) -> None:
    if not target or any(c.isspace() for c in target):
        raise _bad(text, "empty target or whitespace in it")
    if scheme == "blob":
        _oid(text, target)
    elif scheme == "tree":
        oid, *names = target.split("/")
        _oid(text, oid)
        if any(not n for n in names):
            raise _bad(text, "empty tree entry name")
    elif scheme == "ref" and (len(target) > 200 or not _REF_RE.match(target)):
        raise _bad(text, "bad ref name")
    elif scheme == "derived":
        m = _DERIVED_RE.match(target)
        if not m:
            raise _bad(text, "a derived pointer is ptr://derived/<fn>/v<n>/<oid>")
        _oid(text, m.group(3))
    elif scheme == "repo" and target.startswith("/"):
        raise _bad(text, "a repo path is relative to the repo")


def parse_pointer(text: str) -> Pointer:
    """Strict parse; raises PtrError("BAD_PTR")."""
    s = text.strip()
    if not s.startswith("ptr://"):
        raise _bad(text, "a pointer starts with ptr://")
    scheme, _, rest = s[len("ptr://"):].partition("/")
    if scheme == "agent":
        raise _bad(text, "ptr://agent/ is not in this version")
    if scheme not in SCHEMES or not rest:
        raise _bad(text, f"scheme must be one of {', '.join(SCHEMES)}")
    lines = symbol = at = None
    if scheme in ("repo", "ref"):
        rest, at = _split_at(text, rest, scheme)
    if "#" in rest:
        if scheme not in ("blob", "repo"):
            raise _bad(text, "only blob and repo pointers take #L or #sym")
        rest, _, frag = rest.partition("#")
        lines, symbol = _fragment(text, frag)
    _check_target(text, scheme, rest)
    return Pointer(scheme, rest, lines, symbol, at)  # type: ignore[arg-type]


def format_pointer(p: Pointer) -> str:
    """Canonical text: parse_pointer(format_pointer(p)) == p."""
    frag = f"#L{p.lines[0]}-{p.lines[1]}" if p.lines else f"#sym={p.symbol}" if p.symbol else ""
    return f"ptr://{p.scheme}/{p.target}{frag}" + (f"@{p.at}" if p.at else "")
