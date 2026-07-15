from pathlib import Path

from rat.github_ctx import workspace_block

PROJECTS = [("rat", Path("/x/rat")), ("api", Path("/x/api"))]


def test_project_id_inside_another_word_does_not_add_the_list():
    assert workspace_block(PROJECTS, "fix the rapid retry bug") == ""
    assert workspace_block(PROJECTS, "rather than that, separate the config") == ""


def test_project_named_as_a_word_adds_the_list():
    assert "rat, api" in workspace_block(PROJECTS, "open rat and check the API.")
