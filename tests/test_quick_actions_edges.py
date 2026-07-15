from pathlib import Path

import pytest

from rat.quick_actions import extract_actions


@pytest.fixture(autouse=True)
def _tools_on_path(monkeypatch):
    monkeypatch.setattr("rat.quick_actions.shutil.which", lambda b: f"/bin/{b}" if b in {"head", "id", "file", "pytest"} else None)


def test_lines_of_a_python_fence_are_not_offered_as_commands(tmp_path: Path):
    reply = "Fix:\n\n```python\nhead = self.head\nid = head.value\nfile = open('log.txt')\n```\n"
    assert [a for a in extract_actions(reply, tmp_path) if a.kind == "run"] == []


def test_shell_fences_still_give_commands(tmp_path: Path):
    reply = "```sh\npytest -q tests\n```\n```\npytest -x\n```\n"
    assert [a.value for a in extract_actions(reply, tmp_path) if a.kind == "run"] == ["pytest -q tests", "pytest -x"]


def test_url_with_parentheses_is_kept_whole(tmp_path: Path):
    reply = "See https://en.wikipedia.org/wiki/Python_(programming_language). Also (https://example.com/a)."
    assert [a.value for a in extract_actions(reply, tmp_path) if a.kind == "open"] == [
        "https://en.wikipedia.org/wiki/Python_(programming_language)", "https://example.com/a"]


def test_backticked_code_constants_are_not_env_keys(tmp_path: Path):
    reply = "I raised `MAX_RETRIES` to 5 and `DEFAULT_TIMEOUT` to 30s in config.py. Put `NODE_ENV` in your .env."
    assert [a.value for a in extract_actions(reply, tmp_path) if a.kind == "env"] == ["NODE_ENV"]
