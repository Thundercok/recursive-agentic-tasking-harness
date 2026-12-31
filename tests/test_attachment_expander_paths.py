"""The Desk sends each attached file as a line holding its absolute path in rat's state folder.
The expander must inline it whatever the folder (Linux ~/.local/state, Windows, /home), with spaces
and non-ASCII letters in the name."""
from __future__ import annotations

from pathlib import Path

import pytest

from rat import token_diet_surgical as tds
from rat.token_diet_surgical import expand_surgical_attachments


@pytest.fixture
def state(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    # A state folder outside /tmp, /Users, /var, /opt and /private, like Linux's ~/.local/state/rat.
    home = Path.home()
    if not home.is_absolute() or str(home).startswith(("/tmp", "/Users", "/var", "/opt", "/private")):
        pytest.skip("needs a home folder outside the old allow-list")
    import tempfile
    root = Path(tempfile.mkdtemp(prefix=".rat-test-state-", dir=home))
    monkeypatch.setenv("RAT_STATE_DIR", str(root))
    monkeypatch.delenv("WAKEUP_STATE_DIR", raising=False)
    yield root
    import shutil
    shutil.rmtree(root, ignore_errors=True)


def _attach(state: Path, name: str, body: str, sub: str = "attachments") -> Path:
    p = state / sub / name
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(body, encoding="utf-8")
    return p


@pytest.mark.parametrize("name", ["5891b5b522d5df08-nospace.md", "5891b5b522d5df08-My notes.md",
                                  "5891b5b522d5df08-Báo cáo tháng 12.md", "5891b5b522d5df08-日本語 メモ.txt"])
def test_an_attachment_line_in_the_state_folder_is_inlined(state: Path, tmp_path: Path, name: str) -> None:
    att = _attach(state, name, "SECRET-BODY-42\n")
    res = expand_surgical_attachments(f"{att}\n\nsummarize the attached file", tmp_path)
    assert [p for p, _, _ in res.attached] == [att.resolve()]
    assert "SECRET-BODY-42" in res.expanded_prompt


def test_an_attached_image_line_is_attached(state: Path, tmp_path: Path) -> None:
    img = state / "images" / "b1ff9c8ea3a7.png"
    img.parent.mkdir(parents=True)
    img.write_bytes(b"\x89PNG\r\n\x1a\n")
    res = expand_surgical_attachments(f"{img}\nwhat is this", tmp_path)
    assert [p for p, _, _ in res.attached] == [img.resolve()]
    assert f"[IMAGE: {img.resolve()}]" in res.expanded_prompt


def test_a_spaced_attachment_named_inside_a_sentence_is_inlined_when_on_its_own_line(state: Path, tmp_path: Path) -> None:
    a = _attach(state, "aaaaaaaaaaaaaaaa-First file.md", "ONE\n")
    b = _attach(state, "bbbbbbbbbbbbbbbb-Second file.csv", "a,b\n1,2\n")
    res = expand_surgical_attachments(f"  {a}  \n'{b}'\ncompare them", tmp_path)
    assert sorted(p for p, _, _ in res.attached) == sorted([a.resolve(), b.resolve()])


def test_a_line_outside_the_state_folders_is_not_read(state: Path, tmp_path: Path) -> None:
    home_file = state.parent / f"{state.name}-outside notes.md"
    home_file.write_text("NOT-AN-ATTACHMENT\n", encoding="utf-8")
    try:
        res = expand_surgical_attachments(f"{home_file}\nhi", tmp_path)
    finally:
        home_file.unlink()
    assert res.attached == [] and "NOT-AN-ATTACHMENT" not in res.expanded_prompt
    other = _attach(state, "x.md", "IN-STATE-ROOT\n", sub="sessions")
    res = expand_surgical_attachments(f"{other}\nhi", tmp_path)
    assert res.attached == []


def test_a_missing_attachment_line_attaches_nothing(state: Path, tmp_path: Path) -> None:
    res = expand_surgical_attachments(f"{state / 'attachments' / 'gone file.md'}\nhi", tmp_path)
    assert res.attached == []


@pytest.mark.parametrize("line,expected", [
    ("C:\\Users\\me\\AppData\\Local\\rat\\attachments\\5891b5b522d5df08-My notes.md", True),
    ("C:/Users/me/rat/images/b1.png", True),
    ("\\\\server\\share\\rat\\attachments\\a.md", True),
    ("/home/me/.local/state/rat/attachments/a b.md", True),
    ("~/.local/state/rat/attachments/a b.md", True),
    ("notes.md", False),
    ("C: drive is full", False),
    ("summarize this", False),
])
def test_absolute_path_lines_are_recognised_for_every_os(line: str, expected: bool) -> None:
    assert tds._is_absolute_path_text(line) is expected


def test_windows_attachment_folder_match_ignores_case_and_slash_kind() -> None:
    roots = [r"C:\Users\Me\AppData\Local\rat\attachments"]
    assert tds._under_any(r"c:/users/me/appdata/local/rat/attachments/5891b5b522d5df08-My notes.md", roots, windows=True)
    assert not tds._under_any(r"C:\Users\Me\AppData\Local\rat\attachments-old\a.md", roots, windows=True)
    assert not tds._under_any(r"C:\Users\Me\AppData\Local\rat\attachments\..\secrets.md", roots, windows=True)


def test_an_attachment_path_inside_a_sentence_is_inlined(state: Path, tmp_path: Path) -> None:
    a = _attach(state, "cccccccccccccccc-plan.md", "PLAN-BODY\n")
    b = _attach(state, "dddddddddddddddd-My plan.md", "SPACED-BODY\n")
    escaped = str(b).replace(" ", "\\ ")
    res = expand_surgical_attachments(f"read {a}, then ({escaped}) and compare", tmp_path)
    assert sorted(p for p, _, _ in res.attached) == sorted([a.resolve(), b.resolve()])
