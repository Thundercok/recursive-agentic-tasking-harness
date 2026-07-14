"""Regression: compress_tool_output must keep every failure line under the line cap."""

from __future__ import annotations

from rat.log_compressor import compress_tool_output


def _failing_run(n_failures: int, chatter_per_failure: int = 8) -> str:
    lines: list[str] = []
    for i in range(n_failures):
        lines.append(f"FAILED tests/test_mod{i}.py::test_case - AssertionError: value {i} mismatch")
        lines += [f"Step {i}.{j} doing work output line {j} ok" for j in range(chatter_per_failure)]
    return "\n".join(lines)


def test_all_failure_lines_survive_when_they_fit_under_cap() -> None:
    # 30 failures + head(14) + tail(24) = 68 lines, under the default 85-line cap.
    raw = _failing_run(30)
    res = compress_tool_output(raw, label="pytest")

    assert res.compressed
    for i in range(30):
        assert f"FAILED tests/test_mod{i}.py::test_case" in res.text, f"failure {i} was dropped"


def test_overflow_drops_context_before_failures() -> None:
    # 60 failures exceed the cap. Failures must be kept in preference to chatter.
    raw = _failing_run(60)
    res = compress_tool_output(raw, label="pytest")

    kept_failures = sum(1 for i in range(60) if f"test_mod{i}.py::test_case" in res.text)
    assert kept_failures > 30, f"only {kept_failures} of 60 failures kept"
    assert "use /raw" in res.text  # overflow is still marked, not silent


def test_char_cap_keeps_failures_in_the_middle_of_long_lines() -> None:
    pad = "x" * 140
    lines = [f"INFO step {i} {pad}" for i in range(300)]
    for k, at in enumerate((60, 120, 180, 240)):
        lines[at] = f"FAILED tests/test_core.py::test_case_{k} - AssertionError: expected 3 got 4"
    res = compress_tool_output("\n".join(lines))

    assert res.compressed
    assert len(res.text) <= 6000
    for k in range(4):
        assert f"test_case_{k}" in res.text, f"failure {k} was cut by the char cap"
