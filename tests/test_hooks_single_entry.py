import json

from rat import hooks


def _write(tmp_path, data):
    (tmp_path / ".rat").mkdir()
    (tmp_path / ".rat" / "hooks.json").write_text(json.dumps(data))


def test_an_event_written_as_one_string_is_loaded(tmp_path):
    _write(tmp_path, {"on_turn_complete": "pytest -q"})
    assert [h.cmd for h in hooks.load_hooks(tmp_path)["on_turn_complete"]] == ["pytest -q"]


def test_adding_a_hook_keeps_an_event_written_as_one_object(tmp_path):
    _write(tmp_path, {"on_turn_complete": {"cmd": "pytest -q", "when": "changed"}})
    hooks.add_hook(tmp_path, "on_verify_fail", "echo fail")
    saved = json.loads((tmp_path / ".rat" / "hooks.json").read_text())
    assert saved["on_turn_complete"] == [{"cmd": "pytest -q", "when": "changed"}]
    assert saved["on_verify_fail"] == [{"cmd": "echo fail"}]
