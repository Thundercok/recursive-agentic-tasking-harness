"""Local Ollama profiles and bounded auxiliary calls. No model is pulled implicitly."""
from __future__ import annotations

import json
import os
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

DEFAULT_LOCAL_MODEL = "mesakh123/nemotron-3.5-bolt-abliterated:e4b"
OLLAMA_BASE = "http://127.0.0.1:11434"
_aux_slot = threading.BoundedSemaphore(1)
_tags_lock = threading.Lock()
_tags_cache: tuple[float, tuple[str, ...] | None] = (0.0, None)
_usage_lock = threading.Lock()


def _on(name: str, default: bool = False) -> bool:
    return os.environ.get(name, "1" if default else "0").strip().lower() in ("1", "true", "yes", "on")


def background_enabled() -> bool:
    return _on("RAT_LOCAL_BACKGROUND")


def cloud_fallback_enabled() -> bool:
    return _on("RAT_LOCAL_CLOUD_FALLBACK")


def summary_model(base: str) -> str:
    return os.environ.get("RAT_LOCAL_SUMMARY_MODEL", "").strip() or base


def tools_model(base: str) -> str:
    return os.environ.get("RAT_LOCAL_TOOLS_MODEL", "").strip() or base


def _positive(name: str, default: int) -> int:
    try:
        value = int(os.environ.get(name, default))
        return value if value > 0 else default
    except ValueError:
        return default


def tool_options() -> dict:
    return {"think": _on("RAT_LOCAL_THINK"),
            "options": {"num_ctx": _positive("RAT_LOCAL_CONTEXT", 8192),
                        "num_predict": _positive("RAT_LOCAL_OUTPUT_TOKENS", 768)}}


def _canonical(name: str) -> str:
    return name if ":" in name.rsplit("/", 1)[-1] else name + ":latest"


def installed_models() -> tuple[str, ...] | None:
    """None means the daemon could not be reached; an empty tuple means no models."""
    global _tags_cache
    with _tags_lock:
        now = time.monotonic()
        if now - _tags_cache[0] < 5:
            return _tags_cache[1]
        try:
            with urllib.request.urlopen(OLLAMA_BASE + "/api/tags", timeout=0.6) as resp:
                data = json.load(resp)
            names = tuple(str(m.get("name") or m.get("model")) for m in data.get("models", [])
                          if m.get("name") or m.get("model"))
        except (OSError, ValueError, TypeError, AttributeError):
            names = None
        _tags_cache = (time.monotonic(), names)
        return names


def model_ready(model: str) -> tuple[bool, str]:
    names = installed_models()
    if names is None:
        return False, "Ollama daemon unavailable"
    if _canonical(model) not in {_canonical(n) for n in names}:
        return False, f"local model not installed: {model}"
    return True, f"local · {model}"


def record_usage(model: str, role: str, data: dict, elapsed: float) -> None:
    """Record counters only; logging must never interrupt a turn."""
    row = {"time": time.time(), "model": model, "role": role, "seconds": round(elapsed, 3),
           "input_tokens": data.get("prompt_eval_count"), "output_tokens": data.get("eval_count")}
    try:
        state = Path(os.environ.get("RAT_STATE_DIR") or os.environ.get("WAKEUP_STATE_DIR")
                     or Path.home() / ".local/state/rat")
        with _usage_lock:
            state.mkdir(parents=True, exist_ok=True)
            with (state / "local_usage.jsonl").open("a", encoding="utf-8") as f:
                f.write(json.dumps(row) + "\n")
    except OSError:
        pass


def local_text(model: str, prompt: str, *, role: str, timeout: float,
               json_output: bool = False) -> str:
    """One bounded, nonthinking auxiliary call; skip when another auxiliary call is active."""
    if not model or not _aux_slot.acquire(blocking=False):
        return ""
    try:
        payload = {"model": model, "messages": [{"role": "user", "content": prompt}],
                   "stream": False, "think": False,
                   "options": {"num_ctx": 4096, "num_predict": 256}}
        if json_output:
            payload["format"] = "json"
        req = urllib.request.Request(OLLAMA_BASE + "/api/chat", data=json.dumps(payload).encode(),
                                     headers={"Content-Type": "application/json"}, method="POST")
        start = time.monotonic()
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.load(resp)
        record_usage(model, role, data, time.monotonic() - start)
        return str((data.get("message") or {}).get("content") or "").strip()
    except (OSError, ValueError, TypeError, AttributeError):
        return ""
    finally:
        _aux_slot.release()
