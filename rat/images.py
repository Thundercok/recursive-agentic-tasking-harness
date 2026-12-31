"""Pictures for a prompt: dragged into the terminal, or taken from the clipboard with ^V.

A screenshot dropped on the terminal is a path in a temporary folder that macOS empties soon after, so a copy is kept
in the state folder and the prompt points at that."""
from __future__ import annotations

import hashlib
import re
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path

from rat.image_info import image_size

_READABLE = {"png", "jpeg", "gif", "webp", "bmp"}  # what image_size() names and the agents take
_CONVERT = {".heic", ".heif", ".tif", ".tiff"}
_TIMEOUT_S = 5
# '/a b/c.png', "/a b/c.png" or /a\ b/c.png, as terminals write a dropped file; also ~/c.png
_PATH = re.compile(
    r"""(?<!\S)(?:'(?P<single>[~/][^'\n]+)'|"(?P<double>[~/][^"\n]+)"|(?P<bare>[~/](?:\\.|[^\s\\'"])+))(?!\S)""")


def keep(picture: Path, images_dir: Path) -> Path | None:
    """A copy of the picture under its content's hash; None when it is not a picture the agents can take."""
    try:
        if picture.suffix.lower() in _CONVERT:
            return _converted(picture, images_dir)
        info = image_size(picture)
        if info is None or info[0] not in _READABLE:
            return None
        name = hashlib.sha256(picture.read_bytes()).hexdigest()[:12]
        kept = images_dir / f"{name}.{'jpg' if info[0] == 'jpeg' else info[0]}"
        images_dir.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(picture, kept)
        return kept.resolve()
    except OSError:
        return None


def _converted(picture: Path, images_dir: Path) -> Path | None:
    """The picture as a PNG: with macOS's sips, else with Pillow (TIFF; HEIC only where a HEIF plugin is installed)."""
    if not picture.is_file():
        return None
    with tempfile.TemporaryDirectory() as tmp:
        png = Path(tmp) / "picture.png"
        if shutil.which("sips") is not None:
            try:
                subprocess.run(["sips", "-s", "format", "png", str(picture), "--out", str(png)], capture_output=True,
                               timeout=_TIMEOUT_S, check=False)
            except subprocess.TimeoutExpired:
                return None
        else:
            try:
                from PIL import Image

                with Image.open(picture) as im:
                    im.save(png, "PNG")
            except (OSError, ValueError, SyntaxError):  # not a picture Pillow reads (HEIC with no plugin, broken file)
                return None
        return keep(png, images_dir) if png.is_file() else None


def _osascript(script: str, target: Path) -> str:
    """Run AppleScript with `target` as its first argument; its output, "" when it fails."""
    try:
        done = subprocess.run(["osascript", "-e", f"on run argv\n{script}\nend run", str(target)], capture_output=True,
                              text=True, timeout=_TIMEOUT_S, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return ""
    return done.stdout.strip() if done.returncode == 0 else ""


def from_clipboard(images_dir: Path) -> Path | None:
    """The picture on the clipboard (a screenshot, or a picture file copied in Finder), kept; None when there is none."""
    if sys.platform != "darwin":
        return None
    with tempfile.TemporaryDirectory() as tmp:
        target = Path(tmp) / "clipboard.png"
        copied = _osascript("return POSIX path of (the clipboard as «class furl»)", target)
        if copied and (kept := keep(Path(copied), images_dir)) is not None:
            return kept
        _osascript(
            "set png to the clipboard as «class PNGf»\n"
            "set f to open for access POSIX file (item 1 of argv) with write permission\n"
            "write png to f\nclose access f", target)
        return keep(target, images_dir) if target.is_file() else None


def clipboard_text() -> str:
    try:
        return subprocess.run(["pbpaste"], capture_output=True, text=True, timeout=_TIMEOUT_S, check=False).stdout
    except (OSError, subprocess.TimeoutExpired):
        return ""


def replace_paths(text: str, images_dir: Path, label: Callable[[Path], str]) -> str:
    """The text with every path of an existing picture replaced by `label(kept copy)`."""
    def _one(m: re.Match[str]) -> str:
        quoted = m.group("single") or m.group("double")
        path = quoted or re.sub(r"\\(.)", r"\1", m.group("bare"))
        kept = keep(Path(path).expanduser(), images_dir)
        return m.group(0) if kept is None else label(kept)

    return _PATH.sub(_one, text)
