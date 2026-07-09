"""Progress-bar output collapses to its latest state instead of filling the agent's context."""
from __future__ import annotations

from rat.log_compressor import _collapse_consecutive_repeats, strip_ansi_and_progress


def test_carriage_return_overwrites_keep_the_last():
    raw = "Downloading model 10%\rDownloading model 55%\rDownloading model 100%\nDone\r\nnext"
    assert strip_ansi_and_progress(raw) == "Downloading model 100%\nDone\nnext"


def test_percent_lines_collapse_to_the_latest():
    lines, n = _collapse_consecutive_repeats(["progress 5%", "progress 7%", "progress 9%", "ok"])
    assert lines == ["progress 9%  [×3]", "ok"] and n == 2
    lines, n = _collapse_consecutive_repeats(["took 5ms", "took 6ms", "took 7ms"])
    assert lines == ["took 7ms  [×3]"] and n == 2
