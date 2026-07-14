"""/env set on a key that appears twice in .env changes the value readers actually use (the last one)."""
from __future__ import annotations

from rat import envfile


def test_set_key_rewrites_the_line_that_wins(tmp_path) -> None:
    (tmp_path / ".env").write_text(
        "API_URL=http://localhost:3000\nDEBUG=1\n# override for staging\nAPI_URL=https://staging.example.com\n"
    )
    envfile.set_key(tmp_path, "API_URL", "https://prod.example.com")
    assert envfile.read(tmp_path)["API_URL"] == "https://prod.example.com"
    assert envfile.child_env(tmp_path)["API_URL"] == "https://prod.example.com"
    assert (tmp_path / ".env").read_text().startswith("API_URL=http://localhost:3000\nDEBUG=1\n")
