"""A line that holds an edit word and a file name somewhere is not yet a claim that this run changed the file: of 398 such
remarks on kept runs (December 2026) most were advice, plans or descriptions of the code."""
from __future__ import annotations

import pytest

from rat.adapters.base import AgentResult
from rat.verifier import verify_result


def _flagged(claim: str, diff: str = "") -> list[str]:
    rep = verify_result(AgentResult(stdout="", stderr="", exit_code=0, diff=diff, reported_claims=[claim]))
    return [c.split("(", 1)[1].split("): ")[0] for c in rep.unsupported_claims if c.startswith("file_not_in_diff")]


@pytest.mark.parametrize("claim", [
    "2. Only fix the `turn_log.py` crash",
    "- **Fix option:** Have `tests/conftest.py` set `TERM` and clear `NO_COLOR`.",
    "- `9d24e3b`: fix lag `ui.c` (+26/-3).",
    "- **Uncommitted:** `docs/plan.md` is modified and not pushed.",
    "- **Uncommitted:** `intake` still has an edited `SUMMARY.md`.",
    "Every recent commit added features to the shell, and `engine.py` is 998 lines.",
    "- **Result:** it wrote `common/http_json.py` (210 lines). It also edited `common/__init__.py`.",
    "- The save part reuses the queue code at `player/src/ui.c:598`.",
    "**Gap:** the desk (`server.ts`) only knows Gemini. It would need a small change.",
    "- Once saved to `/usr/data/player/wifi.txt`, the V1 joins on every boot.",
    "The missing tier is already fixed: blank rows were logged before [turn_plan.py](file:///r/rat/turn_plan.py#L90) had it.",
    "- **Attribution:** I first added a line by mistake. Your CLAUDE.md forbids it, so I amended it out.",
])
def test_a_file_that_is_only_mentioned_is_no_claim(claim: str) -> None:
    assert _flagged(claim) == []


@pytest.mark.parametrize("claim, files", [
    ("Updated wifi_ui.c to check `/usr/data/wifi.txt` first.", ["wifi_ui.c"]),
    ("Fixed `turn_cap_hit` in `agy.py`, matching `claude_code.py`.", ["agy.py"]),
    ("I updated `a.py`, because `b.py` reads it.", ["a.py"]),
])
def test_only_the_file_the_deed_is_about_counts(claim: str, files: list[str]) -> None:
    assert _flagged(claim) == files


@pytest.mark.parametrize("claim, file", [
    ("Edited shell.py to add /sh.", "shell.py"),
    ("- **Fixed** the target bug in `rat/permissions.py`.", "rat/permissions.py"),
    ("- **Per-model storage:** Added `model_efforts` to `State` in `store.py`.", "store.py"),
    ("- **Test:** I added a test for the dock count in `tests/test_dock.py`.", "tests/test_dock.py"),
    ("- In `App.tsx` I removed `primaryReportRef`.", "App.tsx"),
    ("- I've also changed `rat/dock.py`.", "rat/dock.py"),
    ("- Changed: `token_diet.py` `format_diet_report`.", "token_diet.py"),
    ("- **Deleted:** `docs/PLAN.md` (94 lines).", "docs/PLAN.md"),
    ("- **`rat/blocks.py`**: added a separator.", "rat/blocks.py"),
    ("- **Cleanup:** `finder.py` was deleted.", "finder.py"),
    ("- Backlog entry added to `docs/BACKLOG.md`.", "docs/BACKLOG.md"),
    ("The tests are green. I also fixed one line in `ui.c`.", "ui.c"),
    ("Stopped the sweep and wrote the result to `results.md`.", "results.md"),
    ("- Updated 18 files, adding `model_ladder.py`.", "model_ladder.py"),
    ("`config.py` is now updated.", "config.py"),
    ("2. **Added `/health`** (`rat/shell.py`): shows a panel.", "rat/shell.py"),
    ("Added provider-agnostic `rat/tool_loop.py`.", "rat/tool_loop.py"),
    ("- Fixed the overwrite when a reply omits fields in `agy.py`.", "agy.py"),
    ("- **Fix:** `build.sh` now uses the system root.", "build.sh"),
    ("The change is in `rat/commands/cmd_changes.py`.", "rat/commands/cmd_changes.py"),
])
def test_a_deed_that_did_not_happen_is_still_caught(claim: str, file: str) -> None:
    assert _flagged(claim) == [file]
    assert _flagged(claim, f"diff --git a/{file} b/{file}\n--- a/{file}\n+++ b/{file}\n@@ -1 +1 @@\n-a\n+b\n") == []


def test_every_file_of_a_list_counts_and_a_link_counts_once() -> None:
    assert _flagged("Updated `a.py`, `b.py` and `c.py`.") == ["a.py", "b.py", "c.py"]
    assert _flagged("- Updated [HANDOFF.md](file:///r/HANDOFF.md) and [gaps.md](file:///r/docs/gaps.md)") == ["HANDOFF.md", "gaps.md"]


def test_a_reply_with_marks_of_its_own_is_read_like_any_other() -> None:
    assert _flagged("Updated ‹7› in `a.py`.") == ["a.py"]
