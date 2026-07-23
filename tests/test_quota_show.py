"""`rat quota` with no lane shows the readings rat routes by instead of an argparse error."""
from __future__ import annotations

import pytest

from rat import cli


def test_quota_without_lane_shows_readings(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    assert cli.main(["quota"]) == 0
    assert "no quota readings yet" in capsys.readouterr().out
    assert cli.main(["quota", "claude", "80", "45"]) == 0
    assert cli.main(["quota", "credits", "1200"]) == 0
    capsys.readouterr()
    assert cli.main(["quota"]) == 0
    out = capsys.readouterr().out
    assert "claude      7d 80% · 5h 45% left" in out and "1200 AI credits" in out


def test_quota_lane_without_number_says_what_to_give(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    with pytest.raises(SystemExit) as ex:
        cli.main(["quota", "claude"])
    assert ex.value.code == 2
    assert "rat quota claude 80" in capsys.readouterr().err
