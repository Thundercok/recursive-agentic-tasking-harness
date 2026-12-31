"""`rat router` answers without rat.engine and prints and saves exactly what the engine's router would; `rat --version`
reads the checkout's pyproject.toml without importlib.metadata, which always misses in a checkout (~20 ms)."""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


def _run(code: str, tmp_path: Path) -> str:
    env = {**os.environ, "PYTHONPATH": str(ROOT), "RAT_STATE_DIR": str(tmp_path / "st")}
    env.pop("RAT_ROUTER", None)
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env, cwd=tmp_path, timeout=60)
    return out.stdout.strip().splitlines()[-1] + " | " + out.stderr


@pytest.mark.parametrize("action", ["stats", "fit", "order", "reset"])
def test_router_does_not_import_the_engine(tmp_path, action):
    code = ("import sys\nfrom rat.cli import main\nrc = main(['router', %r])\n"
            "print('ENGINE' if 'rat.engine' in sys.modules else 'NO ENGINE', rc)" % action)
    assert _run(code, tmp_path).startswith("NO ENGINE 0 |")


def test_version_does_not_import_importlib_metadata(tmp_path):
    code = ("import sys\nfrom rat.cli import main\ntry:\n    main(['--version'])\nexcept SystemExit:\n    pass\n"
            "print('METADATA' if 'importlib.metadata' in sys.modules else 'NO METADATA')")
    line = _run(code, tmp_path)
    assert line.startswith("NO METADATA |"), line


def _seed(state: Path) -> None:
    state.mkdir(parents=True)
    rows = [{"task_id": f"t{i}", "agent": ["claude", "agy", "ollama"][i % 3], "version": "1", "budget": {},
             "tokens": 100 + i, "seconds": 1.0, "verdict": "ok", "raw_log_paths": [],
             "task_tier": ["light", "routine", "complex"][i % 3], "completed": i % 4 != 0} for i in range(60)]
    (state / "runlog.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")


def test_router_prints_and_saves_what_the_engine_would(tmp_path, monkeypatch, capsys):
    from rat import cli
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.learned_router import format_stats, rows_from_runlog
    from rat.runlog import read_entries

    monkeypatch.delenv("RAT_ROUTER", raising=False)
    results = []
    for name, make in (("engine", WakeupEngine), ("light", lambda cfg: cli._engine_for("router", cfg))):
        cfg = WakeupConfig(state_dir=tmp_path / name)
        _seed(cfg.state_dir)
        engine = make(cfg)
        n = engine.router.fit(rows_from_runlog(read_entries(engine.cfg.runlog_file)))
        engine.router.set_mode("learned")
        results.append((n, format_stats(engine.router), (cfg.state_dir / "router_bandit.json").read_bytes()))
    assert results[0] == results[1]
    assert "rat.engine" in sys.modules  # the comparison above really used the engine's router
