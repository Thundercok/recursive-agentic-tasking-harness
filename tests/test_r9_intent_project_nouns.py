"""Questions about the user's own project that name no file stay on a coding agent, not the local model that cannot
see the repo; general concept questions still go local."""
from __future__ import annotations

import pytest

from rat.intent import classify_intent


@pytest.mark.parametrize("p", [
    "summarize README", "summarize the changes", "draft a commit message", "what is the bug in the parser",
    "explain the login function", "how does the auth middleware work", "what are the failing tests",
    "why does the build fail", "explain the error", "what is wrong with the code", "summarize the last commit",
    "giải thích hàm login", "tóm tắt các thay đổi", "giải thích đoạn code này", "giải thích lớp Config",
])
def test_project_questions_are_repo(p: str):
    assert classify_intent(p) == "repo"


@pytest.mark.parametrize("p", [
    "what is a closure in python?", "explain the CAP theorem", "difference between a list and a tuple",
    "how does the GIL work", "what are the SOLID principles", "translate hello to French", "hi", "closure là gì",
])
def test_concept_questions_stay_local(p: str):
    assert classify_intent(p) == "local"
