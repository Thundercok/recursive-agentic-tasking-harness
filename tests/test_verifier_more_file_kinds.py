"""Edit claims about config files, Dockerfiles/Makefiles and Dart, Scala, Elixir, Terraform files are checked too."""
from __future__ import annotations

import pytest

from rat.adapters.base import AgentResult
from rat.verifier import verify_result

DIFF = "diff --git a/src/app.py b/src/app.py\n--- a/src/app.py\n+++ b/src/app.py\n@@ -1 +1 @@\n-a\n+b\n"


@pytest.mark.parametrize("name", [
    "pom.xml", "setup.cfg", "tox.ini", "build.gradle", "build.gradle.kts", "lib/main.dart", "src/App.scala",
    "lib/app.ex", "main.tf", "Dockerfile", "Makefile", "api.proto",
])
def test_claim_about_an_untouched_file_is_flagged(name: str) -> None:
    res = AgentResult(stdout="", stderr="", exit_code=0, diff=DIFF, reported_claims=[f"Updated {name} for the new build."])
    rep = verify_result(res)
    assert any(c.startswith("file_not_in_diff") for c in rep.unsupported_claims), name
