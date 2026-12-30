import pytest

from rat.automode import resolve_mode
from rat.ui import _cycle_mode


@pytest.mark.parametrize("prompt,want", [
    ("fix the failing test in rat/store.py", "build"),
    ("why does the router pick agy here?", "ask"),
    ("explain how the ledger works", "ask"),
    ("give me a step-by-step plan for the migration", "plan"),
    ("what are the trade-offs of a queue vs threads", "architect"),
    ("how does X work, then fix it", "build"),
    ("```py\nx=1\n```", "build"),
    ("", "build"),
    ("hmm", "build"),
    ("sửa lỗi trong rat/store.py", "build"),
    ("lên kế hoạch tách module này từng bước", "plan"),
    ("đánh đổi kiến trúc giữa queue và thread", "architect"),
    ("tại sao router lại chọn agy ở đây", "ask"),
    ("họ đang muốn làm cái này, bạn nghĩ sao", "ask"),
])
def test_auto_resolves(prompt, want):
    assert resolve_mode(prompt, "auto") == want


def test_explicit_mode_untouched():
    assert resolve_mode("fix it", "ask") == "ask"
    assert resolve_mode("why?", "build") == "build"


def test_cycle_includes_auto():
    seen, m = [], "auto"
    for _ in range(5):
        m = _cycle_mode(m)
        seen.append(m)
    assert set(seen) == {"auto", "build", "plan", "architect", "ask"}
