"""End of a turn: a verdict line, a files line, and one notice line only when something needs you."""
from __future__ import annotations

import json
import re
from dataclasses import replace
from pathlib import Path

from rat.adapters.base import AgentResult
from rat.outcomes import TurnOutcome
from rat.ui.blocks import format_turn_footer
from rat.ui.text import diff_file_stats
from rat.ui.theme import _vis_len
from rat.verifier import CheckResult, VerificationReport

_ANSI = re.compile(r"\x1b\[[0-9;]*m")


BLOCKED = json.dumps({"step_update": {"step_type": "tool", "state": "ERROR", "tool_info": {
    "parameters": {"CommandLine": "rm -rf build"}, "error": {"message": "permission check failed"}}}})


def _diff(*files: tuple[str, int, int]) -> str:
    out = []
    for path, ins, dels in files:
        out += [f"diff --git a/{path} b/{path}", f"--- a/{path}", f"+++ b/{path}", "@@ -1,1 +1,1 @@"]
        out += ["+x"] * ins + ["-y"] * dels
    return "\n".join(out) + "\n"


def _outcome(diff: str = "", status: str = "verified", stdout: str = "", **verdict) -> TurnOutcome:
    res = AgentResult(stdout=stdout, stderr="", exit_code=0, diff=diff, tokens=18_000,
                      wall_seconds=42.1, agent_name="agy-gemini")
    return TurnOutcome("t1", res, VerificationReport(status=status, **verdict), Path("/tmp/x.json"), "answer")


def _card(out: TurnOutcome) -> str:
    return _ANSI.sub("", format_turn_footer(out, width=100))


def test_diff_file_stats_per_file_in_diff_order() -> None:
    d = _diff(("a.py", 3, 1), ("b/c.py", 0, 2))
    assert diff_file_stats(d) == [("a.py", 3, 1), ("b/c.py", 0, 2)]


def test_question_turn_is_a_single_quiet_line() -> None:
    card = _card(_outcome())
    assert card.strip().splitlines() == ["✓ agy-gemini · 42s"]  # tokens are in /why


def test_a_checked_turn_is_exactly_two_lines() -> None:
    out = _outcome(_diff(("auth.py", 12, 3), ("test_auth.py", 8, 0)), check=CheckResult("pytest -q", 0, 2.0, "ok"))
    out = replace(out, result=replace(out.result, agent_name="claude"), model="sonnet", effort="medium")
    assert _card(out).splitlines() == [
        "✓ claude · sonnet · 42s · check passed",
        "✎ 1 auth.py +12 -3 · 2 test_auth.py +8 · /diff /undo",
    ]


def test_everything_wrong_at_once_is_one_notice_line_check_first() -> None:
    out = _outcome(_diff(("a.py", 1, 0)), status="low", stdout=BLOCKED,
                   unsupported_claims=["number_not_in_raw_log(12): 12 tests"] * 3,
                   check=CheckResult("pytest -q tests/test_a_long_name_for_this.py", 1, 2.0, "1 failed, 3 passed " * 9))
    lines = _ANSI.sub("", format_turn_footer(out, width=80)).splitlines()
    assert len(lines) == 3 and all(_vis_len(ln) <= 79 for ln in lines)
    assert lines[2].startswith("✕ check failed (exit 1): pytest") and "/check last" in lines[2]
    assert lines[2].endswith("+2 more /allow /why")


def test_the_notice_line_never_wraps_in_a_narrow_window() -> None:
    out = _outcome(status="low", stdout=BLOCKED, unsupported_claims=["number_not_in_raw_log(12): 12 tests"],
                   check=CheckResult("pytest -q tests/test_a_long_name_for_this.py", 1, 2.0, "1 failed"))
    out = replace(out, result=replace(out.result, stopped_reason="turn_cap"), response_text="Run `pip install x` and set `API_KEY`.")
    for cols in (40, 60, 80):
        lines = _ANSI.sub("", format_turn_footer(out, width=cols)).splitlines()
        assert all(_vis_len(ln) < cols for ln in lines)
        assert lines[-1].startswith("✕ check failed")


def test_long_file_lists_and_names_keep_the_line_and_its_hints() -> None:
    many = _ANSI.sub("", format_turn_footer(_outcome(_diff(*[(f"src/f{i}.py", 1, 0) for i in range(9)])), width=80))
    row = many.splitlines()[1]
    assert re.search(r"\+\d more · /diff /undo$", row) and "1 f0.py" in row and _vis_len(row) <= 79
    wide = _ANSI.sub("", format_turn_footer(_outcome(_diff(("中文" * 50 + ".py", 1, 0))), width=80)).splitlines()[1]
    assert _vis_len(wide) <= 79 and wide.endswith("/diff /undo")


def test_worktree_changes_say_they_are_not_applied() -> None:
    out = replace(_outcome(_diff(("a.py", 1, 0))), worktree_path=Path("/tmp/wt-7"))
    assert "wt-7 not applied · /apply /diff" in _card(out).splitlines()[1]


def test_a_worktree_name_gives_way_before_the_files_line_wraps() -> None:
    files = [("img/figure_4_qualitative_result.png", 3, 1), *[(f"src/module_{i}.py", 1, 0) for i in range(29)]]
    out = replace(_outcome(_diff(*files)), worktree_path=Path("/x/.rat_worktrees/rat-agy-claude-240f06"))
    row = _ANSI.sub("", format_turn_footer(out, width=80)).splitlines()[1]
    assert _vis_len(row) <= 79
    assert "+29 more" in row and row.endswith("not applied · /apply /open /diff /undo")
    for cols in (40, 60):  # a very narrow window cuts the line, it never wraps
        assert all(_vis_len(ln) < cols for ln in format_turn_footer(out, width=cols).splitlines())


