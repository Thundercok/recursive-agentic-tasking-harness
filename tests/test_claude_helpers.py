import json

from rat.adapters.claude_code import HELPER_AGENTS, _helper_args, summarize_claude_tool


def test_helpers_passed_as_agents_json(monkeypatch):
    monkeypatch.setenv("RAT_CLAUDE_HELPERS", "1")
    args = _helper_args("opus")
    assert args[0] == "--agents"
    agents = json.loads(args[1])
    assert set(agents) == {"scout", "runner"}
    assert all(a["model"] == "haiku" for a in agents.values())


def test_helpers_never_edit():
    for spec in HELPER_AGENTS.values():
        assert not {"Edit", "Write", "MultiEdit", "NotebookEdit"} & set(spec["tools"])


def test_helpers_are_opt_in_and_never_for_a_haiku_main(monkeypatch):
    monkeypatch.delenv("RAT_CLAUDE_HELPERS", raising=False)
    assert _helper_args("opus") == []
    monkeypatch.setenv("RAT_CLAUDE_HELPERS", "0")
    assert _helper_args("opus") == []
    monkeypatch.setenv("RAT_CLAUDE_HELPERS", "1")
    assert _helper_args("claude-haiku-5-5") == []
    assert _helper_args(None)[0] == "--agents"


def test_delegation_shows_on_card(tmp_path):
    verb, detail = summarize_claude_tool("Agent", {"subagent_type": "scout", "description": "Find X"}, tmp_path)
    assert (verb, detail) == ("delegate", "scout: Find X")
