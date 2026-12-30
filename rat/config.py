"""rat's settings (environment variables, see docs/CONFIG.md) and the paths of its state files.

The settings read here have a RAT_* name; the older WAKEUP_* name is still read when the RAT_* one is unset. Switches
read elsewhere do the same through `env_first`. A value rat
cannot use is replaced by the default and described in `WakeupConfig.warnings`, which the `rat` command prints once.
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from rat.lanes import LANES, canonical

# Lanes probed on PATH. agy-cheap is left out: it runs on the agy binary and routing checks agy for it.
RUNTIME_BINARIES: dict[str, str] = {ln.name: ln.binary for ln in LANES if ln.name != "agy-cheap"}

DEFAULT_ORDER: tuple[str, ...] = ("agy-claude", "agy-gemini", "agy-orch", "claude", "ollama")
DEFAULT_CHAT_TOKEN_CAP = 180_000
LANE_CHAT_CAPS: dict[str, int] = {
    "agy-claude": 180_000,
    "agy-gemini": 180_000,
    "agy-orch": 180_000,
    "agy-cheap": 180_000,
    "claude": 180_000,
    "ollama": 32_000,
}
DEFAULT_QUOTA_FLOOR_PCT = 15
DEFAULT_TOKENS_PER_PCT_7D = 1_500_000
DEFAULT_TOKENS_PER_PCT_5H = 300_000


@dataclass(frozen=True)
class WakeupConfig:
    state_dir: Path = field(default_factory=lambda: Path.home() / ".local" / "state" / "rat")
    project_roots: tuple[Path, ...] = field(
        default_factory=lambda: (
            Path.home() / "Documents" / "Github",
            Path.home() / "Projects",
        )
    )
    chat_token_cap: int = DEFAULT_CHAT_TOKEN_CAP
    quota_floor_pct: int = DEFAULT_QUOTA_FLOOR_PCT
    default_order: tuple[str, ...] = DEFAULT_ORDER
    local_model: str = "qwen3:4b-instruct"
    default_timeout: float = 300.0
    auto_triage: bool = True
    warnings: tuple[str, ...] = field(default=(), compare=False)  # settings rat could not use, in plain words

    @property
    def state_file(self) -> Path:
        return self.state_dir / "wakeup_state.json"

    @property
    def sessions_dir(self) -> Path:
        return self.state_dir / "sessions"

    @property
    def runlog_file(self) -> Path:
        return self.state_dir / "runlog.jsonl"

    @property
    def resets_file(self) -> Path:
        return self.state_dir / "resets.jsonl"

    @property
    def routing_file(self) -> Path:
        return self.state_dir / "routing.jsonl"

    @property
    def router_file(self) -> Path:
        return self.state_dir / "router_bandit.json"

    @property
    def raw_dir(self) -> Path:
        return self.state_dir / "raw"

    @property
    def agy_limits_file(self) -> Path:
        return self.state_dir / "agy_limits.json"

    @property
    def prices_file(self) -> Path:
        return self.state_dir / "prices.json"

    @property
    def claude_limits_file(self) -> Path:
        return self.state_dir / "claude_limits.json"

    def chat_cap_for(self, lane: str | None) -> int:
        if lane and lane in LANE_CHAT_CAPS:
            if lane == "ollama":
                return LANE_CHAT_CAPS["ollama"]
            if lane == "claude":
                return min(self.chat_token_cap, LANE_CHAT_CAPS["claude"])
        return self.chat_token_cap


_ON = ("1", "true", "yes", "on")
_OFF = ("0", "false", "no", "off")


def _setting(*names: str) -> tuple[str, str]:
    """(value, the variable it came from) for the first of `names` that is set; ("", names[0]) when none is."""
    for var in names:
        raw = os.environ.get(var, "").strip()
        if raw:
            return raw, var
    return "", names[0]


def env_first(*names: str, default: str | None = None) -> str | None:
    """The value of the first of `names` that is in the environment, empty or not (an empty RAT_REPLY_STYLE means no
    style, not "ask the old name"), else `default`. Callers name RAT_X first and the older WAKEUP_X after it."""
    for var in names:
        if var in os.environ:
            return os.environ[var]
    return default


def _token_count(raw: str) -> int | None:
    """180000, 180_000 or 180k as a positive whole number; None for anything else."""
    text = raw.strip().lower().replace("_", "").replace(",", "")
    mult = 1
    if text.endswith("k"):
        text, mult = text[:-1], 1000
    if not text.isdigit():
        return None
    n = int(text) * mult
    return n if n > 0 else None


def check_state_dir(state_dir: Path) -> str | None:
    """None when rat can create and write `state_dir`, else a one-line reason with the fix."""
    try:
        state_dir.mkdir(parents=True, exist_ok=True)
        probe = state_dir / f".rat_write_check.{os.getpid()}"
        probe.write_text("", encoding="utf-8")
        probe.unlink()
        return None
    except OSError as e:
        why = e.strerror or e.__class__.__name__
        return (f"can't write the state folder {state_dir} ({why}). "
                "Fix its permissions, or point RAT_STATE_DIR at a folder you can write.")


def default_state_dir() -> Path:
    """rat's state folder from RAT_STATE_DIR (or the old WAKEUP_STATE_DIR), else ~/.local/state/rat."""
    state_env, _ = _setting("RAT_STATE_DIR", "WAKEUP_STATE_DIR")
    return Path(state_env).expanduser() if state_env else Path.home() / ".local" / "state" / "rat"


