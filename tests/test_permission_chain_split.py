import json

from rat.permissions import _chain_segments, parse_denials


def test_newline_separated_commands_each_get_a_rule():
    ev = {"type": "result", "permission_denials": [
        {"tool_name": "Bash", "tool_input": {"command": "cd build\nrm -rf dist"}}]}
    (d,) = parse_denials(json.dumps(ev))
    assert d.rules == ["Bash(cd:*)", "Bash(rm:*)"]


def test_background_ampersand_splits_but_redirects_do_not():
    assert _chain_segments("sleep 1 & curl x") == ["sleep 1", "curl x"]
    assert _chain_segments("make 2>&1 | tee log") == ["make 2>&1", "tee log"]
    assert _chain_segments("make &> log") == ["make &> log"]
    assert _chain_segments("make |& tee log") == ["make", "tee log"]
    assert _chain_segments("echo 'a & b'") == ["echo 'a & b'"]
