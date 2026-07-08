#!/usr/bin/env python3
"""Dev-only bootstrapper for pure-Python TUI dependencies (`rich`, `prompt_toolkit`).

Only runs when `rich` or `prompt_toolkit` is not already importable (e.g., in fresh
sandbox containers where `.venv/` was cleared). Installs pure-Python wheels into
`<ROOT_DIR>/.venv/lib/python3/site-packages` (gitignored).
"""
from __future__ import annotations

import io
import json
import pathlib
import sys
import urllib.request
import zipfile

PURE_PYTHON_PKGS = (
    "rich",
    "markdown-it-py",
    "mdurl",
    "pygments",
    "prompt-toolkit",
    "wcwidth",
)


def main() -> int:
    try:
        import prompt_toolkit  # noqa: F401
        import rich  # noqa: F401
        return 0
    except ImportError:
        pass

    root_dir = pathlib.Path(__file__).resolve().parents[2]
    site_dir = root_dir / ".venv" / "lib" / f"python{sys.version_info.major}.{sys.version_info.minor}" / "site-packages"
    site_dir.mkdir(parents=True, exist_ok=True)

    sys.stderr.write("Bootstrapping dev TUI dependencies (rich, prompt_toolkit) into .venv...\n")
    sys.stderr.flush()

    try:
        for pkg in PURE_PYTHON_PKGS:
            url = f"https://pypi.org/pypi/{pkg}/json"
            with urllib.request.urlopen(url, timeout=15) as resp:
                meta = json.loads(resp.read().decode("utf-8"))
            whl = next(
                (
                    u
                    for u in meta.get("urls", [])
                    if u.get("packagetype") == "bdist_wheel"
                    and str(u.get("filename", "")).endswith("-none-any.whl")
                ),
                None,
            )
            if not whl:
                raise RuntimeError(f"No pure-Python wheel found for {pkg}")
            with urllib.request.urlopen(whl["url"], timeout=30) as wresp:
                data = wresp.read()
            with zipfile.ZipFile(io.BytesIO(data)) as zf:
                zf.extractall(site_dir)
    except Exception as exc:
        sys.stderr.write(f"Could not bootstrap TUI dependencies automatically: {exc}\n")
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
