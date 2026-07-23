"""Runtime events as one JSON line each, so a turn running in its own process can report to any shell that tails it.

A turn host writes with `EventWriter`; the shell reads with `EventReader`, which keeps its byte offset and only ever
returns whole lines (a line still being written is left for the next read).
"""
from __future__ import annotations

import dataclasses
import importlib
import json
import os
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from rat.runtime import RuntimeEvent

_DC, _PATH, _TUPLE, _SET, _NS = "__dc__", "__path__", "__tuple__", "__set__", "__ns__"


def _enc(v: Any) -> Any:
    if dataclasses.is_dataclass(v) and not isinstance(v, type):
        cls = type(v)
        out: dict[str, Any] = {_DC: f"{cls.__module__}:{cls.__qualname__}"}
        for f in dataclasses.fields(v):
            out[f.name] = _enc(getattr(v, f.name))
        return out
    if isinstance(v, Path):
        return {_PATH: str(v)}
    if isinstance(v, SimpleNamespace):  # an outcome a caller stands in for the agent with
        return {_NS: {k: _enc(x) for k, x in vars(v).items()}}
    if isinstance(v, tuple):
        return {_TUPLE: [_enc(x) for x in v]}
    if isinstance(v, (set, frozenset)):
        return {_SET: [_enc(x) for x in v]}
    if isinstance(v, list):
        return [_enc(x) for x in v]
    if isinstance(v, dict):
        return {str(k): _enc(x) for k, x in v.items()}
    if v is None or isinstance(v, (str, int, float, bool)):
        return v
    return repr(v)  # anything else (an exception object, say) survives as its text


def _class(name: str) -> type:
    mod, _, qual = name.partition(":")
    if not (mod == "rat" or mod.startswith("rat.")):  # an event file names only RAT's own classes
        raise ValueError(f"not a RAT class: {name}")
    obj: Any = importlib.import_module(mod)
    for part in qual.split("."):
        obj = getattr(obj, part)
    if not (isinstance(obj, type) and dataclasses.is_dataclass(obj)):
        raise ValueError(f"not a dataclass: {name}")
    return obj


def _dec(v: Any) -> Any:
    if isinstance(v, list):
        return [_dec(x) for x in v]
    if not isinstance(v, dict):
        return v
    if _PATH in v:
        return Path(v[_PATH])
    if _TUPLE in v:
        return tuple(_dec(x) for x in v[_TUPLE])
    if _SET in v:
        return set(_dec(x) for x in v[_SET])
    if _NS in v:
        return SimpleNamespace(**{k: _dec(x) for k, x in v[_NS].items()})
    if _DC in v:
        cls = _class(v[_DC])
        fields = {f.name: f for f in dataclasses.fields(cls)}
        vals = {k: _dec(x) for k, x in v.items() if k in fields}
        obj = cls(**{k: x for k, x in vals.items() if fields[k].init})
        for k, x in vals.items():
            if not fields[k].init:
                object.__setattr__(obj, k, x)
        return obj
    return {k: _dec(x) for k, x in v.items()}


def to_json(ev: RuntimeEvent) -> dict:
    return _enc(ev)


def from_json(d: dict) -> RuntimeEvent:
    return _dec(d)


class EventWriter:
    """Appends one JSON line per event and flushes it, so a reader in another process sees it at once."""

    def __init__(self, path: Path) -> None:
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        self._fh = path.open("a", encoding="utf-8")

    def emit(self, ev: RuntimeEvent) -> None:
        self._fh.write(json.dumps(to_json(ev), ensure_ascii=False) + "\n")
        self._fh.flush()
        os.fsync(self._fh.fileno())

    def close(self) -> None:
        self._fh.close()


class EventReader:
    """Reads the events written since the last call; a partial last line waits for its newline."""

    def __init__(self, path: Path, offset: int = 0) -> None:
        self.path = path
        self.offset = offset

    def read_new(self) -> list[RuntimeEvent]:
        try:
            with self.path.open("rb") as fh:
                fh.seek(self.offset)
                data = fh.read()
        except FileNotFoundError:
            return []
        end = data.rfind(b"\n")
        if end < 0:
            return []
        self.offset += end + 1
        return [from_json(json.loads(ln)) for ln in data[: end + 1].splitlines() if ln.strip()]
