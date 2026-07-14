import subprocess
from pathlib import Path

from rat.token_diet_radar import scout_candidate_targets


def _git(cwd: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)


def test_radar_finds_symbol_in_later_file(tmp_path: Path) -> None:
    for i in range(160):
        (tmp_path / f"filler_{i:03d}.txt").write_text("notes\n")
    (tmp_path / "zz_billing.py").write_text("def compute_invoice_total(items):\n    return sum(items)\n")
    _git(tmp_path, "init", "-q")
    _git(tmp_path, "add", "-A")
    hits = scout_candidate_targets("fix compute_invoice_total rounding", tmp_path)
    assert any(h.symbol == "compute_invoice_total" for h in hits)
