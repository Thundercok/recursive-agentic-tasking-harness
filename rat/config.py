"""Centralized configuration and paths for `wakeup` / `rat`."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from rat.lanes import LANES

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
    def claude_limits_file(self) -> Path:
        return self.state_dir / "claude_limits.json"

    def chat_cap_for(self, lane: str | None) -> int:
        if lane and lane in LANE_CHAT_CAPS:
            if lane == "ollama":
                return LANE_CHAT_CAPS["ollama"]
            if lane == "claude":
                return min(self.chat_token_cap, LANE_CHAT_CAPS["claude"])
        return self.chat_token_cap


def load_config() -> WakeupConfig:
    """Build WakeupConfig from environment variables with clean defaults."""
    state_env = (os.environ.get("RAT_STATE_DIR") or os.environ.get("WAKEUP_STATE_DIR") or "").strip()
    state_dir = Path(state_env).expanduser() if state_env else Path.home() / ".local" / "state" / "rat"

    proj_env = os.environ.get("WAKEUP_PROJECTS_DIR", "").strip()
    project_roots = (
        (Path(proj_env).expanduser(),)
        if proj_env
        else (Path.home() / "Documents" / "Github", Path.home() / "Projects")
    )

    order_env = os.environ.get("WAKEUP_ORDER", "").strip()
    order = (
        tuple(x.strip().lower() for x in order_env.split(",") if x.strip())
        if order_env
        else DEFAULT_ORDER
    )

    cap_env = os.environ.get("WAKEUP_CHAT_CAP", "").strip()
    cap = int(cap_env) if cap_env.isdigit() and int(cap_env) > 0 else DEFAULT_CHAT_TOKEN_CAP

    triage_env = os.environ.get("WAKEUP_AUTO_TRIAGE", "1").strip().lower()
    auto_triage = triage_env not in ("0", "false", "no", "off")

    local_model = os.environ.get("WAKEUP_LOCAL_MODEL", "qwen3:4b-instruct").strip() or "qwen3:4b-instruct"

    return WakeupConfig(
        state_dir=state_dir,
        project_roots=project_roots,
        chat_token_cap=cap,
        default_order=order,
        local_model=local_model,
        auto_triage=auto_triage,
    )
