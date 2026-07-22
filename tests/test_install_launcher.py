import os
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INSTALLER = ROOT / "tools" / "install_rat.sh"


def _launcher_passthrough() -> set[str]:
    m = re.search(r'""\|-\*\|([a-z|-]+)\) ;;', INSTALLER.read_text(encoding="utf-8"))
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


def _installer_copy(tmp_path: Path) -> Path:
    """The installer in a checkout of its own with no .venv, so it falls back to `python3` on PATH."""
    tools = tmp_path / "checkout" / "tools"
    tools.mkdir(parents=True)
    copy = tools / "install_rat.sh"
    copy.write_text(INSTALLER.read_text(encoding="utf-8"), encoding="utf-8")
    return copy


def test_installer_refuses_a_python_without_rats_packages(tmp_path):
    fake_bin = tmp_path / "fakebin"
    fake_bin.mkdir()
    py = fake_bin / "python3"
    py.write_text("#!/bin/sh\nexit 1\n")  # every `import` fails, like a system python without rich
    py.chmod(0o755)
    bin_dir = tmp_path / "bin"
    env = {"PATH": f"{fake_bin}{os.pathsep}/usr/bin{os.pathsep}/bin", "HOME": str(tmp_path / "home"),
           "RAT_BIN_DIR": str(bin_dir)}
    out = subprocess.run(["sh", str(_installer_copy(tmp_path))], env=env, capture_output=True, text=True, check=False)
    assert out.returncode != 0
    assert "uv sync" in out.stderr
    assert not (bin_dir / "rat").exists()


def test_launcher_help_word_shows_help_instead_of_running_a_task(tmp_path):
    bin_dir = tmp_path / "bin"
    env = {**os.environ, "RAT_BIN_DIR": str(bin_dir), "HOME": str(tmp_path / "home"),
           "RAT_STATE_DIR": str(tmp_path / "state")}
    subprocess.run(["sh", str(INSTALLER)], check=True, env=env, capture_output=True)
    launcher = bin_dir / "rat"
    text = launcher.read_text(encoding="utf-8").replace('exec "', 'echo "ARGV:$*"; exit 0; exec "', 1)
    launcher.write_text(text, encoding="utf-8")
    for word, want in (("help", "ARGV:--help"), ("version", "ARGV:--version")):
        out = subprocess.run([str(launcher), word], env=env, capture_output=True, text=True, cwd=tmp_path, check=False)
        assert out.stdout.strip() == want
