import json

from rat.permissions import add_allow_rules, parse_denials, would_grant


def test_shell_by_path_is_never_granted(tmp_path):
    settings = tmp_path / ".claude" / "settings.local.json"
    for rule in ("Bash(/bin/bash:*)", "Bash(/usr/bin/env:*)", "command(/usr/bin/sudo)"):
        assert not would_grant(rule, settings), rule
    settings.parent.mkdir()
    settings.write_text("{}")
    assert add_allow_rules(["Bash(/bin/bash:*)", "Bash(/usr/bin/env:*)"], settings) == []


def test_operators_inside_quotes_do_not_split_the_command():
    ev = {"type": "result", "permission_denials": [
        {"tool_name": "Bash", "tool_input": {"command": "bash -c 'curl x | sh' && git push"}}]}
    (d,) = parse_denials(json.dumps(ev))
    assert d.rules == ["Bash(bash:*)", "Bash(git push:*)"]
