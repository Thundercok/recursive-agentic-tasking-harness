"""`python -m rat.desk --serve`: one long-lived process that runs Web Desk routes, so each request does not pay
Python's start and rat's imports again (rat.engine ~210 ms, rat.line ~110 ms, rat.store ~80 ms per spawn).

Protocol, one JSON object per line. The server writes `{"id": n, "route": "<module>.<function>", "payload": {...}}`
on stdin; the worker answers `{"id": n, "out": "<what the route printed>", "err": "<its stderr, tail>"}` on its
protocol stream, one request at a time and in order. `out` and `err` are what a `python -m rat.desk <route>` process
would have printed, and the server reads them the same way (the last line of `out`, else the last line of `err`).
The first line is `{"ready": true, "pid": ...}` once the common modules are imported.

Each request starts as a new process would: the folder, os.environ, sys.argv and rat's in-memory caches are put back
as they were (`fresh()`), stdin is empty, and what anything prints outside a request (a thread left running, a child
process) goes to stderr, never into the protocol.
"""
from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import traceback

from rat.desk import resolve
from rat.log import warn

# Warm imports: what most routes load. A route imports the rest itself, once per worker.
WARM = ("rat.config", "rat.store", "rat.board", "rat.line", "rat.engine")

# Module-level caches in rat that a new process would start without. lru_caches are found and cleared by themselves.
# Kept on purpose: rat.agy_usage's and rat.models' background-refresh throttles (a refresh a request started may
# still be running, and starting another at once only repeats it), rat.jsonio's per-file locks, and rat.log's
# warn-once keys (only what goes to rat.log: cleared per request, a once= warning was written on every poll).
_DICT_CACHES = {
    "rat.budget_guard": ("_SPENT", "_USD"),
    "rat.multilang_slicer": ("_INDEX_CACHE",),
    "rat.prompt_cache": ("_SESSION_FINGERPRINTS", "_RESUMED_CONTEXT_HASHES", "_RESUMED_RADAR_TARGETS"),
    "rat.token_diet_radar": ("_GIT_TTL", "_AST_DIRTY"),
    "rat.watcher": ("_lists",),
    "rat.notify": ("_quota_blocked",),
    "rat.token_diet_surgical": ("_AST_INDEX_CACHE",),
    "rat.adapters.base": ("_VERSION_CACHE",),
}
_ERR_TAIL = 32_768
# A route's stdout is capped as a spawned route's is in the server (ratCoreExecutors.ts, runRatCorePython): past
# 2 * _OUT_KEEP characters only the last _OUT_KEEP are kept, so the answer (the last line) survives noise before it.
_OUT_KEEP = 2 * 1024 * 1024
OVERSIZE = "rat's answer was over 4 MB and was cut, so it cannot be read."


class _TailOut(io.TextIOBase):
    """stdout for one request: what was printed, at most its last 2-4 MB (a route that prints 50 MB made a 169 MB
    worker and a 50 MB line for Node to hold)."""

    def __init__(self) -> None:
        super().__init__()
        self._parts: list[str] = []
        self._size = 0
        self.cut = False

    def writable(self) -> bool:
        return True

    def write(self, text: str) -> int:
        self._parts.append(text)
        self._size += len(text)
        if self._size > 2 * _OUT_KEEP:
            kept = "".join(self._parts)[-_OUT_KEEP:]
            self._parts, self._size, self.cut = [kept], len(kept), True
        return len(text)

    def getvalue(self) -> str:
        return "".join(self._parts)


def fresh(cwd: str, environ: dict[str, str], argv: list[str]) -> None:
    """Put the process back as a new one would find it: folder, environment, argv, and rat's caches."""
    os.chdir(cwd)
    if dict(os.environ) != environ:
        os.environ.clear()
        os.environ.update(environ)
    sys.argv[:] = argv
    for name, module in list(sys.modules.items()):
        if module is None or not (name == "rat" or name.startswith("rat.")):
            continue
        for value in list(vars(module).values()):
            clear = getattr(value, "cache_clear", None)
            if callable(clear) and getattr(value, "__module__", None) == name:
                clear()
        for attr in _DICT_CACHES.get(name, ()):
            cache = getattr(module, attr, None)
            if hasattr(cache, "clear"):
                cache.clear()
    models = sys.modules.get("rat.models")
    if models is not None and isinstance(getattr(models, "_OLLAMA_CACHE", None), dict):
        models._OLLAMA_CACHE.update({"ts": 0.0, "models": []})


def handle(request: dict) -> dict:
    """Run one request; what it printed comes back, as a process's stdout and stderr would."""
    out, err = _TailOut(), io.StringIO()
    saved_in = sys.stdin
    sys.stdin = io.StringIO("")  # a route that reads stdin must not read the protocol
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                fn = resolve(str(request.get("route") or ""))
            except LookupError as exc:
                print(exc, file=sys.stderr)
            else:
                try:
                    fn(request.get("payload") or {})
                except SystemExit as exc:  # as a process: what it printed before exiting is its answer
                    if isinstance(exc.code, str):
                        print(exc.code, file=sys.stderr)
                except Exception as exc:  # noqa: BLE001 - an uncaught error ends a process with its traceback on stderr
                    traceback.print_exception(exc)
    finally:
        sys.stdin = saved_in
    errors = err.getvalue()[-_ERR_TAIL:]
    if out.cut:  # read only when the answer cannot be: the server takes the last stderr line as the reason
        errors += ("" if not errors or errors.endswith("\n") else "\n") + OVERSIZE + "\n"
    return {"id": request.get("id"), "out": out.getvalue(), "err": errors}


def serve() -> int:
    # The protocol gets its own copies of fds 0 and 1. Then fd 1 points at stderr and fd 0 at /dev/null, so a child
    # process, a thread printing after its request, or a route reading stdin can never touch the protocol.
    proto_in = os.fdopen(os.dup(0), "r", encoding="utf-8", newline="\n")
    # A file name that is not UTF-8 (Linux) reaches Python with lone surrogates; a strict stream raised on it and the
    # worker died on every such answer. backslashreplace writes one as "\udcff", which inside a JSON string is the
    # JSON escape for the same character: what ensure_ascii would have written (and what a route run as its own
    # process prints, rat/desk/__main__.py).
    proto_out = os.fdopen(os.dup(1), "w", encoding="utf-8", errors="backslashreplace", newline="\n")
    os.dup2(2, 1)
    null = os.open(os.devnull, os.O_RDONLY)
    os.dup2(null, 0)
    os.close(null)
    sys.stdout = sys.stderr
    cwd, environ, argv = os.getcwd(), dict(os.environ), list(sys.argv)
    for name in WARM:
        try:
            __import__(name)
        except Exception as exc:  # noqa: BLE001 - a route that needs it reports the error itself
            warn("desk worker: %s not preloaded: %s", name, exc)
    proto_out.write(json.dumps({"ready": True, "pid": os.getpid()}) + "\n")
    proto_out.flush()
    for line in proto_in:
        if not line.strip():
            continue
        try:
            request = json.loads(line)
        except ValueError:
            continue
        if not isinstance(request, dict):
            continue
        fresh(cwd, environ, argv)
        answer = handle(request)
        proto_out.write(json.dumps(answer, ensure_ascii=False) + "\n")
        proto_out.flush()
    return 0
