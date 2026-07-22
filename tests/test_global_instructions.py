"""~/.rat/instructions.md is loaded for every project; absent or empty means nothing is added."""
from pathlib import Path

from rat.prompt_cache import load_global_instructions


def test_absent_file_adds_nothing(tmp_path: Path) -> None:
    assert load_global_instructions(tmp_path) == ""


def test_file_is_wrapped_and_truncated(tmp_path: Path) -> None:
    (tmp_path / ".rat").mkdir()
    (tmp_path / ".rat" / "instructions.md").write_text("Only commit at milestones.\n", encoding="utf-8")
    out = load_global_instructions(tmp_path)
    assert out.startswith("[GLOBAL INSTRUCTIONS") and "Only commit at milestones." in out
    (tmp_path / ".rat" / "instructions.md").write_text("x" * 5000, encoding="utf-8")
    assert "[truncated]" in load_global_instructions(tmp_path, max_chars=100)