def load_config() -> WakeupConfig:
    """Build WakeupConfig from environment variables; values rat can't use fall back to the default, with a warning."""
    warnings: list[str] = []
    known = {ln.name for ln in LANES}

    state_env, state_var = _setting("RAT_STATE_DIR", "WAKEUP_STATE_DIR")
    state_dir = default_state_dir()
    if not state_dir.is_absolute():
        state_dir = Path.cwd() / state_dir
        warnings.append(f"{state_var}={state_env!r} is a relative path, so it is read from the current folder "
                        f"({state_dir}) and each folder gets its own state. Use an absolute path.")

    proj_env, _ = _setting("RAT_PROJECTS_DIR", "WAKEUP_PROJECTS_DIR")
    project_roots = (
        tuple(Path(x.strip()).expanduser() for x in proj_env.split(os.pathsep) if x.strip())
        if proj_env
        else (Path.home() / "Documents" / "Github", Path.home() / "Projects")
    )

    order_env, order_var = _setting("RAT_ORDER", "WAKEUP_ORDER")
    order: tuple[str, ...] = DEFAULT_ORDER
    if order_env:
        picked: list[str] = []
        unknown: list[str] = []
        for raw in order_env.split(","):
            name = canonical(raw)
            if not name:
                continue
            if name not in known:
                unknown.append(raw.strip())
            elif name == "codex":
                warnings.append(f"{order_var}: codex is a placeholder lane that can't run tasks yet; left out of the order.")
            elif name not in picked:
                picked.append(name)
        lanes = ", ".join(sorted(known))
        if not picked:
            warnings.append(f"{order_var}={order_env!r} names no lane rat knows (lanes: {lanes}); "
                            f"using the default order {','.join(DEFAULT_ORDER)}.")
        else:
            order = tuple(picked)
            if unknown:
                warnings.append(f"{order_var}: unknown lane {', '.join(unknown)} ignored (lanes: {lanes}).")

    cap_env, cap_var = _setting("RAT_CHAT_CAP", "WAKEUP_CHAT_CAP")
    cap = DEFAULT_CHAT_TOKEN_CAP
    if cap_env:
        parsed = _token_count(cap_env)
        if parsed is None:
            warnings.append(f"{cap_var}={cap_env!r} is not a positive token count (like 180000 or 180k); "
                            f"using {DEFAULT_CHAT_TOKEN_CAP}.")
        else:
            cap = parsed

    triage_env, triage_var = _setting("RAT_AUTO_TRIAGE", "WAKEUP_AUTO_TRIAGE")
    auto_triage = True
    if triage_env:
        low = triage_env.lower()
        if low in _OFF:
            auto_triage = False
        elif low not in _ON:
            warnings.append(f"{triage_var}={triage_env!r} is not on or off (1/0, true/false, yes/no); leaving it on.")

    local_model = _setting("RAT_LOCAL_MODEL", "WAKEUP_LOCAL_MODEL")[0] or "qwen3:4b-instruct"

    return WakeupConfig(
        state_dir=state_dir,
        project_roots=project_roots,
        chat_token_cap=cap,
        default_order=order,
        local_model=local_model,
        auto_triage=auto_triage,
        warnings=tuple(warnings),
    )
