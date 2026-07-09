"""Common secrets typed into a prompt are caught; ordinary config talk is not."""
from __future__ import annotations

import pytest

from rat.secret_guard import find_secrets, redact

CAUGHT = {
    "stripe": ("use my stripe key sk_live_" "51HxQz2KfL9pR3tYvBnM7cWq8eA0dJ4uS6gT", "sk_live_" "51HxQz2KfL9pR3tYvBnM7cWq8eA0dJ4uS6gT"),
    "aws secret": ("AWS_SECR" "ET_ACCESS_KEY=wJalrXUt" "nFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "wJalrXUt" "nFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"),
    "db url": ("connect with postgres://admin:S3cr3tPassw0rd@db.example.com:5432/prod", "S3cr3tPassw0rd"),
    "named key": ("set OPENROUTER_API_KEY=or-v1-abcdef123456", "or-v1-abcdef123456"),
}


@pytest.mark.parametrize("name", sorted(CAUGHT))
def test_secret_is_found_and_redacted(name):
    text, secret = CAUGHT[name]
    found = find_secrets(text)
    assert any(f.value == secret for f in found)
    assert secret not in redact(text, found)


def test_private_key_block_is_found_whole():
    pem = ("-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ\n"
           "-----END OPENSSH PRIVATE KEY-----")
    found = find_secrets(f"here is my key\n{pem}\nthanks")
    assert [f.value for f in found] == [pem]


@pytest.mark.parametrize("text", [
    "export GITHUB_TOKEN=$GITHUB_TOKEN",
    "GITHUB_TOKEN=${{ secrets.GITHUB_TOKEN }}",
    "set API_KEY=<your key>",
    "TOKEN_LIMIT = compute_limit(x)",
    "MAX_TOKENS=100000000",
    "the password field must be at least 8 chars",
    "git clone https://github.com/x/y.git",
])
def test_ordinary_text_is_not_a_secret(text):
    assert find_secrets(text) == []
