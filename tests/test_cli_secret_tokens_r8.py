from __future__ import annotations

import pytest

from rat.secret_guard import find_secrets


@pytest.mark.parametrize(
    ("text", "name"),
    [
        ("my gitlab token is glpat-" "AbCdEfGhIjKlMnOpQrSt please use it", "GITLAB_TOKEN"),
        ("publish with npm_" "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 now", "NPM_TOKEN"),
    ],
)
def test_gitlab_and_npm_tokens_in_prose_are_caught(text: str, name: str) -> None:
    found = find_secrets(text)
    assert [f.name for f in found] == [name]


def test_npm_words_are_not_tokens() -> None:
    assert find_secrets("run npm_config_cache cleanup and glpat-short") == []
