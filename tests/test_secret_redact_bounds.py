"""Redaction swaps the secret itself, not the same letters inside other words."""
from __future__ import annotations

from rat.commands.cmd_env import guard_prompt
from rat.secret_guard import find_secrets, redact


def test_short_url_password_only_where_it_stands():
    p = "run the tests against postgres://app:test@localhost/db"
    assert redact(p, find_secrets(p)) == "run the tests against postgres://app:[DATABASE_PASSWORD]@localhost/db"


def test_guard_prompt_keeps_the_other_words(monkeypatch):
    class Ctx:
        pass

    monkeypatch.setattr("rat.commands.cmd_env._offer_save", lambda ctx, f, ask: None)
    out = guard_prompt(Ctx(), "run the tests and the testsuite against postgres://app:test@localhost/db", ask=lambda *_: "n")
    assert out == "run the tests and the testsuite against postgres://app:[key removed]@localhost/db"
