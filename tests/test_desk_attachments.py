"""Files attached in the Web Desk (POST /api/rat/files) are kept in state/attachments.

Each attach wrote a new <time>-<hash>-<name> copy (the hash of the first 4 KB and the length), `rat clean` never
removed any, and the name kept ASCII only: "Báo cáo.docx" reached the agent as "B_o_c_o.docx". Now the same bytes
are the same file, a name keeps its letters (only what a file name can't hold on Windows, macOS or Linux goes), and
`rat clean` removes attachments no chat mentions once they are as old as its other files (--days, 14 by default).
"""
from __future__ import annotations

import base64
import json
import os
import time
from pathlib import Path

from rat.clean import find_old, run_clean
from tests.desk_call import desk_json

FILES = "archive.post_rat_files"


def _attach(state: Path, name: str, data: bytes) -> dict:
    return desk_json(FILES, {"filename": name, "b64": base64.b64encode(data).decode()}, state=state)


def test_a_vietnamese_name_keeps_its_letters(tmp_path: Path):
    got = _attach(tmp_path / "state", "Báo cáo quý 4.docx", b"report")
    assert got["ok"] is True and got["name"] == "Báo cáo quý 4.docx"
    assert Path(got["path"]).name.endswith("-Báo cáo quý 4.docx"), got["path"]
    assert Path(got["path"]).read_bytes() == b"report"


def test_the_same_bytes_are_kept_once(tmp_path: Path):
    state = tmp_path / "state"
    first = _attach(state, "notes.md", b"# same")
    again = _attach(state, "notes.md", b"# same")
    renamed = _attach(state, "copy of notes.md", b"# same")
    other = _attach(state, "notes.md", b"# other")
    assert first["path"] == again["path"] != renamed["path"]  # another name answers with its own name
    assert os.stat(first["path"]).st_ino == os.stat(renamed["path"]).st_ino  # one stored copy (a hard link)
    assert other["path"] != first["path"]
    assert sorted(p.name for p in (state / "attachments").iterdir()) == sorted(
        {Path(first["path"]).name, Path(renamed["path"]).name, Path(other["path"]).name})


def test_a_file_that_differs_after_4kb_is_another_file(tmp_path: Path):
    state = tmp_path / "state"
    a = _attach(state, "data.csv", b"x" * 5000 + b"a")
    b = _attach(state, "data.csv", b"x" * 5000 + b"b")
    assert a["path"] != b["path"] and Path(b["path"]).read_bytes().endswith(b"b")


def test_characters_no_file_system_takes_are_dropped(tmp_path: Path):
    got = _attach(tmp_path / "state", 'a<b>c:d"e|f?g*h\x01i\x7fj. .txt', b"x")
    name = Path(got["path"]).name
    assert not set('<>:"|?*\\/\x01\x7f') & set(name), name
    assert name.endswith("-a_b_c_d_e_f_g_h_i_j.txt"), name
    # a path in the name is only its last part
    assert Path(_attach(tmp_path / "state", "../../etc/passwd.txt", b"y")["path"]).parent == tmp_path / "state" / "attachments"


def _age(path: Path, days: float) -> None:
    t = time.time() - days * 86400
    os.utime(path, (t, t))


def test_rat_clean_removes_old_attachments_no_chat_mentions(tmp_path: Path, capsys):
    state = tmp_path / "state"
    old_unused = Path(_attach(state, "old.txt", b"old")["path"])
    old_used = Path(_attach(state, "Hợp đồng.pdf", b"%PDF used")["path"])
    new_unused = Path(_attach(state, "new.txt", b"new")["path"])
    chat = state / "sessions" / "abc123" / "c1.jsonl"
    chat.parent.mkdir(parents=True)
    chat.write_text(json.dumps({"prompt": f"read @{old_used}", "response": "ok"}, ensure_ascii=False) + "\n",
                    encoding="utf-8")
    for p in (old_unused, old_used):
        _age(p, 20)
    items = [i for i in find_old(state, days=14) if i.why == "attachments"]
    assert [i.path for i in items] == [old_unused]
    run_clean(state, days=14, yes=True)
    assert not old_unused.exists() and old_used.exists() and new_unused.exists()
    assert "attachments" in capsys.readouterr().out


def test_attaching_an_old_file_again_makes_it_new(tmp_path: Path):
    state = tmp_path / "state"
    p = Path(_attach(state, "a.txt", b"again")["path"])
    _age(p, 20)
    assert Path(_attach(state, "a.txt", b"again")["path"]) == p
    assert [i for i in find_old(state, days=14) if i.why == "attachments"] == []
