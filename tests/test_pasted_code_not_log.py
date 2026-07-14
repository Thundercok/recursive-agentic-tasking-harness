"""Regression tests: source code pasted into a prompt is not mistaken for a log and cut."""
from __future__ import annotations

from pathlib import Path

from rat.log_compressor import looks_like_log_or_tool_output
from rat.token_diet_surgical import expand_surgical_attachments

_HEAD = '''import json

def load(path):
    try:
        return json.load(open(path))
    except ValueError:
        return {}

def parse(x):
    try:
        return int(x)
    except ValueError:
        return 0
    except TypeError:
        return 0

def check(x):
    if x is None:
        raise RuntimeError("missing")
    return x
'''


def _module() -> str:
    body = "\n".join(f"def compute_{i}(a, b):\n    total = a + b * {i}\n    return total\n" for i in range(35))
    return _HEAD + "\n" + body


def test_pasted_python_module_reaches_the_agent_whole(tmp_path: Path) -> None:
    code = _module()
    prompt = "Review this module, I think compute_17 has the wrong multiplier:\n\n" + code + "\nThanks."

    res = expand_surgical_attachments(prompt, tmp_path)

    assert res.expanded_prompt == prompt
    assert "def compute_17" in res.expanded_prompt
    assert not res.events


def test_real_test_log_with_traceback_is_still_a_log() -> None:
    log = "\n".join(f"tests/test_m.py::test_case_{i} PASSED  [{i}%]" for i in range(60))
    log += (
        "\nTraceback (most recent call last):\n"
        '  File "app.py", line 3, in parse\n'
        "    return int(x)\n"
        "ValueError: invalid literal for int()\n"
        "FAILED tests/test_m.py::test_parse - ValueError\n"
        "1 failed, 60 passed in 0.52s\n"
    )
    assert looks_like_log_or_tool_output(log)


def test_logfmt_log_is_still_a_log() -> None:
    log = "\n".join(f"level=info ts=2026-01-01T00:00:{i:02d} msg=\"request served\" status=200" for i in range(50))
    log += "\nlevel=error msg=\"request failed\" err=\"Traceback: ValueError\"\n" * 5
    assert looks_like_log_or_tool_output(log)
