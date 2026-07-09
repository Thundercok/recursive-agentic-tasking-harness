"""Values with $, # or spaces are written so other .env readers see them unchanged."""
from __future__ import annotations

import pytest

from rat import envfile


@pytest.mark.parametrize("value", ["pa$$w0rd", "x $HOME y", "abc#def", "with space", 'say "hi"', "back\\slash"])
def test_value_is_single_quoted_and_reads_back(tmp_path, value):
    envfile.set_key(tmp_path, "K", value)
    line = (tmp_path / ".env").read_text(encoding="utf-8").strip()
    assert line == f"K='{value}'"
    assert envfile.read(tmp_path)["K"] == value


def test_value_with_single_quote_still_reads_back(tmp_path):
    envfile.set_key(tmp_path, "K", "it's $x")
    assert envfile.read(tmp_path)["K"] == "it's $x"


def test_plain_value_stays_bare(tmp_path):
    envfile.set_key(tmp_path, "K", "sk-abc123")
    assert (tmp_path / ".env").read_text(encoding="utf-8") == "K=sk-abc123\n"
