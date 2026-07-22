"""Soft-denied action detection and allow-rule granting (rat.permissions)."""
from __future__ import annotations

import json
from pathlib import Path

from rat.permissions import add_allow_rules, is_denied, parse_denials, suggest_rules

# Shape copied from a real agy 1.5.25 stream (raw/rat-agy-gemini-37cf89.json), trimmed.
_DENIED_STEP = json.dumps({
    "event": "step_update",
    "step_update": {
        "step_index": 20, "state": "ERROR", "step_type": "tool", "tool_name": "run_command",
        "tool_info": {
            "name": "run_command",
            "parameters": {"CommandLine": 'git add rat/engine.py && git commit -m "msg" && git push'},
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


def test_recovers_target_from_failed_command_step_when_summary_has_none() -> None:
    step = _DENIED_STEP.replace("permission check failed", "blocked").replace("denied permission", "blocked")
    ds = parse_denials(step + "\n" + _RESULT)
    assert len(ds) == 1
    assert ds[0].target.startswith("git add")
    assert ds[0].rules == ["command(git add)", "command(git commit)", "command(git push)"]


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


def test_turn_keeps_claims_and_denials_across_reload(tmp_path: Path) -> None:
    from rat.config import WakeupConfig
    from rat.store import SessionTurn, WorkspaceStore

    cfg = WakeupConfig(state_dir=tmp_path / "state", project_roots=(tmp_path,))
    proj = tmp_path / "proj"
    proj.mkdir()
    denied = [{"action": "command", "target": "git push", "rules": ["command(git push)"]}]
    WorkspaceStore(cfg).append_turn(
        proj, SessionTurn.make("agy", "p", "r", "low", unsupported_claims=["file_not_in_diff(x): c"], denied=denied), chat_id="c1"
    )
    t = WorkspaceStore(cfg).load_turns(proj, chat_id="c1")[-1]  # fresh store = simulated restart
    assert t.unsupported_claims == ["file_not_in_diff(x): c"]
    assert t.denied == denied


def test_old_turn_lines_without_new_fields_still_load(tmp_path: Path) -> None:
    from rat.config import WakeupConfig
    from rat.store import SessionTurn, WorkspaceStore

    cfg = WakeupConfig(state_dir=tmp_path / "state", project_roots=(tmp_path,))
    proj = tmp_path / "proj"
    proj.mkdir()
    store = WorkspaceStore(cfg)
    fp = store.append_turn(proj, SessionTurn.make("agy", "p", "r", "verified"), chat_id="c1")
    fp.write_text(json.dumps({"timestamp": "t", "agent": "agy", "prompt": "p", "response": "r", "verdict": "verified"}) + "\n")
    t = store.load_turns(proj, chat_id="c1")[-1]
    assert t.unsupported_claims == [] and t.denied == []


def test_claude_result_text_is_not_a_denial() -> None:
    # Claude's stream ends in {"type": "result", "result": "<reply text>"}; it is parsed on every turn.
    line = json.dumps({"type": "result", "subtype": "success", "result": "All done"})
    assert parse_denials(line) == []


def test_non_dict_step_update_is_ignored() -> None:
    assert parse_denials(json.dumps({"event": "step_update", "step_update": "x"})) == []


def test_claude_code_permission_denials_become_claude_rules(tmp_path) -> None:
    import json

    from rat.permissions import add_allow_rules, claude_settings_path, parse_denials, rule_state

    result = {"type": "result", "result": "done", "permission_denials": [
        {"tool_name": "Bash", "tool_input": {"command": "git push origin main && ./aio-messenger --stop"}},
        {"tool_name": "Edit", "tool_input": {"file_path": "/tmp/a.txt"}},
    ]}
    got = parse_denials(json.dumps(result) + "\n")
    assert got[0].rules == ["Bash(git push:*)", "Bash(./aio-messenger:*)"]
    assert got[1].rules == ["Edit(/tmp/a.txt)"]

    dest = claude_settings_path(tmp_path)
    added = add_allow_rules(["Bash(git push:*)", "Edit(/x/.claude/settings.json)", "Bash(*)"], dest)
    assert added == ["Bash(git push:*)"]  # self-escalation and catch-alls are refused
    assert rule_state("Bash(git push:*)", dest) == "allow"


def test_blocked_turn_is_flagged_for_an_immediate_allow_prompt() -> None:
    import json
    from types import SimpleNamespace

    from rat.ui.events import _was_blocked

    denied = json.dumps({"type": "result", "permission_denials": [{"tool_name": "Bash", "tool_input": {"command": "ls"}}]})
    mk = lambda out, cancelled=False: SimpleNamespace(cancelled=cancelled, outcome=SimpleNamespace(result=SimpleNamespace(stdout=out)))
    assert _was_blocked(mk(denied)) is True
    assert _was_blocked(mk('{"type": "result"}')) is False
    assert _was_blocked(mk(denied, cancelled=True)) is False
    assert _was_blocked(SimpleNamespace(cancelled=False, outcome=None)) is False


def test_edit_file_path_param_and_msg_fallback() -> None:
    step = lambda params: json.dumps({
        "event": "step_update",
        "step_update": {
            "state": "ERROR", "step_type": "tool", "tool_name": "edit_file",
            "tool_info": {"parameters": params, "error": {"message": "user denied permission for write_file(/tmp/x.md)"}},
        },
    })
    assert parse_denials(step({"Path": "/tmp/y.md"}))[0].rules == ["write_file(/tmp/y.md)"]
    assert parse_denials(step({}))[0].rules == ["write_file(/tmp/x.md)"]


def test_allow_dedupes_denied_and_explains_empty_rules(tmp_path: Path, capsys) -> None:
    from types import SimpleNamespace

    from rat.commands.cmd_changes import _cmd_allow

    denied = [
        {"action": "command", "target": "", "rules": []},
        {"action": "command", "target": "", "rules": []},
        {"action": "command", "target": "ls && du", "rules": []},
    ]
    ctx = SimpleNamespace(
        engine=SimpleNamespace(store=SimpleNamespace(load_turns=lambda *a, **k: [SimpleNamespace(denied=denied, prompt="")])),
        sessions=SimpleNamespace(state=SimpleNamespace(turbo=False)),
        turbo_streak=0,
        cwd=tmp_path,
        chat_id="c1",
    )
    _cmd_allow("/allow", ctx)
    out = capsys.readouterr().out
    assert out.count("command (target not reported)") == 1
    assert "didn't report the target" in out
    assert "no safe rule could be built" in out
