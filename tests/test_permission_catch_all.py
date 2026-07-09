"""/allow never grants a rule that would allow every command or every file."""
from __future__ import annotations

import json

import pytest

from rat.permissions import add_allow_rules

CATCH_ALL = [
    "Bash", "Edit", "Bash(bash:*)", "Bash(sh:*)", "Bash(sudo:*)", "Bash(env:*)", "Bash(xargs:*)", "Bash(eval:*)",
    "Edit(**)", "Edit(/**)", "Edit(~/**)", "Write(//**)", "command(bash)", "command(sudo)",
]


@pytest.mark.parametrize("rule", CATCH_ALL)
def test_catch_all_rule_is_refused(tmp_path, rule):
    settings = tmp_path / ".claude" / "settings.local.json"
    assert add_allow_rules([rule], settings) == []
    assert not settings.exists() or rule not in json.loads(settings.read_text())["permissions"]["allow"]


def test_scoped_rules_still_granted(tmp_path):
    settings = tmp_path / ".claude" / "settings.local.json"
    rules = ["Bash(git push:*)", "Bash(npm run:*)", "Edit(src/app.py)", "command(pytest)"]
    assert add_allow_rules(rules, settings) == rules
