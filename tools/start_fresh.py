"""Keep every chat and log for training, and start RAT again with empty projects.

RAT's whole state folder is moved, not copied, to `~/.local/state/rat-training/<day>/rat`. The chats of Claude Code and
Antigravity and the Web Desk's own chats are copied next to it, because those apps clean up after themselves. Nothing is deleted, and no repository is touched.
The new state keeps only settings and the agents' limits.

To go back: move `<day>/rat` to where the state folder was.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from datetime import date
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO))

from rat.app_chats import antigravity_home  # noqa: E402
from rat.chat_index import start_fresh_at  # noqa: E402
from rat.claude_log import claude_home  # noqa: E402
from rat.config import default_state_dir  # noqa: E402
from rat.turn_spec import live_turns  # noqa: E402

SETTINGS = ("pinned_agent", "pinned_model", "effort", "mode", "lean_mode", "assist_mode", "turbo", "compact_dock", "notify")
LIMITS = ("claude_limits.json", "agy_limits.json", "agy_models_cache.json", "claude_guard.json", "quota_samples.json")


def sizes(root: Path) -> dict[str, int]:
    """Every file under `root` with its size; a link is counted, not followed."""
    return {os.path.relpath(os.path.join(at, name), root): os.lstat(os.path.join(at, name)).st_size
            for at, _, names in os.walk(root) for name in names}


def _clone(src: Path, dst: Path) -> dict[str, int]:
    """Copy `src`, sharing the disk blocks where the system can. Stops if a file is missing or cut short."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    want = sizes(src) if src.is_dir() else {src.name: src.stat().st_size}
    if sys.platform == "darwin":
        subprocess.run(["cp", "-Rc", str(src), str(dst)], check=True)
    elif src.is_dir():
        shutil.copytree(src, dst, symlinks=True)
    else:
        shutil.copy2(src, dst)
    got = sizes(dst) if dst.is_dir() else {dst.name: dst.stat().st_size}
    lost = [name for name, size in want.items() if got.get(name, -1) < size]  # a chat in use may have grown
    if lost:
        raise SystemExit(f"{len(lost)} files of {src} were not copied whole, first: {lost[0]}. RAT was not changed.")
    return got


def _count(files: dict[str, int]) -> dict[str, int]:
    return {"files": len(files), "bytes": sum(files.values())}


def start_fresh(state: Path, claude: Path, antigravity: Path, desk: Path, store: Path, day: str) -> Path:
    """Move the state to `<store>/<day>` and leave an empty one in its place. Returns that folder."""
    real, kept = state.resolve(), store / day
    if kept.exists():
        raise SystemExit(f"{kept} already exists. Pass --name to keep this one beside it.")
    if any(live_turns(real / "turns")):
        raise SystemExit("A turn is running. Start again when it has ended.")
    kept.mkdir(parents=True, mode=0o700)
    kept.chmod(0o700)

    manifest: dict = {"day": day, "state_was_at": str(real)}
    if (claude / "projects").is_dir():
        manifest["claude-code"] = _count(_clone(claude / "projects", kept / "claude-code"))
    agy: dict[str, int] = {}
    for part in ("brain", "conversation_summaries.db", "conversation_summaries.db-wal", "conversation_summaries.db-shm"):
        if (antigravity / part).exists():
            agy |= {f"{part}/{k}": v for k, v in _clone(antigravity / part, kept / "antigravity" / part).items()}
    manifest["antigravity"] = _count(agy)
    if desk.is_file():
        manifest["web-desk"] = _count(_clone(desk, kept / "web-desk" / desk.name))

    new = real.with_name(real.name + ".new")
    new.mkdir(mode=0o700)
    old = json.loads((real / "wakeup_state.json").read_text(encoding="utf-8")) if (real / "wakeup_state.json").exists() else {}
    (new / "wakeup_state.json").write_text(json.dumps({k: old[k] for k in SETTINGS if k in old}, indent=2), encoding="utf-8")
    for name in LIMITS:
        if (real / name).exists():
            shutil.copy2(real / name, new / name)
    start_fresh_at(new, time.time())

    before = sizes(real)
    os.rename(real, kept / "rat")
    os.rename(new, real)
    manifest["rat"] = _count(sizes(kept / "rat"))
    (kept / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    if missing := before.keys() - sizes(kept / "rat").keys():
        print(f"warning: {len(missing)} files went away during the move, first: {sorted(missing)[0]}", file=sys.stderr)
    return kept


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--name", default=date.today().isoformat(), help="name of the kept folder (default: today)")
    args = ap.parse_args(argv)
    state = default_state_dir()
    kept = start_fresh(state, claude_home(), antigravity_home(), REPO / ".rat_workspace.json",
                       state.resolve().parent / "rat-training", args.name)
    print((kept / "manifest.json").read_text(encoding="utf-8"))
    print(f"kept in {kept}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
