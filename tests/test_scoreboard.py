"""tools/scoreboard.py: the overhaul's goals as numbers, from the code and from RAT's own logs."""
from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import scoreboard  # noqa: E402


def _package(root: Path, files: dict[str, str]) -> Path:
    for name, src in {"__init__.py": "", **files}.items():
        p = root / "rat" / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(src)
    return root


def _ago(days: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()


def _rows(path: Path, rows: list) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join((r if isinstance(r, str) else json.dumps(r)) + "\n" for r in rows))


def test_a_lazy_import_counts_and_a_type_only_one_does_not(tmp_path):
    lazy = _package(tmp_path / "lazy", {
        "a.py": "from rat import b\n",
        "b.py": "def f():\n    from rat.c import x\n    return x\n",
        "c.py": "import rat.a\nx = 1\n",
    })
    typed = _package(tmp_path / "typed", {
        "a.py": "from rat import b\n",
        "b.py": "from typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    from rat.a import T\n",
    })
    assert scoreboard.code_numbers(lazy)["largest_cycle"] == 3
    assert scoreboard.code_numbers(typed)["largest_cycle"] == 0


def test_a_relative_import_counts(tmp_path):
    root = _package(tmp_path, {"ui/__init__.py": "", "ui/a.py": "from . import b\n", "ui/b.py": "from .a import x\n"})
    assert scoreboard.code_numbers(root)["largest_cycle"] == 2


def test_an_except_that_warns_is_not_silent(tmp_path):
    body = "try:\n    x = 1\nexcept {}:\n    {}\n"
    root = _package(tmp_path, {
        "silent_pass.py": body.format("Exception", "pass"),
        "silent_bare.py": body.format("", "x = 2").replace("except :", "except:"),
        "silent_tuple.py": body.format("(ValueError, Exception)", "x = None"),
        "warns.py": "from rat.log import warn\n" + body.format("Exception", "warn('x failed')"),
        "raises.py": body.format("Exception", "raise"),
        "uses.py": body.format("Exception as exc", "x = str(exc)"),
        "exact.py": body.format("OSError", "pass"),
    })
    assert scoreboard.code_numbers(root)["silent_excepts"] == 3


def test_long_functions_are_named_with_their_length(tmp_path):
    long = "class A:\n    def run(self):\n" + "        x = 1\n" * 160
    root = _package(tmp_path, {"big.py": long, "small.py": "def f():\n    return 1\n"})
    assert scoreboard.long_functions(root) == {"big.A.run": 161}
    assert scoreboard.code_numbers(root)["functions_over_150"] == 1


def test_a_command_with_a_subcommand_row_is_listed_once(tmp_path):
    table = 'SLASH_COMMANDS: tuple = (("/p", "a"), ("/p add", "b"), ("/run", "c"))\n'
    root = _package(tmp_path, {"commands/__init__.py": "", "commands/table.py": table})
    assert scoreboard.code_numbers(root)["listed_commands"] == 2


def test_no_logs_gives_none_not_zero(tmp_path):
    n = scoreboard.use_numbers(tmp_path / "nothing")
    assert n["runs_per_day"] is None
    assert n["checked_pct"] is None
    assert n["proven_pct"] is None
    assert n["overhead_p90_ms"] is None


def test_only_recent_code_turns_count_and_a_check_that_failed_still_ran(tmp_path):
    chat = tmp_path / "sessions" / "p_1" / "c-1.jsonl"
    _rows(chat, [
        {"timestamp": _ago(1), "diff": "diff --git a/x b/x", "check_passed": True},
        {"timestamp": _ago(1), "diff": "diff --git a/x b/x", "check_passed": False},
        {"timestamp": _ago(1), "diff": "diff --git a/x b/x", "check_passed": None},
        {"timestamp": _ago(1), "diff": "diff --git a/x b/x"},
        {"timestamp": _ago(1), "diff": "", "check_passed": None},   # changed nothing
        {"timestamp": _ago(40), "diff": "diff --git a/x b/x"},      # too old
        "{ half a line",
    ])
    n = scoreboard.use_numbers(tmp_path, days=14)
    assert n["code_turns"] == 4
    assert n["checked_pct"] == 50.0


def test_the_flow_log_is_not_read_as_a_chat(tmp_path):
    now = datetime.now(timezone.utc).timestamp()
    _rows(tmp_path / "sessions" / "p_1" / "flows.jsonl", [
        {"at": int(now), "end": "proven", "changed": True},
        {"at": int(now), "end": "passed", "changed": True},
        {"at": int(now), "end": "answered", "changed": False},
        {"at": int(now - 40 * 86400), "end": "failed", "changed": True},
    ])
    n = scoreboard.use_numbers(tmp_path, days=14)
    assert n["proven_pct"] == 50.0
    assert n["code_turns"] == 0


def test_runs_raw_size_and_overhead(tmp_path):
    _rows(tmp_path / "runlog.jsonl", [{"timestamp": _ago(1), "overhead_ms": ms} for ms in range(100, 1100, 100)]
          + [{"timestamp": _ago(2)}, {"timestamp": _ago(40), "overhead_ms": 9000}])
    raw = tmp_path / "raw"
    raw.mkdir()
    (raw / "a.json").write_bytes(b"x" * 5_000_000)
    n = scoreboard.use_numbers(tmp_path, days=14)
    assert n["runs_per_day"] == 0.8  # 11 runs in 14 days
    assert n["overhead_p90_ms"] == 900
    assert n["raw_gb"] == 0.005


def test_json_output_has_both_groups(tmp_path, capsys):
    root = _package(tmp_path / "repo", {"a.py": ""})
    assert scoreboard.main(["--json", "--root", str(root), "--state", str(tmp_path / "state")]) == 0
    out = json.loads(capsys.readouterr().out)
    assert set(out["code"]) == {"largest_cycle", "functions_over_150", "silent_excepts", "listed_commands"}
    assert out["use"]["code_turns"] == 0
