import json

from rat.models import codex_model_catalog, models_for_agent


def test_configured_catalog_is_authoritative(tmp_path, monkeypatch):
    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    (tmp_path / "config.toml").write_text('model = "selected"\nmodel_catalog_json = "custom.json"\n')
    (tmp_path / "custom.json").write_text(json.dumps({"models": [
        {"slug": "visible-high", "display_name": "Visible High", "visibility": "list"},
        {"slug": "hidden", "visibility": "hide"},
        {"slug": "visible-high"},
    ]}))
    (tmp_path / "models_cache.json").write_text(json.dumps({"models": [{"slug": "other"}]}))
    assert models_for_agent("codex") == [
        ("default", "default (lane standard)"),
        ("selected", "selected (configured)"),
        ("visible-high", "Visible High"),
    ]


def test_bad_catalog_falls_back_to_cli_cache(tmp_path):
    (tmp_path / "config.toml").write_text('model_catalog_json = "broken.json"\n')
    (tmp_path / "broken.json").write_text("not JSON")
    (tmp_path / "models_cache.json").write_text(json.dumps({"models": [{"slug": "cached"}]}))
    assert codex_model_catalog(tmp_path) == [("cached", "cached")]


def test_no_catalog_does_not_invent_models(tmp_path):
    assert codex_model_catalog(tmp_path) == []
