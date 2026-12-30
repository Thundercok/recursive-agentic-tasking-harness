"""Images in the prompt: a dragged screenshot and one from the clipboard are kept, shown short and attached."""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

from rat import images
from rat.clean import find_old
from rat.pastes import PasteBox, collapse
from rat.token_diet_surgical import expand_surgical_attachments

PIL = pytest.importorskip("PIL.Image")


def _png(path: Path, size: tuple[int, int] = (12, 7)) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    PIL.new("RGB", size, "red").save(path)
    return path


def _dragged(path: Path) -> str:
    """What Terminal.app types for a file dropped on it."""
    return str(path).replace(" ", "\\ ") + " "


def test_a_dragged_screenshot_is_kept_shown_short_and_attached(tmp_path: Path) -> None:
    shot = _png(tmp_path / "NSIRD_screencaptureui_x" / "Ảnh màn hình 2026-12-20 lúc 14.10.27.png")
    box = PasteBox()
    typed = box.fold(_dragged(shot) + "why is this red", images_dir=tmp_path / "state" / "images")
    assert typed == "[image #1 · 12×7] why is this red"
    shot.unlink()  # macOS removes it soon after

    sent = box.expand(typed)
    result = expand_surgical_attachments(sent, tmp_path)
    (kept, _, _), = result.attached
    assert kept.parent == (tmp_path / "state" / "images").resolve() and f"[IMAGE: {kept}]" in result.expanded_prompt
    assert collapse(sent) == "[image] why is this red"


def test_quoted_and_several_images_and_the_same_one_twice(tmp_path: Path) -> None:
    a, b = _png(tmp_path / "a b.png"), _png(tmp_path / "c.png", (3, 4))
    box, keep = PasteBox(), tmp_path / "images"
    assert box.fold(f"'{a}' {b}", images_dir=keep) == "[image #1 · 12×7] [image #2 · 3×4]"
    assert box.fold(str(a).replace(" ", "\\ "), images_dir=keep) == "[image #3 · 12×7]"
    assert len(list(keep.iterdir())) == 2  # the same picture is stored once


def test_text_that_is_not_a_picture_is_left_alone(tmp_path: Path) -> None:
    (tmp_path / "fake.png").write_text("not a picture")
    for text in (f"{tmp_path}/fake.png", f"{tmp_path}/gone.png", "see docs/a.png and b.py", "plain words"):
        assert PasteBox().fold(text, images_dir=tmp_path / "images") == text
    assert not (tmp_path / "images").exists()


def test_a_long_paste_that_names_a_picture_stays_one_block(tmp_path: Path) -> None:
    log = "\n".join([f"saved {_png(tmp_path / 'x.png')}"] * 12)
    assert PasteBox().fold(log, images_dir=tmp_path / "images") == "[pasted #1 · 12 lines]"


@pytest.mark.skipif(sys.platform != "darwin", reason="sips is part of macOS")
def test_a_photo_the_agents_cannot_read_becomes_a_png(tmp_path: Path) -> None:
    src = _png(tmp_path / "p.png", (20, 10))
    subprocess.run(["sips", "-s", "format", "tiff", str(src), "--out", str(tmp_path / "p.tiff")], check=True, capture_output=True)
    kept = images.keep(tmp_path / "p.tiff", tmp_path / "images")
    assert kept is not None and kept.suffix == ".png"
    assert [p.name for p in (tmp_path / "images").iterdir()] == [kept.name]


def test_a_typed_path_with_escaped_spaces_is_attached(tmp_path: Path) -> None:
    shot = _png(tmp_path / "my shot.png")
    for ref in (_dragged(shot), "@" + _dragged(shot), "look at @my\\ shot.png please"):
        assert [p for p, _, _ in expand_surgical_attachments(ref, tmp_path).attached] == [shot.resolve()], ref


def test_the_clipboard_gives_a_picture_or_nothing(tmp_path: Path, monkeypatch) -> None:
    asked: list[str] = []

    def fake(script: str, target: Path) -> str:
        asked.append(script)
        if "PNGf" in script:
            _png(target)
        return ""

    monkeypatch.setattr(images.sys, "platform", "darwin")
    monkeypatch.setattr(images, "_osascript", fake)
    kept = images.from_clipboard(tmp_path / "images")
    assert kept is not None and images.image_size(kept) == ("png", 12, 7)
    assert [p.name for p in (tmp_path / "images").iterdir()] == [kept.name]  # no half-written file left

    monkeypatch.setattr(images, "_osascript", lambda script, target: "")
    assert images.from_clipboard(tmp_path / "other") is None
    monkeypatch.setattr(images.sys, "platform", "linux")
    assert images.from_clipboard(tmp_path / "images") is None


def test_rat_clean_lists_old_kept_images(tmp_path: Path) -> None:
    kept = images.keep(_png(tmp_path / "a.png"), tmp_path / "images")
    assert [i.path for i in find_old(tmp_path, days=1, now=kept.stat().st_mtime + 3 * 86400)] == [kept]


def test_a_number_read_from_a_picture_is_not_an_unbacked_claim() -> None:
    from rat.adapters.base import AgentResult
    from rat.verifier import verify_result

    answer = AgentResult(agent_name="claude", exit_code=0, stdout="", stderr="", diff="", reported_claims=["The sign says 4712 files."])
    assert verify_result(answer, prompt="what does it say?").status == "low"
    assert verify_result(answer, prompt="what does it say?\n[IMAGE: /x/images/857a059bbe28.png]").status == "verified"
