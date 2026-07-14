"""@file.py#Class.method attaches that class's method, not the first method with the same name."""
from __future__ import annotations

from rat.token_diet_surgical import _extract_python_symbol

SRC = '''class A:
    def run(self):
        return "A.run"


class B:
    def run(self):
        return "B.run"

    class Inner:
        def run(self):
            return "B.Inner.run"
'''


def test_dotted_path_picks_the_right_method():
    assert "B.run" in _extract_python_symbol(SRC, "B.run")[2]
    assert _extract_python_symbol(SRC, "B.run")[:2] == (7, 8)
    assert "B.Inner.run" in _extract_python_symbol(SRC, "B.Inner.run")[2]
    assert "A.run" in _extract_python_symbol(SRC, "run")[2]  # a bare name still takes the first
    assert "A.run" in _extract_python_symbol(SRC, "C.run")[2]  # unknown class: fall back to the name
