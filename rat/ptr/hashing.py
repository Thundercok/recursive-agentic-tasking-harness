"""Content addressing: blob kinds, normalization, canonical JSON and object ids. Pure, no I/O.

An id is "sha256:" + hex(sha256(<type> NUL <canonical bytes>)), like git's object header, so a blob and a tree with equal
bytes never share an id. The stored bytes are the normalized ones, so equal content always gets the same id.
"""
from __future__ import annotations

import hashlib
import json
import re
from typing import Literal

from rat.ptr.errors import PtrError

ObjType = Literal["blob", "tree", "derived"]
Kind = Literal["code", "text", "log", "json", "patch", "trace", "bytes"]
KINDS: tuple[str, ...] = ("code", "text", "log", "json", "patch", "trace", "bytes")
ALGO = "sha256"
PREFIX = ALGO + ":"
ANSI_RE = re.compile(rb"\x1b\[[0-9;?]*[ -/]*[@-~]")
_OID_RE = re.compile(r"^sha256:[0-9a-f]{64}$")
_SCRUB = (
    (re.compile(rb"\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?"), b"<time>"),
    (re.compile(rb"\b\d\d:\d\d:\d\d(?:[.,]\d+)?\b"), b"<time>"),
    (re.compile(rb"\b0x[0-9a-fA-F]{6,}\b"), b"<addr>"),
    (re.compile(rb"\b(pid[=: ]\s*)\d+", re.IGNORECASE), rb"\1<pid>"),
    (re.compile(rb"(/(?:private/)?(?:tmp|var/folders)/)[^\s:'\"]+"), rb"\1<tmp>"),
)


def _lf(data: bytes) -> bytes:
    data.decode("utf-8")  # UnicodeDecodeError: the caller stores the bytes as kind "bytes" instead
    return data.replace(b"\r\n", b"\n").replace(b"\r", b"\n")


def _text(data: bytes) -> bytes:
    lines = [ln.rstrip() for ln in _lf(data).split(b"\n")]
    while lines and not lines[-1]:
        lines.pop()
    return b"\n".join(lines) + b"\n" if lines else b""


def canonical_json(value: object) -> bytes:
    """Sorted keys, no spaces, UTF-8, no NaN: one byte string per value."""
    try:
        return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()
    except ValueError as exc:
        raise PtrError("BAD_INPUT", f"not canonical JSON: {exc}") from exc


def _parse_json(data: bytes) -> object:
    try:
        return json.loads(data.decode("utf-8"))
    except ValueError as exc:
        raise PtrError("BAD_INPUT", f"invalid JSON: {exc}") from exc


def normalize(data: bytes, kind: str) -> bytes:
    """The bytes stored for `data` of `kind`. Raises UnicodeDecodeError for non-UTF-8 text kinds."""
    if kind in ("code", "patch"):
        return _lf(data)
    if kind == "text":
        return _text(data)
    if kind == "log":
        return _text(ANSI_RE.sub(b"", data))
    if kind == "json":
        return canonical_json(_parse_json(data))
    if kind == "trace":
        rows = [canonical_json(_parse_json(ln)) for ln in _lf(data).split(b"\n") if ln.strip()]
        return b"\n".join(rows)
    if kind == "bytes":
        return bytes(data)
    raise PtrError("BAD_INPUT", f"unknown kind {kind!r}; use one of {', '.join(KINDS)}")


def scrub(data: bytes) -> bytes:
    """A log with timestamps, addresses, PIDs and temp paths masked (the derived "scrub" view; never the stored log)."""
    for pattern, repl in _SCRUB:
        data = pattern.sub(repl, data)
    return data


def object_id(obj_type: str, canonical: bytes) -> str:
    return PREFIX + hashlib.sha256(obj_type.encode() + b"\0" + canonical).hexdigest()


def tree_canonical(entries: list[tuple[str, str, str]]) -> bytes:
    return canonical_json({"entries": [[name, kind, oid] for name, kind, oid in entries]})


def derived_canonical(fn: str, fn_version: int, model: str, params: dict, inputs: list[str]) -> bytes:
    return canonical_json({"fn": fn, "fn_version": fn_version, "model": model, "params": params, "inputs": list(inputs)})


def short_id(oid: str, length: int = 12) -> str:
    """"sha256:9f2c1a0b3d4e": the prefix shown in prompts and cards."""
    return PREFIX + oid.removeprefix(PREFIX)[:length]


def is_oid(s: str) -> bool:
    return bool(_OID_RE.match(s))
