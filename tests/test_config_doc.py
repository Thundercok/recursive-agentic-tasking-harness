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


def test_doc_lists_settings_not_code_constants():
    text = _load().render()
    assert "`RAT_CORE_LANES`" not in text  # a constant in the web client, not an environment variable
    assert "`RAT_JOB_`" not in text  # a prefix in a docstring
    assert "`RAT_BIN_DIR`" in text  # read by tools/install_rat.sh


def test_doc_says_what_first_run_settings_do():
    rows = {ln.split("`")[1]: ln for ln in _load().render().splitlines() if ln.startswith("| `")}
    for name in ("RAT_STATE_DIR", "RAT_ORDER", "RAT_STUB_MODE", "RAT_DEBUG"):
        assert len(rows[name].split("|")[2].strip()) > 10, rows[name]


def test_doc_lists_an_old_name_only_without_a_new_twin():
    text = _load().render()
    assert "| `WAKEUP_REPLY_STYLE`" not in text and "| `RAT_REPLY_STYLE`" in text  # every switch has its RAT_ name now
    assert "| `WAKEUP_ORDER`" not in text  # RAT_ORDER's row covers it
