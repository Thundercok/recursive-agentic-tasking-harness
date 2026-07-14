from rat.hooks import add_hook, load_hooks, remove_hook


def test_remove_by_name_takes_that_hook_not_an_earlier_command_containing_it(tmp_path):
    add_hook(tmp_path, "on_turn_complete", "make lint-fix", name="autofix")
    add_hook(tmp_path, "on_turn_complete", "ruff check .", name="lint")
    removed = remove_hook(tmp_path, "on_turn_complete", "lint")
    assert removed is not None and removed.name == "lint"
    assert [h.name for h in load_hooks(tmp_path)["on_turn_complete"]] == ["autofix"]


def test_ambiguous_piece_of_a_command_removes_nothing(tmp_path):
    add_hook(tmp_path, "on_turn_complete", "ruff check src", name="a")
    add_hook(tmp_path, "on_turn_complete", "ruff check tests", name="b")
    assert remove_hook(tmp_path, "on_turn_complete", "ruff") is None
    assert len(load_hooks(tmp_path)["on_turn_complete"]) == 2
    assert remove_hook(tmp_path, "on_turn_complete", "tests").name == "b"
