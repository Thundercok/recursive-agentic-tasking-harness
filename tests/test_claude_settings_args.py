from rat.adapters.claude_code import _settings_args


def test_user_settings_skipped_but_claude_md_kept(monkeypatch, tmp_path):
    (tmp_path / "CLAUDE.md").write_text("my rules\n", encoding="utf-8")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    monkeypatch.delenv("RAT_CLAUDE_USER", raising=False)
    monkeypatch.setenv("RAT_EXPLORE_HINT", "0")
    assert _settings_args() == ["--setting-sources", "project,local", "--append-system-prompt", "my rules"]


def test_no_claude_md_and_full_user_override(monkeypatch, tmp_path):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    monkeypatch.delenv("RAT_CLAUDE_USER", raising=False)
    monkeypatch.setenv("RAT_EXPLORE_HINT", "0")
    assert _settings_args() == ["--setting-sources", "project,local"]
    monkeypatch.setenv("RAT_CLAUDE_USER", "1")
    assert _settings_args() == []
