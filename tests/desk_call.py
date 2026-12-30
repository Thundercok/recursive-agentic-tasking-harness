"""Run a Web Desk route (rat/desk) in this process, from the checkout, as the server runs it."""
from __future__ import annotations

import json
import os
from contextlib import contextmanager
from pathlib import Path

from rat import desk

ROOT = Path(__file__).resolve().parents[1]


@contextmanager
def _env(values: dict[str, str]):
    saved = {k: os.environ.get(k) for k in values}
    os.environ.update(values)
    try:
        yield
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def desk_text(route: str, payload: dict | None = None, *, state: Path | None = None,
              env: dict[str, str] | None = None) -> str:
    """What the route printed. `state` is RAT_STATE_DIR; the working folder is the checkout, as the server's."""
    values = {**({"RAT_STATE_DIR": str(state)} if state is not None else {}), **(env or {})}
    cwd = Path.cwd()
    os.chdir(ROOT)
    try:
        with _env(values):
            return desk.run(route, dict(payload or {}))
    finally:
        os.chdir(cwd)


def desk_json(route: str, payload: dict | None = None, *, state: Path | None = None,
              env: dict[str, str] | None = None) -> dict:
    """The JSON object of the last line the route printed: what the server reads."""
    return json.loads(desk_text(route, payload, state=state, env=env).strip().splitlines()[-1])
