"""Live model catalog discovery, caching, and smart effort-to-slug resolution."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
import tomllib
from pathlib import Path

from rat.lanes import DEFAULT_LOCAL_MODEL, lane_name

BUILTIN_AGY_MODELS: tuple[tuple[str, str], ...] = (
    ("claude-opus-5-5-high", "Claude Opus 5.5 (High)"),
    ("claude-opus-5-5-medium", "Claude Opus 5.5 (Medium)"),
    ("claude-opus-5-5-low", "Claude Opus 5.5 (Low)"),
    ("claude-sonnet-5-5-high", "Claude Sonnet 5.5 (High)"),
    ("claude-sonnet-5-5-medium", "Claude Sonnet 5.5 (Medium)"),
    ("claude-sonnet-5-5-low", "Claude Sonnet 5.5 (Low)"),
    ("gemini-pro-orchestrator-neon", "Orchestrator (Neon)"),
    ("gemini-pro-orchestrator", "Orchestrator (Carbon)"),
    ("gemini-pro-orchestrator-argon", "Orchestrator (Argon)"),
    ("gemini-4-neon-xhigh", "Gemini 4 Neon (XHigh)"),
    ("gemini-4-neon-high", "Gemini 4 Neon (High)"),
    ("gemini-4-neon-medium", "Gemini 4 Neon (Medium)"),
    ("gemini-4-neon-low", "Gemini 4 Neon (Low)"),
    ("gemini-4-carbon-high", "Gemini 4 Carbon (High)"),
    ("gemini-4-carbon-medium", "Gemini 4 Carbon (Medium)"),
    ("gemini-4-carbon-low", "Gemini 4 Carbon (Low)"),
    ("gemini-4-hydrogen-xhigh", "Gemini 4 Hydrogen (XHigh)"),
    ("gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)"),
    ("gemini-4-hydrogen-medium", "Gemini 4 Hydrogen (Medium)"),
    ("gemini-4-hydrogen-low", "Gemini 4 Hydrogen (Low)"),
)

_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_MODEL_LINE_RE = re.compile(r"^([a-z0-9][a-z0-9._-]+)[ \t]+(.+)$")
_TIER_ORDER: tuple[str, ...] = ("low", "medium", "high", "xhigh", "max")
_TIER_SUFFIXES: tuple[str, ...] = ("-low", "-medium", "-high", "-xhigh", "-max")

_REFRESH_LOCK = threading.Lock()
_REFRESHING = False
_OLLAMA_CACHE: dict[str, object] = {"ts": 0.0, "models": []}
_CACHE_TTL_SECONDS = 21_600  # 6 hours


def parse_agy_models_output(raw: str) -> list[tuple[str, str]]:
    """Parse `agy models` stdout, stripping ANSI codes and spinner frames."""
    cleaned = _ANSI_RE.sub("", raw or "")
    out: list[tuple[str, str]] = []
    seen: set[str] = set()
    for segment in re.split(r"[\r\n]+", cleaned):
        s = segment.strip()
        if not s or "Fetching available models" in s:
            continue
        m = _MODEL_LINE_RE.match(s)
        if m:
            slug, label = m.group(1).strip(), m.group(2).strip()
            if slug not in seen:
                seen.add(slug)
                out.append((slug, label))
    return out


def _refresh_agy_cache_bg(cache_file: Path) -> None:
    global _REFRESHING
    try:
        exe = shutil.which("agy")
        if not exe:
            return
        proc = subprocess.run(
            [exe, "models"],
            capture_output=True,
            text=True,
            timeout=8.0,
            check=False,
        )
        parsed = parse_agy_models_output(proc.stdout or "")
        if parsed:
            cache_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = cache_file.with_suffix(f".tmp.{os.getpid()}.{threading.get_ident()}")
            tmp.write_text(
                json.dumps({"ts": int(time.time()), "models": parsed}, indent=2),
                encoding="utf-8",
            )
            os.replace(tmp, cache_file)
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        pass
    finally:
        with _REFRESH_LOCK:
            _REFRESHING = False


def get_agy_catalog(state_dir: Path | None = None) -> list[tuple[str, str]]:
    """Return cached or built-in `agy` models immediately; refresh stale cache in background."""
    global _REFRESHING
    if state_dir is None:
        from rat.config import default_state_dir  # honours RAT_STATE_DIR like the rest of rat's state

        state_dir = default_state_dir()
    sdir = state_dir
    cache_file = sdir / "agy_models_cache.json"
    now = time.time()
    cached: list[tuple[str, str]] = []
    stale = True

    if cache_file.is_file():
        try:
            data = json.loads(cache_file.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("models"), list):
                cached = [(str(x[0]), str(x[1])) for x in data["models"] if isinstance(x, list) and len(x) >= 2]
                ts = float(data.get("ts") or 0.0)
                if cached and (now - ts) < _CACHE_TTL_SECONDS:
                    stale = False
        except (OSError, ValueError, TypeError, subprocess.SubprocessError):
            cached = []

    if stale and shutil.which("agy"):
        with _REFRESH_LOCK:
            if not _REFRESHING:
                _REFRESHING = True
                threading.Thread(target=_refresh_agy_cache_bg, args=(cache_file,), daemon=True).start()

    return cached if cached else list(BUILTIN_AGY_MODELS)


def list_ollama_models() -> list[str]:
    """Return installed Ollama model names (cached 15s, excluding embeddings)."""
    now = time.monotonic()
    if (now - float(_OLLAMA_CACHE["ts"])) < 15.0 and isinstance(_OLLAMA_CACHE["models"], list):
        return list(_OLLAMA_CACHE["models"])  # type: ignore[arg-type]
    if not shutil.which("ollama"):
        return []
    try:
        out = subprocess.check_output(["ollama", "list"], text=True, timeout=2.0)
        models: list[str] = []
        for line in out.splitlines()[1:]:
            parts = line.split()
            if parts and not parts[0].startswith("embedding"):
                models.append(parts[0])
        _OLLAMA_CACHE["ts"] = now
        _OLLAMA_CACHE["models"] = models
        return models
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        return []


def codex_model_catalog(home: Path | None = None) -> list[tuple[str, str]]:
    """Use the CLI's configured catalog, or its own model cache. No auth files or network calls."""
    home = home or Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").expanduser()
    config: dict = {}
    try:
        config = tomllib.loads((home / "config.toml").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass

    configured = config.get("model_catalog_json")
    catalogs = []
    if isinstance(configured, str) and configured:
        path = Path(configured).expanduser()
        catalogs.append(path if path.is_absolute() else home / path)
    catalogs.extend([home / "models_cache.json", home / "models_cache.codex_work_desktop.json"])
    out: list[tuple[str, str]] = []
    seen: set[str] = set()
    for path in catalogs:
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            models = raw.get("models", []) if isinstance(raw, dict) else []
            if not isinstance(models, list):
                continue
            for model in models:
                if not isinstance(model, dict) or model.get("visibility", "list") != "list":
                    continue
                slug = model.get("slug")
                if not isinstance(slug, str) or not slug.strip() or slug in seen:
                    continue
                label = model.get("display_name")
                out.append((slug, label if isinstance(label, str) and label else slug))
                seen.add(slug)
            if out:
                break  # configured catalog is authoritative for this CLI
        except (OSError, ValueError, TypeError):
            continue
    selected = config.get("model")
    if isinstance(selected, str) and selected.strip() and selected not in seen:
        out.insert(0, (selected, f"{selected} (configured)"))
    return out


def models_for_agent(
    agent: str,
    state_dir: Path | None = None,
    recent: list[str] | None = None,
) -> list[tuple[str, str]]:
    """Return `(slug, label)` options for an agent lane."""
    cat = get_agy_catalog(state_dir) if agent.startswith("agy-") else []
    out: list[tuple[str, str]] = [("default", "default (lane standard)")]
    seen: set[str] = {"default"}

    def _add(slug: str, label: str) -> None:
        if slug and slug not in seen:
            seen.add(slug)
            out.append((slug, label))

    if agent == "agy-claude":
        for s, lbl in cat:
            if s.startswith("claude-"):
                _add(s, lbl)
    elif agent == "agy-gemini":
        for s, lbl in cat:
            if s.startswith("gemini-") and not s.startswith("gemini-pro-orchestrator"):
                _add(s, lbl)
    elif agent == "agy-orch":
        for s, lbl in cat:
            if s.startswith("gemini-pro-orchestrator"):
                _add(s, lbl)
    elif agent == "agy-cheap":
        for s, lbl in cat:
            if s.endswith("-low"):
                _add(s, lbl)
    elif agent == "claude":
        for s, lbl in (
            ("sonnet", "Claude Sonnet (latest)"),
            ("opus", "Claude Opus (latest)"),
            ("haiku", "Claude Haiku (fast)"),
        ):
            _add(s, lbl)
    elif agent == "codex":
        for slug, label in codex_model_catalog():
            _add(slug, label)
    elif agent == "ollama":
        installed = list_ollama_models() or [DEFAULT_LOCAL_MODEL]
        for m in installed:
            _add(m, f"{m} (local)")

    for r in recent or []:
        _add(r, f"{r} (recent)")
    return out


_CLAUDE_ALIASES = re.compile(r"(?:haiku|sonnet|opus|fable)(?:$|[-\[ ])", re.I)  # Claude Code's short names


def runs_on(agent: str, model: str) -> bool:
    """False when `model` clearly belongs to another lane. A name nobody knows is left to the lane's own CLI."""
    lane, name = lane_name(agent) or "", model.strip().lower()
    alias, claude, gemini, local = (bool(_CLAUDE_ALIASES.match(name)), name.startswith("claude-"),
                                    name.startswith("gemini-"), ":" in name)
    if lane == "claude":
        return not (gemini or local)
    if lane == "ollama":
        return not (alias or claude or gemini)
    if lane.startswith("agy-"):
        return not (alias or local)  # Claude and Gemini models both run on every agy lane
    return True


def resolve_agy_model_and_effort(
    model: str | None,
    effort: str | None,
    catalog_slugs: set[str] | None = None,
) -> tuple[str | None, str | None]:
    """Map `(model, effort)` onto an `agy` model slug without triggering `--model`/`--effort` conflicts."""
    if model is None:
        return None, effort

    slugs = catalog_slugs if catalog_slugs is not None else {s for s, _ in get_agy_catalog()}
    eff = (effort or "").strip().lower() or None

    stem = model
    existing_tier: str | None = None
    for sfx in _TIER_SUFFIXES:
        if model.endswith(sfx):
            stem = model[: -len(sfx)]
            existing_tier = sfx[1:]
            break

    if existing_tier is None:
        if eff and f"{model}-{eff}" in slugs:
            return f"{model}-{eff}", None
        return model, None

    if not eff:
        return model, None

    if f"{stem}-{eff}" in slugs:
        return f"{stem}-{eff}", None

    # Clamp to nearest available tier for this model stem (e.g. opus xhigh -> high)
    if eff in _TIER_ORDER:
        idx = _TIER_ORDER.index(eff)
        for cand_i in range(idx, -1, -1):
            cand = f"{stem}-{_TIER_ORDER[cand_i]}"
            if cand in slugs:
                return cand, None
        for cand_i in range(idx + 1, len(_TIER_ORDER)):
            cand = f"{stem}-{_TIER_ORDER[cand_i]}"
            if cand in slugs:
                return cand, None

    return model, None


def model_effort_key(agent: str | None, model: str | None) -> str:
    """Stable key for per-model reasoning effort preferences."""
    return f"{lane_name(agent) or 'auto'}:{model or 'default'}"


def default_effort_for_model(agent: str | None, model: str | None, fallback: str = "medium") -> str:
    """The effort in a model slug's tier suffix, else `fallback` (which may be "auto": nobody picked one)."""
    if model:
        low = model.strip().lower()
        for sfx in _TIER_SUFFIXES:
            if low.endswith(sfx):
                return sfx[1:]
    return fallback if fallback in ("auto", *_TIER_ORDER) else "medium"


def get_model_effort(state, agent: str | None, model: str | None, fallback: str = "medium") -> str:
    """Return the saved effort for `(agent, model)` or its inferred default."""
    me = getattr(state, "model_efforts", None)
    if isinstance(me, dict):
        saved = me.get(model_effort_key(agent, model))
        if isinstance(saved, str) and saved in _TIER_ORDER:
            return saved
    return default_effort_for_model(agent, model, fallback)


def set_model_effort(state, agent: str | None, model: str | None, effort: str) -> None:
    """Save `effort` for `(agent, model)` on `state`; "auto" forgets it (caller persists via `store.save_state`)."""
    eff = effort.strip().lower()
    if eff != "auto" and eff not in _TIER_ORDER:
        return
    me = dict(getattr(state, "model_efforts", None) or {})
    if eff == "auto":
        me.pop(model_effort_key(agent, model), None)
    else:
        me[model_effort_key(agent, model)] = eff
    state.model_efforts = me