def test_hints_follow_what_happened() -> None:
    out = _outcome(status="low", stdout=BLOCKED, unsupported_claims=["number_not_in_raw_log(12): 12 tests"],
                   check=CheckResult("pytest -q", 1, 2.0, "1 failed"))
    card = _card(out)
    assert "/allow" in card and "/why" in card and "/check last" in card
    assert "✎" not in card  # nothing changed, nothing to open


def test_open_by_number_uses_card_order(tmp_path: Path) -> None:
    from rat.commands.open_file import resolve_numbered_target

    d = _diff(("one.py", 1, 0), ("two.py", 1, 0))
    (tmp_path / "two.py").write_text("x\n")
    assert resolve_numbered_target("2", d, tmp_path) == ("two.py:1", None)
    assert resolve_numbered_target("1", d, tmp_path) == (None, "one.py was deleted or moved")
    assert resolve_numbered_target("7", d, tmp_path) == (None, "no file 7 in the last turn (1-2)")
    assert resolve_numbered_target("two.py", d, tmp_path) == ("two.py", None)


def test_card_points_to_do_when_the_reply_asks_for_something() -> None:
    res = AgentResult(stdout="", stderr="", exit_code=0, diff="", tokens=18_000, wall_seconds=42.1, agent_name="agy-gemini")
    out = TurnOutcome("t1", res, VerificationReport(status="verified"), Path("/tmp/x.json"),
                      "Export `GEMINI_API_KEY`, then see https://example.com/billing.")
    card = _card(out)
    assert "reply asks for: GEMINI_API_KEY · 1 link" in card
    assert "/do" in card.splitlines()[-1]


def test_plain_answer_has_no_do_hint() -> None:
    assert "/do" not in _card(_outcome())


def test_card_does_not_recount_files_it_already_lists(tmp_path: Path, monkeypatch) -> None:
    (tmp_path / "a.py").write_text("x\n")
    (tmp_path / "b.py").write_text("x\n")
    monkeypatch.chdir(tmp_path)
    res = AgentResult(stdout="", stderr="", exit_code=0, diff=_diff(("a.py", 1, 0)), tokens=18_000,
                      wall_seconds=42.1, agent_name="agy-gemini")
    out = TurnOutcome("t1", res, VerificationReport(status="verified"), Path("/tmp/x.json"),
                      "I changed `a.py`. The caller is in `b.py:3`.")
    card = _card(out)
    assert "reply asks for: 1 file" in card


def test_many_unverified_claims_fold_into_one_line() -> None:
    claims = [f"file_not_in_diff(f{i}.py): some long claim about f{i}.py that runs on" for i in range(3)]
    card = _card(_outcome(status="low", unsupported_claims=claims))
    hits = [ln for ln in card.splitlines() if "unverified" in ln]
    assert len(hits) == 1 and "3 unverified claims" in hits[0]
    assert "/why" in card


def test_single_unverified_claim_keeps_its_preview() -> None:
    card = _card(_outcome(status="low", unsupported_claims=["number_not_in_raw_log(62351): proxy port 62351"]))
    assert "unverified: number_not_in_raw_log(62351)" in card


def test_a_capped_turn_says_continue_once_with_the_reason() -> None:
    res = AgentResult(stdout="", stderr="", exit_code=0, diff="", tokens=18_000, wall_seconds=42.1,
                      agent_name="claude", stopped_reason="turn_cap", stopped_detail="40 tool calls")
    card = _card(TurnOutcome("t1", res, VerificationReport(status="low"), Path("/tmp/x.json"), "partial"))
    assert card.count("continue") == 1
    assert "40 tool calls" in card


def test_why_skips_bookkeeping_turns(tmp_path, monkeypatch, capsys) -> None:
    from rich.console import Console

    from rat.commands import CommandContext, dispatch_command
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.runtime import ExecutionManager
    from rat.session import SessionManager
    from rat.shell import ShellEventView
    from rat.store import SessionTurn

    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    ctx = CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "default")
    eng.store.append_turn(tmp_path, SessionTurn.make(
        "claude_code", "p", "r", "low", unsupported_claims=["file_not_in_diff(a.py): I edited a.py"]), chat_id="default")
    eng.store.append_turn(tmp_path, SessionTurn.make("trim", "[TRIMMED]", "x", "verified"), chat_id="default")
    dispatch_command("/why", ctx)
    out = capsys.readouterr().out
    assert "file_not_in_diff" in out and "did not change" in out


def test_the_card_says_not_checked_and_offers_the_found_command(tmp_path, monkeypatch) -> None:
    monkeypatch.chdir(tmp_path)
    (tmp_path / "Cargo.toml").write_text("")
    out = replace(_outcome(_diff(("a.rs", 1, 0)), status="low"), changed=True)
    card = _card(replace(out, check_note="none"))
    assert "not checked" in card and "cargo test" in card and "/check yes" in card
    card = _card(replace(out, check_note="off"))
    assert "not checked" in card and "/check" not in card
    card = _card(replace(out, check_note="slow 121"))
    assert "not checked: the check takes 121s" in card and "/check <a narrower command>" in card
    card = _card(replace(out, check_note="the check already failed before this turn: tests/test_a.py::test_x"))
    assert "already failed before this turn" in card and "test_x" in card and "/check last" in card
    card = _card(replace(out, check_note="the check cannot run here: sh: vitest: command not found"))
    assert "the check cannot run here: sh: vitest: command not found" in card


def test_the_card_names_check_when_nothing_was_found(tmp_path, monkeypatch) -> None:
    monkeypatch.chdir(tmp_path)
    card = _card(replace(_outcome(_diff(("a.rs", 1, 0)), status="low"), changed=True, check_note="none"))
    assert "not checked: this project has no check · /check <cmd>" in card
