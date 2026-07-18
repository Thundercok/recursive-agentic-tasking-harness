"""The scripts in tools/ run from a fresh checkout the way their docstrings say."""
import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _run(script: str, *args: str, env_extra: dict | None = None, cwd: Path | None = None):
    env = {k: v for k, v in os.environ.items() if k != "PYTHONPATH"}
    env.update(env_extra or {})
    return subprocess.run([sys.executable, str(ROOT / "tools" / script), *args], capture_output=True, text=True,
                          env=env, cwd=cwd or ROOT.parent, check=False, timeout=60)


def test_routing_report_runs_from_anywhere_and_reads_the_state_dir(tmp_path):
    state = tmp_path / "state"
    state.mkdir()
    row = {"route_agent": "ollama", "final_agent": "ollama", "escalated": False, "triaged_local": True,
           "prompt_snippet": "hi", "label": "cloud"}
    (state / "routing.jsonl").write_text(json.dumps(row) + "\n", encoding="utf-8")
    out = _run("routing_report.py", env_extra={"RAT_STATE_DIR": str(state)}, cwd=tmp_path)
    assert out.returncode == 0, out.stderr
    assert "ModuleNotFoundError" not in out.stderr
    assert "1" in out.stdout  # the one labeled row is counted


def test_routing_report_help(tmp_path):
    out = _run("routing_report.py", "--help", cwd=tmp_path)
    assert out.returncode == 0 and "--label" in out.stdout


def test_img_preview_explains_usage_and_a_missing_file(tmp_path):
    out = _run("img_preview.py", cwd=tmp_path)
    assert out.returncode == 2 and "usage" in out.stderr.lower()
    out = _run("img_preview.py", str(tmp_path / "nope.png"), cwd=tmp_path)
    assert out.returncode == 1 and "no such file" in out.stderr.lower()
