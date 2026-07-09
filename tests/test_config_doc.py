import importlib.util
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "gen_config_doc.py"


def _load():
    spec = importlib.util.spec_from_file_location("gen_config_doc", TOOL)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_config_doc_is_current():
    r = subprocess.run([sys.executable, str(TOOL), "--check"], capture_output=True, text=True, check=False)
    assert r.returncode == 0, r.stdout + r.stderr


def test_check_explains_a_stale_doc(tmp_path, capsys):
    gen = _load()
    stale = tmp_path / "CONFIG.md"
    stale.write_text("# old\n", encoding="utf-8")
    assert gen.main(["--check"], out=stale) == 1
    captured = capsys.readouterr()
    assert "+# Configuration" in captured.out
    assert "gen_config_doc.py" in captured.err
    assert gen.main([], out=stale) == 0
    assert gen.main(["--check"], out=stale) == 0
