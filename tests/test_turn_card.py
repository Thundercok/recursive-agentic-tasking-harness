"""End-of-turn card: one framed block with numbered changed files and only the hints that apply."""
from __future__ import annotations

import re
from dataclasses import replace
from pathlib import Path

from rat.adapters.base import AgentResult
from rat.outcomes import TurnOutcome
from rat.ui.blocks import format_turn_footer
from rat.ui.text import diff_file_stats
from rat.verifier import CheckResult, VerificationReport

_ANSI = re.compile(r"\x1b\[[0-9;]*m")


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
    assert card.strip().splitlines() == ["✓ agy-gemini · 42.1s · 18k tok"]


def test_card_numbers_files_with_their_own_counts() -> None:
    card = _card(_outcome(_diff(("rat/engine.py", 30, 5), ("tests/test_x.py", 2, 0))))
    rows = card.splitlines()
    assert rows[0].lstrip().startswith("╭─ ✓ agy-gemini")
    assert any(re.search(r"1\s+rat/engine\.py\s+\+30 -5", r) for r in rows)
    assert any(re.search(r"2\s+tests/test_x\.py\s+\+2\b", r) for r in rows)
    assert "2 files  +32 -5" in card
    assert rows[-1].lstrip().startswith("╰─") and "/open N" in rows[-1] and "/undo" in rows[-1]
    assert "/why" not in card and "/allow" not in card


def test_long_file_lists_are_cut_with_a_pointer_to_diff() -> None:
    card = _card(_outcome(_diff(*[(f"f{i}.py", 1, 0) for i in range(9)])))
    assert "f3.py" in card and "f4.py" not in card
    assert "+5 more (/diff)" in card


def test_hints_follow_what_happened() -> None:
    blocked = "Permission denied: run_command `rm -rf build`"
    out = _outcome(status="low", stdout=blocked, unsupported_claims=["number_not_in_raw_log(12): 12 tests"],
                   check=CheckResult("pytest -q", 1, 2.0, "1 failed"))
    card = _card(out)
    assert "/why" in card and "/check last" in card
    assert "/open" not in card  # nothing changed, nothing to open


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


def test_the_card_names_check_when_nothing_was_found(tmp_path, monkeypatch) -> None:
    monkeypatch.chdir(tmp_path)
    card = _card(replace(_outcome(_diff(("a.rs", 1, 0)), status="low"), changed=True, check_note="none"))
    assert "not checked: this project has no check · /check <cmd>" in card
