"""A red check that its own automatic fix repaired is an ordinary turn, not trouble (docs/DOGFOOD_LOG.md, 004)."""
from __future__ import annotations

from rat.health import evaluate_chat_health
from rat.model_ladder import CONTINUE_PROMPT
from rat.prompting import CHECK_FIX_HEAD, RULE_FIX_HEAD
from rat.store import SessionTurn


def _diff(plus: str, minus: str = "") -> str:
    body = (f"-{minus}\n" if minus else "") + f"+{plus}\n"
    return f"diff --git a/app.py b/app.py\n--- a/app.py\n+++ b/app.py\n@@ -1 +1 @@\n{body}"


def _turn(prompt: str, verdict: str, diff: str = "", turn_diff: str | None = None) -> SessionTurn:
    return SessionTurn.make("claude_code", prompt, "done", verdict, diff=diff, turn_diff=turn_diff)


def test_repaired_check_and_a_follow_up_is_not_going_in_circles() -> None:
    h = evaluate_chat_health([
        _turn("add the export", "rejected", _diff("export one")),
        _turn(CHECK_FIX_HEAD + "\n\n$ make test", "verified", _diff("export two")),
        _turn("[JOB b69f7b1d finished: exit 2 after 0.1 min]", "low"),
        _turn("cover three more cases", "verified", _diff("export three")),
    ], cap=180_000)
    assert h.level == "ok" and h.syndrome == "healthy", h.reason
    assert h.verifier_flags == 0 and h.thrash_count == 0


def test_fix_rewriting_its_own_attempt_takes_nothing_back() -> None:
    fixed = _diff("limit = 60")
    turns = [_turn("start", "verified", _diff("name = 1"))]
    turns += [
        _turn("add a limit", "rejected", _diff("limit = 30")),
        _turn(RULE_FIX_HEAD, "verified", _diff("limit = 60", "limit = 30"), turn_diff=fixed),
        _turn("add a title", "verified", _diff("title = 2")),
    ]
    assert evaluate_chat_health(turns, cap=180_000).thrash_count == 0


def test_second_fix_that_passes_repairs_the_whole_chain() -> None:
    h = evaluate_chat_health([
        _turn("add the export", "rejected", _diff("export one")),
        _turn(CHECK_FIX_HEAD, "rejected", _diff("export two")),
        _turn(CHECK_FIX_HEAD, "verified", _diff("export three")),
        _turn("one more case", "verified", _diff("export four")),
    ], cap=180_000)
    assert h.verifier_flags == 0 and h.thrash_count == 0


def test_attempt_whose_fix_also_failed_still_warns() -> None:
    h = evaluate_chat_health([
        _turn("add the export", "rejected", _diff("export one")),
        _turn(CHECK_FIX_HEAD, "rejected", _diff("export two")),
        _turn("try another way", "verified", _diff("export three")),
    ], cap=180_000)
    assert h.verifier_flags == 1
    assert h.syndrome == "thrashing" and h.thrash_file == "app.py" and h.thrash_count == 3


def test_a_verified_user_turn_does_not_excuse_the_rejected_one_before_it() -> None:
    h = evaluate_chat_health([
        _turn("add the export", "rejected", _diff("export one")),
        _turn("do it differently", "verified", _diff("export two")),
    ], cap=180_000)
    assert h.verifier_flags == 1


def test_taking_back_repaired_lines_is_still_thrashing() -> None:
    h = evaluate_chat_health([
        _turn("a", "rejected", _diff("limit = 30")),
        _turn(CHECK_FIX_HEAD, "verified", _diff("import os"), turn_diff=_diff("limit = 30") + "+import os\n"),
        _turn("b", "verified", _diff("limit = 60", "limit = 30")),
        _turn("c", "verified", _diff("limit = 30", "limit = 60")),
    ], cap=180_000)
    assert h.syndrome == "thrashing" and h.thrash_count == 3


def test_attempt_rat_continued_by_itself_is_one_ordinary_turn() -> None:
    """agent-p chat c-b1e8c3: the attempt hit the step cap, RAT's own continue finished it, two user messages followed."""
    whole = _diff("read the images")
    h = evaluate_chat_health([
        _turn("read text inside images too", "rejected", whole),
        _turn(CONTINUE_PROMPT, "verified", turn_diff=whole),
        _turn("four bugs, a failing test for each first", "verified", _diff("skip blank pages")),
        _turn("one bug is left", "verified", _diff("keep chart labels")),
    ], cap=180_000)
    assert h.level == "ok" and h.syndrome == "healthy", h.reason
    assert h.verifier_flags == 0 and h.thrash_count == 0


def test_continue_that_wrote_the_rest_is_the_same_touch() -> None:
    h = evaluate_chat_health([
        _turn("add the export", "rejected", _diff("export one")),
        _turn(CONTINUE_PROMPT, "rejected", _diff("export two")),
        _turn(CHECK_FIX_HEAD, "verified", _diff("export three")),
        _turn("one more case", "verified", _diff("export four")),
    ], cap=180_000)
    assert h.verifier_flags == 0 and h.thrash_count == 0


def test_failed_continue_still_counts() -> None:
    for first in ("rejected", "low"):
        h = evaluate_chat_health([
            _turn("add the export", first, _diff("export one")),
            _turn(CONTINUE_PROMPT, "rejected", _diff("export two")),
            _turn("try another way", "verified", _diff("export three")),
        ], cap=180_000)
        assert h.verifier_flags >= 1 and h.thrash_count == 3 and h.recommended_cmd == "/rewind 1"


def test_replacing_lines_an_earlier_turn_added_is_ordinary_work() -> None:
    h = evaluate_chat_health([
        _turn("add a limit", "verified", _diff("limit = 30")),
        _turn("read it from the config", "verified", _diff("limit = config.limit", "limit = 30")),
        _turn("give it a default", "verified", _diff("limit = config.limit or 30", "limit = config.limit")),
    ], cap=180_000)
    assert h.level == "ok" and h.thrash_count == 0, h.reason


def test_going_back_to_the_line_before_the_chat_is_thrashing() -> None:
    h = evaluate_chat_health([
        _turn("a", "verified", _diff("limit = 30", "limit = 10")),
        _turn("b", "verified", _diff("limit = 60", "limit = 30")),
        _turn("c", "verified", _diff("limit = 10", "limit = 60")),
    ], cap=180_000)
    assert h.syndrome == "thrashing" and h.thrash_file == "app.py" and h.thrash_count == 3


def test_one_old_line_inside_a_larger_edit_is_a_coincidence() -> None:
    bigger = _diff("return total") + "".join(f"+value_{i} = {i}\n" for i in range(6))
    h = evaluate_chat_health([
        _turn("a", "verified", _diff("return total + tax", "return total")),
        _turn("b", "verified", _diff("name = 1")),
        _turn("c", "verified", bigger),
    ], cap=180_000)
    assert h.thrash_count == 0
