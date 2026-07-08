import json

from agent_p_core.adapters.claude_code import HELPER_AGENTS, _add_system_prompt, _helper_args, summarize_claude_tool


def test_helpers_passed_as_agents_json(monkeypatch):
    monkeypatch.delenv("AGENT_P_CLAUDE_HELPERS", raising=False)
    args = _helper_args("opus")
    assert args[0] == "--agents"
    agents = json.loads(args[1])
    assert set(agents) == {"scout", "runner"}
    assert all(a["model"] == "haiku" for a in agents.values())


def test_helpers_never_edit():
    for spec in HELPER_AGENTS.values():
        assert not {"Edit", "Write", "MultiEdit", "NotebookEdit"} & set(spec["tools"])


def test_helpers_off_by_env_or_haiku_main(monkeypatch):
    monkeypatch.setenv("AGENT_P_CLAUDE_HELPERS", "0")
    assert _helper_args("opus") == []
    monkeypatch.delenv("AGENT_P_CLAUDE_HELPERS")
    assert _helper_args("claude-haiku-5-5") == []
    assert _helper_args(None)[0] == "--agents"


def test_delegation_shows_on_card(tmp_path):
    verb, detail = summarize_claude_tool("Agent", {"subagent_type": "scout", "description": "Find X"}, tmp_path)
    assert (verb, detail) == ("delegate", "scout: Find X")


def test_system_prompt_text_joins_the_existing_flag():
    cmd = ["claude", "--append-system-prompt", "user rules"]
    _add_system_prompt(cmd, "rule")
    assert cmd == ["claude", "--append-system-prompt", "user rules\n\nrule"]
    cmd = ["claude"]
    _add_system_prompt(cmd, "rule")
    assert cmd == ["claude", "--append-system-prompt", "rule"]
