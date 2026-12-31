"""The same bytes attached under a second name answer with that name: the chip and the path given to the agent named
the first file ("Budget 2026.csv") for the one the user attached as "Q4 report.csv". One stored copy stays: the
second name is a hard link to it (a copy where the file system has none)."""
from __future__ import annotations

import base64
import os
from pathlib import Path

from tests.desk_call import desk_json

FILES = "archive.post_rat_files"


def _attach(state: Path, name: str, data: bytes) -> dict:
    return desk_json(FILES, {"filename": name, "b64": base64.b64encode(data).decode()}, state=state)


def test_a_second_name_for_the_same_bytes_answers_with_that_name(tmp_path: Path):
    state = tmp_path / "state"
    data = b"q,amount\n4,1200\n"
    first = _attach(state, "Budget 2026.csv", data)
    second = _attach(state, "Q4 report.csv", data)
    assert Path(first["path"]).name.endswith("-Budget 2026.csv")
    assert Path(second["path"]).name.endswith("-Q4 report.csv"), second["path"]
    assert second["name"] == "Q4 report.csv"
    assert Path(second["path"]).read_bytes() == data
    # one stored copy: the same file under two names
    if hasattr(os, "link"):
        assert os.stat(first["path"]).st_ino == os.stat(second["path"]).st_ino
    # each name attached again answers with itself, and makes no new file
    assert _attach(state, "Budget 2026.csv", data)["path"] == first["path"]
    assert _attach(state, "Q4 report.csv", data)["path"] == second["path"]
    assert len(list((state / "attachments").iterdir())) == 2


def test_another_extension_keeps_its_own(tmp_path: Path):
    state = tmp_path / "state"
    _attach(state, "notes.md", b"same text")
    txt = _attach(state, "notes.txt", b"same text")
    assert Path(txt["path"]).name.endswith("-notes.txt"), txt["path"]
