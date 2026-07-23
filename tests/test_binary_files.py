from __future__ import annotations

import re
from pathlib import Path

from rat.commands.open_file import editor_command, opens_in_viewer
from rat.ui.text import diff_binary_paths, file_kind
from tests.test_turn_card import _card, _outcome


def _binary_diff(path: str) -> str:
    return (f"diff --git a/{path} b/{path}\n"
            f"Binary files a/{path} and b/{path} differ\n")


def _plain(s: str) -> str:
    return re.sub(r"\x1b\[[0-9;]*m", "", s)


def test_file_kind_by_extension() -> None:
    assert file_kind("scan.PNG") == "image"
    assert file_kind("report.docx") == "document"
    assert file_kind("main.py") == ""


def test_diff_binary_paths_finds_git_binary_entries() -> None:
    diff = _binary_diff("logo.bin") + "diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-x\n+y\n"
    assert diff_binary_paths(diff) == {"logo.bin"}


def test_docx_card_row_shows_kind_not_zero_counts() -> None:
    card = _plain(_card(_outcome(_binary_diff("notes/spec.docx"))))
    assert "document" in card and "/open" in card
    assert "+0" not in card


def test_binary_card_row_when_git_reports_binary_without_known_extension() -> None:
    card = _plain(_card(_outcome(_binary_diff("data.blob"))))
    assert "binary" in card and "/open" in card


def test_document_opens_in_system_viewer_even_with_editor_set(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("EDITOR", "vim")
    monkeypatch.delenv("VISUAL", raising=False)
    cmd = editor_command("spec.docx", tmp_path)
    assert cmd[-1] == "spec.docx"
    assert "vim" not in cmd[0]


def test_text_file_still_uses_editor(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("EDITOR", "vim")
    monkeypatch.delenv("VISUAL", raising=False)
    (tmp_path / "a.py").write_text("print(1)\n")
    assert not opens_in_viewer("a.py", tmp_path)
    assert editor_command("a.py", tmp_path)[0] == "vim"


def test_unknown_binary_by_nul_byte_opens_in_viewer(tmp_path: Path) -> None:
    (tmp_path / "blob.dat").write_bytes(b"\x00\x01\x02binary")
    assert opens_in_viewer("blob.dat", tmp_path)


def _make_docx(path: Path, paras: list[str]) -> None:
    import zipfile

    body = "".join(f"<w:p><w:r><w:t>{p}</w:t></w:r></w:p>" for p in paras)
    xml = ('<?xml version="1.0" encoding="UTF-8"?>'
           '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
           f"<w:body>{body}</w:body></w:document>")
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("word/document.xml", xml)


def test_docx_paragraphs_are_read_from_the_archive(tmp_path: Path) -> None:
    from rat.commands.inline_view import docx_paragraphs

    f = tmp_path / "spec.docx"
    _make_docx(f, ["Title", "", "Body text"])
    assert docx_paragraphs(f) == ["Title", "", "Body text"]


def test_show_inline_prints_docx_text(tmp_path: Path, capsys) -> None:
    from rat.commands.inline_view import show_inline

    f = tmp_path / "spec.docx"
    _make_docx(f, ["Hello docx", "Second"])
    assert show_inline(f) is True
    out = capsys.readouterr().out
    assert "Hello docx" in out and "Second" in out


def test_run_open_shows_docx_inline_without_launching_an_app(tmp_path: Path, monkeypatch, capsys) -> None:
    from rat.commands import open_file

    _make_docx(tmp_path / "spec.docx", ["Inline text"])

    def _no_launch(*a, **k):
        raise AssertionError("should not launch an app")

    monkeypatch.setattr(open_file, "_launch_editor", _no_launch)
    open_file.run_open("spec.docx", "", tmp_path)
    assert "Inline text" in capsys.readouterr().out


def test_image_uses_the_existing_preview_renderer(tmp_path: Path, monkeypatch, capsys) -> None:
    from rat.commands import inline_view
    from rat.ui import text

    img = tmp_path / "pic.png"
    img.write_bytes(b"\x89PNG\r\n\x1a\n")
    monkeypatch.delenv("RAT_IMG_PREVIEW", raising=False)
    monkeypatch.setattr(text, "_render_md_image", lambda fp, mode, cols: "PREVIEW-ART")
    assert inline_view.show_inline(img) is True
    assert "PREVIEW-ART" in capsys.readouterr().out


def test_image_preview_off_falls_back_to_system_viewer(tmp_path: Path, monkeypatch) -> None:
    from rat.commands import inline_view

    img = tmp_path / "pic.png"
    img.write_bytes(b"\x89PNG\r\n\x1a\n")
    monkeypatch.setenv("RAT_IMG_PREVIEW", "0")
    assert inline_view.show_inline(img) is False


def test_docx_text_box_fallback_is_not_listed_twice(tmp_path: Path) -> None:
    import zipfile

    from rat.commands.inline_view import docx_paragraphs

    f = tmp_path / "boxed.docx"
    xml = ('<?xml version="1.0" encoding="UTF-8"?>'
           '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
           ' xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">'
           "<w:body><w:p><w:r><mc:AlternateContent>"
           "<mc:Choice><w:r><w:t>Boxed</w:t></w:r></mc:Choice>"
           "<mc:Fallback><w:r><w:t>Boxed</w:t></w:r></mc:Fallback>"
           "</mc:AlternateContent></w:r></w:p></w:body></w:document>")
    with zipfile.ZipFile(f, "w") as zf:
        zf.writestr("word/document.xml", xml)
    assert docx_paragraphs(f) == ["Boxed"]
