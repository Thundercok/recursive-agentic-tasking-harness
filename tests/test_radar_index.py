"""Persistent disk radar index & pre-agent overhead logging."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from pathlib import Path

from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runlog import read_entries
from rat.token_diet_radar import load_index, save_index, scout_candidate_targets


def _make_repo(root: Path) -> Path:
    repo = root / "repo"
    repo.mkdir()
    (repo / "billing.py").write_text(
        "def compute_invoice_total(items):\n    return sum(items)\n",
        encoding="utf-8",
    )
    (repo / "app.ts").write_text(
        "export function formatInvoiceRow(id: string) { return id; }\n",
        encoding="utf-8",
    )
    return repo


def test_a_second_process_reuses_the_index(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    state_dir = tmp_path / "state"
    env = {**os.environ, "RAT_STATE_DIR": str(state_dir), "PYTHONPATH": str(Path.cwd())}

    code1 = (
        "from pathlib import Path\n"
        "from rat.token_diet_radar import scout_candidate_targets\n"
        f"hits = scout_candidate_targets('fix compute_invoice_total', Path({str(repo)!r}))\n"
        "assert any(h.symbol == 'compute_invoice_total' for h in hits)\n"
    )
    subprocess.run([sys.executable, "-c", code1], env=env, check=True)
    assert list((state_dir / "radar").glob("*.json"))

    code2 = (
        "import jsonschema\n"
        "import rat.token_diet_radar as rdr\n"
        "from pathlib import Path\n"
        "rdr.ast.parse = lambda *a, **k: (_ for _ in ()).throw(AssertionError('should not re-parse'))\n"
        f"hits = rdr.scout_candidate_targets('fix compute_invoice_total', Path({str(repo)!r}))\n"
        "assert any(h.symbol == 'compute_invoice_total' for h in hits)\n"
    )
    subprocess.run([sys.executable, "-c", code2], env=env, check=True)


def test_an_edited_file_is_read_again(tmp_path: Path, monkeypatch) -> None:
    repo = _make_repo(tmp_path)
    state_dir = tmp_path / "state"
    monkeypatch.setenv("RAT_STATE_DIR", str(state_dir))

    hits1 = scout_candidate_targets("fix compute_invoice_total", repo)
    assert any(h.symbol == "compute_invoice_total" for h in hits1)

    (repo / "billing.py").write_text(
        "def compute_invoice_total(items):\n    return sum(items)\n\n"
        "def apply_tax_discount(total):\n    return total * 0.9\n",
        encoding="utf-8",
    )
    hits2 = scout_candidate_targets("fix apply_tax_discount", repo)
    assert any(h.symbol == "apply_tax_discount" for h in hits2)


def test_a_damaged_index_is_ignored(tmp_path: Path, monkeypatch) -> None:
    repo = _make_repo(tmp_path)
    state_dir = tmp_path / "state"
    monkeypatch.setenv("RAT_STATE_DIR", str(state_dir))

    save_index(repo, state_dir=state_dir)
    for fp in (state_dir / "radar").glob("*.json"):
        fp.write_text("{corrupt json", encoding="utf-8")

    assert load_index(repo, state_dir=state_dir) == 0
    hits = scout_candidate_targets("fix compute_invoice_total", repo)
    assert any(h.symbol == "compute_invoice_total" for h in hits)


def test_two_writers_leave_a_readable_file(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    state_dir = tmp_path / "state"
    scout_candidate_targets("fix compute_invoice_total", repo)

    errors: list[Exception] = []

    def _writer() -> None:
        try:
            for _ in range(5):
                save_index(repo, state_dir=state_dir)
        except Exception as exc:
            errors.append(exc)

    threads = [threading.Thread(target=_writer) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert not errors
    files = list((state_dir / "radar").glob("*.json"))
    assert len(files) == 1
    data = json.loads(files[0].read_text(encoding="utf-8"))
    assert isinstance(data, dict)


def test_overhead_is_logged_once_per_turn(tmp_path: Path, monkeypatch) -> None:
    repo = _make_repo(tmp_path)
    state_dir = tmp_path / "state"
    eng = WakeupEngine(WakeupConfig(state_dir=state_dir))

    class _FakeAdapter:
        name = "claude"
        version = "1"

        def run(self, prompt, workdir, budget, **kw):
            return AgentResult(stdout="ok", stderr="", exit_code=0, diff="", response_text="done", tokens=10)

    monkeypatch.setattr("rat.turn_adapter.build_adapter", lambda *a, **k: (_FakeAdapter(), None))
    eng.execute_once("claude", "hello", repo, call_meta={"turn_id": "t-1", "turn_started_mono": 0.0})
    eng.execute_once("claude", "fix", repo, call_meta={"turn_id": "t-1"})

    entries = read_entries(eng.cfg.runlog_file)
    assert len(entries) == 2
    assert entries[0].overhead_ms is not None and entries[0].overhead_ms >= 0
    assert entries[1].overhead_ms is None
