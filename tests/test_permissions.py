"""Soft-denied action detection and allow-rule granting (rat_core.permissions)."""
from __future__ import annotations

import json
from pathlib import Path

from rat_core.permissions import add_allow_rules, is_denied, parse_denials, suggest_rules

# Shape copied from a real agy 1.5.25 stream (raw/heyrat-agy-gemini-37cf89.json), trimmed.
_DENIED_STEP = json.dumps({
    "event": "step_update",
    "step_update": {
        "step_index": 20, "state": "ERROR", "step_type": "tool", "tool_name": "run_command",
        "tool_info": {
            "name": "run_command",
            "parameters": {"CommandLine": 'git add rat_core/engine.py && git commit -m "msg" && git push'},
            "error": {"type": "TOOL_ERROR", "message": 'permission check failed for unsandboxed "git push": user denied permission to run command'},
        },
    },
})
_RESULT = json.dumps({"event": "result", "result": {"status": "SUCCESS", "denied_actions": [{"action": "command", "display_name": "Bash"}]}})


def test_parses_exact_command_from_denied_step() -> None:
    ds = parse_denials(_DENIED_STEP + "\n" + _RESULT)
    assert len(ds) == 1
    assert ds[0].action == "command"
    assert ds[0].rules == ["command(git add)", "command(git commit)", "command(git push)"]


def test_falls_back_to_result_summary_without_target() -> None:
    ds = parse_denials(_RESULT)
    assert [(d.action, d.target, d.rules) for d in ds] == [("command", "", [])]


def test_ordinary_tool_errors_are_not_denials() -> None:
    other = _DENIED_STEP.replace("permission check failed", "file not found").replace("denied permission", "oops")
    assert parse_denials(other) == []


def test_prefix_never_includes_flags_or_paths() -> None:
    assert suggest_rules("command", "rm -rf build") == ["command(rm)"]
    assert suggest_rules("command", "python3 ./x.py") == ["command(python3)"]
    assert suggest_rules("command", "npm run build | tee log") == ["command(npm run)", "command(tee)"]


def test_add_allow_rules_creates_and_dedupes(tmp_path: Path) -> None:
    p = tmp_path / "antigravity-cli" / "settings.json"
    assert add_allow_rules(["command(git push)"], p) == ["command(git push)"]
    assert add_allow_rules(["command(git push)"], p) == []
    assert json.loads(p.read_text())["permissions"]["allow"] == ["command(git push)"]


def test_granting_moves_rule_out_of_ask_but_never_touches_deny(tmp_path: Path) -> None:
    p = tmp_path / "settings.json"
    p.write_text(json.dumps({"permissions": {"ask": ["command(git push)"], "deny": ["command(git push -f)"]}}))
    assert add_allow_rules(["command(git push)"], p) == ["command(git push)"]
    perms = json.loads(p.read_text())["permissions"]
    assert perms["ask"] == [] and perms["allow"] == ["command(git push)"]
    assert perms["deny"] == ["command(git push -f)"]
    assert is_denied("command(git push -f)", p) and not is_denied("command(git push)", p)


def test_refuses_rules_that_let_agent_edit_its_own_settings(tmp_path: Path) -> None:
    p = tmp_path / "antigravity-cli" / "settings.json"
    bad = [f"write_file({p.parent})", f"write_file({p})", f"write_file({tmp_path})", "write_file(*)"]
    assert add_allow_rules(bad + [f"write_file({tmp_path / 'other'})"], p) == [f"write_file({tmp_path / 'other'})"]
