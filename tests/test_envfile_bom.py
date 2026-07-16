from pathlib import Path

from rat import envfile


def test_first_key_after_a_bom_is_read(tmp_path: Path) -> None:
    (tmp_path / ".env").write_bytes("﻿API_KEY=one\nOTHER=2\n".encode())
    assert envfile.read(tmp_path) == {"API_KEY": "one", "OTHER": "2"}


def test_set_key_replaces_the_line_after_a_bom(tmp_path: Path) -> None:
    (tmp_path / ".env").write_bytes("﻿API_KEY=one\nOTHER=2\n".encode())
    envfile.set_key(tmp_path, "API_KEY", "two")
    text = (tmp_path / ".env").read_text(encoding="utf-8-sig")
    assert text.count("API_KEY=") == 1
    assert envfile.read(tmp_path)["API_KEY"] == "two"


def test_remove_key_after_a_bom(tmp_path: Path) -> None:
    (tmp_path / ".env").write_bytes("﻿API_KEY=one\nOTHER=2\n".encode())
    assert envfile.remove_key(tmp_path, "API_KEY") is True
    assert envfile.read(tmp_path) == {"OTHER": "2"}
