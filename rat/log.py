"""One logger for swallowed failures. File: <state_dir>/rat.log. Set RAT_DEBUG=1 to also print to stderr."""
from __future__ import annotations

import logging
import os

_logger = logging.getLogger("rat")
_ready = False
_WARNED_ONCE: set[str] = set()


def _setup() -> None:
    global _ready
    _ready = True
    _logger.setLevel(logging.DEBUG)
    _logger.propagate = False
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(message)s")
    try:
        from logging.handlers import RotatingFileHandler  # here, not at the top: it pulls in socket (~5 ms per process)

        from rat.config import load_config
        path = load_config().state_dir / "rat.log"
        path.parent.mkdir(parents=True, exist_ok=True)
        h = RotatingFileHandler(path, maxBytes=1_000_000, backupCount=2, encoding="utf-8")
        h.setFormatter(fmt)
        _logger.addHandler(h)
    except OSError:
        _logger.addHandler(logging.NullHandler())  # logging must never break a turn
    if os.environ.get("RAT_DEBUG", "").strip() not in ("", "0"):
        s = logging.StreamHandler()
        s.setFormatter(fmt)
        _logger.addHandler(s)


def warn(msg: str, *args: object, exc: bool = True, once: str = "") -> None:
    """Record a swallowed failure with traceback. Never raises."""
    if once:
        if once in _WARNED_ONCE:
            return
        _WARNED_ONCE.add(once)
    try:
        if not _ready:
            _setup()
        _logger.warning(msg, *args, exc_info=exc)
    except (OSError, ValueError, TypeError):
        pass
