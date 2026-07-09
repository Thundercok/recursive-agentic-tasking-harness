import os
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INSTALLER = ROOT / "tools" / "install_rat.sh"


def _launcher_passthrough() -> set[str]:
    m = re.search(r'""\|-\*\|([a-z|]+)\) ;;', INSTALLER.read_text(encoding="utf-8"))
    assert m, "launcher case list not found"
    return set(m.group(1).split("|"))


def test_launcher_passes_every_subcommand_through():
    cli = (ROOT / "rat" / "cli.py").read_text(encoding="utf-8")
    subcommands = set(re.findall(r'sub\.add_parser\(\s*"([a-z_-]+)"', cli))
    assert subcommands, "no subcommands found in rat/cli.py"
    subcommands.add("job")  # handled before argparse in cli.main
    missing = subcommands - _launcher_passthrough()
    assert not missing, f"launcher would send these to `rat run`: {sorted(missing)}"


def test_installed_launcher_runs_job_not_run(tmp_path):
    bin_dir = tmp_path / "bin"
    env = {**os.environ, "RAT_BIN_DIR": str(bin_dir), "HOME": str(tmp_path / "home"),
           "RAT_STATE_DIR": str(tmp_path / "state")}
    subprocess.run(["sh", str(INSTALLER)], check=True, env=env, capture_output=True)
    launcher = bin_dir / "rat"
    text = launcher.read_text(encoding="utf-8").replace(
        'exec "', 'echo "ARGV:$*"; exit 0; exec "', 1)
    launcher.write_text(text, encoding="utf-8")
    out = subprocess.run([str(launcher), "job", "list"], env=env, capture_output=True, text=True, cwd=tmp_path, check=False)
    assert out.stdout.strip() == "ARGV:job list"
    out = subprocess.run([str(launcher), "fix", "the", "bug"], env=env, capture_output=True, text=True, cwd=tmp_path, check=False)
    assert out.stdout.strip() == "ARGV:run fix the bug"
