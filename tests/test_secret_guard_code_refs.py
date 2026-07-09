"""Code that only names a secret (`token = self.access_token`) is not taken for a secret; real values still are."""
from __future__ import annotations

from rat.secret_guard import find_secrets


def test_code_references_are_not_secrets():
    for p in ("refactor so that token = self.access_token is refreshed before expiry",
              "rename DB_PASSWORD: settings.db_password everywhere",
              "set api_key = os.environ.get_key in the client",
              "change password = user_password_hash before saving"):
        assert find_secrets(p) == [], p


def test_real_values_are_still_found():
    assert [f.name for f in find_secrets("export AWS_SECR" "ET_ACCESS_KEY=wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLE1")] == [
        "AWS_SECRET_ACCESS_KEY"]
    assert [f.value for f in find_secrets("DB_PASSWORD: hunter2hunter2")] == ["hunter2hunter2"]
    assert [f.value for f in find_secrets("token = s3cr3t.v4lu3.here")] == ["s3cr3t.v4lu3.here"]
    assert [f.value for f in find_secrets("password = Tr0ub4dor_password")] == ["Tr0ub4dor_password"]
    assert [f.value for f in find_secrets("my_token=abcd1234efgh")] == ["abcd1234efgh"]
