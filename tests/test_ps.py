"""/ps: working chats and the processes rat started."""
from __future__ import annotations

from rat.procs import Proc, _parse, descendants


def test_parse_skips_junk_and_keeps_the_command_whole() -> None:
    rows = _parse("  10     1  01:02 /bin/zsh -c x\nbad line\n  11    10 1-00:00:05 agy --model m -p a b\n")
    assert [(p.pid, p.ppid, p.elapsed) for p in rows] == [(10, 1, "01:02"), (11, 10, "1-00:00:05")]
    assert rows[1].command == "agy --model m -p a b"


def test_descendants_walks_the_tree_and_ignores_cycles_and_other_branches() -> None:
    t = [Proc(2, 1, "0:01", "a"), Proc(3, 2, "0:01", "b"), Proc(4, 3, "0:01", "c"), Proc(9, 8, "0:01", "other"), Proc(1, 4, "0:01", "loop")]
    assert [p.pid for p in descendants(1, t)] == [2, 3, 4]
    assert descendants(77, t) == []
