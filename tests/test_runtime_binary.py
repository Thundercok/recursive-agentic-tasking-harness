from pathlib import Path

from rat import runtime_binary


def test_explicit_binary_on_path_wins(monkeypatch):
    monkeypatch.setattr(runtime_binary.shutil, "which", lambda name: "/custom/" + name)
    assert runtime_binary.resolve_binary("codex") == "/custom/codex"


def test_desktop_codex_is_detected_when_path_is_empty(monkeypatch):
    monkeypatch.setattr(runtime_binary.shutil, "which", lambda name: None)
    monkeypatch.setattr(runtime_binary.sys, "platform", "darwin")
    monkeypatch.setattr(Path, "is_file", lambda self: str(self).endswith("codex-cli/bin/codex"))
    monkeypatch.setattr(runtime_binary.os, "access", lambda *_: True)
    assert runtime_binary.resolve_binary("codex") == "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"
    assert runtime_binary.resolve_binary("other") is None
