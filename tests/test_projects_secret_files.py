"""/projects never shows direnv's .envrc or a .pgpass file; .env templates stay readable."""
from __future__ import annotations

from rat.commands.cmd_projects import is_blocked_secret_path


def test_envrc_and_pgpass_are_blocked():
    for name in (".env", ".env.local", ".envrc", "deploy/.envrc", ".pgpass"):
        assert is_blocked_secret_path(name), name
    for name in (".env.example", "README.md", "src/environment.py"):
        assert not is_blocked_secret_path(name), name
