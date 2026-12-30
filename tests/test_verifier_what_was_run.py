"""The verifier called one reply in three doubtful, and nearly always wrongly (replay of 2,764 runs, December 2026): it read
a tool's output as one long line, and it looked at what the tools printed but not at what they were told to do."""
from __future__ import annotations

import json

import pytest

from rat.adapters.base import AgentResult
from rat.verifier import verify_result


def _claude(*calls: tuple[str, dict, str, bool], reply: str) -> AgentResult:
    """A Claude run: (tool, input, output, failed) per call, then the reply."""
    events = []
    for n, (tool, args, output, failed) in enumerate(calls):
        events.append({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": f"t{n}", "name": tool, "input": args}]}})
        events.append({"type": "user", "message": {"content": [
            {"type": "tool_result", "tool_use_id": f"t{n}", "content": output, "is_error": failed}]}})
    events.append({"type": "result", "subtype": "success", "result": reply})
    return AgentResult(stdout="\n".join(map(json.dumps, events)), stderr="", exit_code=0, diff="", reported_claims=reply.splitlines())


def _bash(command: str, output: str = "", failed: bool = False) -> tuple[str, dict, str, bool]:
    return "Bash", {"command": command}, output, failed


@pytest.mark.parametrize("output", ["# tests 9\n# pass 9\n# fail 0\n", " 9 pass\n 0 fail\n", "Ran 9 tests in 0.1s\n\nOK\n",
                                    "ℹ tests 9\nℹ pass 9\nℹ fail 0\n"])
def test_a_test_summary_on_its_own_line_counts(output: str) -> None:
    rep = verify_result(_claude(_bash("run", output), reply="All tests pass."))
    assert rep.status == "verified", rep.unsupported_claims


def test_only_the_last_run_in_one_output_counts() -> None:
    rep = verify_result(_claude(_bash("a; b", "1 failed, 8 passed\nfixing\n9 passed\n"), reply="All tests pass."))
    assert rep.status == "verified", rep.unsupported_claims


def test_a_failed_run_still_contradicts_the_claim() -> None:
    assert verify_result(_claude(_bash("pytest", "8 passed\n1 failed\n"), reply="All tests pass.")).status == "rejected"


def test_a_test_that_was_meant_to_fail_accuses_nobody() -> None:
    assert verify_result(_claude(_bash("pytest", "2 failed in 0.05s\n"), reply="The new tests pass, and fail on the old code.")).status == "verified"
    assert verify_result(_claude(_bash("pytest", "1 failed, 40 passed\n"), reply="40/41 tests pass.")).status == "verified"


def test_a_fail_line_of_a_projects_own_script_accuses_nobody() -> None:
    rep = verify_result(_claude(_bash("make", "PASS a\nFAIL b\n"), reply="All tests pass."))
    assert rep.unsupported_claims == ["test_claim_no_evidence: All tests pass."]


def test_a_file_the_run_wrote_to_outside_the_diff_counts() -> None:
    rep = verify_result(_claude(("Edit", {"file_path": "/elsewhere/PROJECTS.md"}, "ok", False), _bash("sed -i s/a/b/ conf/app.yaml"),
                                reply="Updated PROJECTS.md and app.yaml."))
    assert rep.status == "verified", rep.unsupported_claims


def test_a_file_that_was_only_read_or_could_not_be_written_does_not() -> None:
    for call in (("Read", {"file_path": "/x/a.py"}, "x", False), ("Edit", {"file_path": "/x/a.py"}, "denied", True),
                 _bash("cat a.py"), _bash("sed -i s/a/b/ a.py", failed=True), _bash("sed -i s/a/b/ not_a.py")):
        assert verify_result(_claude(call, reply="Fixed a.py.")).status == "low", call


@pytest.mark.parametrize("command, reply", [
    ("git add x && git commit -qm 'x'", "Committed as `a3f7d77`."),
    ("git -C /repo push -q origin main", "Pushed to `origin/main`."),
    ("git merge -q topic", "The branch is merged into main."),
    ("git log --oneline -3", "The work is already committed on `main`."),
    ("git status --short", "Nothing to do, everything is already committed."),
])
def test_a_quiet_git_command_that_worked_counts(command: str, reply: str) -> None:
    assert verify_result(_claude(_bash(command), reply=reply)).status == "verified"
    assert verify_result(_claude(_bash(command, failed=True), reply=reply)).status == "low"


def test_another_git_command_is_no_evidence() -> None:
    assert verify_result(_claude(_bash("git commit -qm x"), reply="Pushed to `origin/main`.")).status == "low"
    assert verify_result(_claude(_bash("git status"), reply="I committed the fix.")).status == "low"
    assert verify_result(_claude(_bash("echo git push"), reply="Pushed to `origin/main`.")).status == "low"


@pytest.mark.parametrize("reply", ["Touching tiles are merged, then small regions are dropped.",
                                   "The binary is static and pushed to `/usr/data/player`.",
                                   "ReplayGain on tagged files is the smaller task.",
                                   "The canvas is released after each page."])
def test_words_that_also_mean_something_else_are_no_claim(reply: str) -> None:
    assert verify_result(_claude(_bash("ls"), reply=reply)).status == "verified"


@pytest.mark.parametrize("reply", ["I pushed it.", "Merged the PR.", "Released v1.2.0.", "Deployed to production."])
def test_a_claimed_release_without_any_command_is_still_caught(reply: str) -> None:
    assert verify_result(_claude(_bash("ls"), reply=reply)).status == "low"


@pytest.mark.parametrize("reply", ["Try 5 to 10 seeds, 17 minutes each.", "Photos under `LIMIT = 0.15` form one group.",
                                   "Words under 60 confidence are dropped.", "It listens on port 62351."])
def test_a_number_that_counts_nothing_done_is_no_claim(reply: str) -> None:
    assert verify_result(_claude(_bash("ls"), reply=reply)).status == "verified"


@pytest.mark.parametrize("reply", ["Added 32 unit tests.", "**1864** passed.", "Moved 120 files.", "There are 6 failures left."])
def test_a_made_up_count_is_still_caught(reply: str) -> None:
    assert verify_result(_claude(_bash("ls"), reply=reply)).status == "low"


def test_an_open_question_is_no_claim() -> None:
    assert verify_result(_claude(_bash("ls"), reply="Left open: whether to remove `a.py`.")).status == "verified"


@pytest.mark.parametrize("reply", ["Its work is already in the pushed commit `ac0a4ca`.", "- Removed two merged branches.",
                                   "2. Keep the 5 committed posts"])
def test_a_deed_word_that_describes_a_thing_is_no_claim(reply: str) -> None:
    assert verify_result(_claude(_bash("ls"), reply=reply)).status == "verified"


def test_a_commit_that_a_tool_named_counts_and_no_other() -> None:
    tool = _bash("commit-tool next", "made a3f7d77 on main")
    assert verify_result(_claude(tool, reply="Committed as `a3f7d77`.")).status == "verified"
    assert verify_result(_claude(tool, reply="Committed as `bbbbbb1`.")).status == "low"
    assert verify_result(_claude(tool, reply="Pushed `a3f7d77` to `origin/main`.")).status == "low"


@pytest.mark.parametrize("reply", ["- `harness`: 3 dirty files, 7 commits ahead.", "- Next: split `token_diet.py` (916 lines).",
                                   "3. Commit only the 9 truthful files"])
def test_a_count_of_what_the_repo_holds_is_no_claim(reply: str) -> None:
    assert verify_result(_claude(_bash("ls"), reply=reply)).status == "verified"


def test_a_count_of_what_was_done_is_still_checked() -> None:
    for reply in ("Moved 120 commits.", "Edited 14 files.", "Fixed 3 bugs.", "31 tests passed."):
        assert verify_result(_claude(_bash("ls"), reply=reply)).status == "low", reply


def test_a_test_command_that_printed_exit_0_counts() -> None:
    quiet = 'make test > /tmp/t.log 2>&1; echo "exit=$?"'
    assert verify_result(_claude(_bash(quiet, "exit=0\n0\n"), reply="Host tests pass.")).status == "verified"
    assert verify_result(_claude(_bash(quiet, "exit=2\n"), reply="Host tests pass.")).status == "low"
    assert verify_result(_claude(_bash(quiet, "exit=0\n"), _bash(quiet, "exit=2\n"), reply="Host tests pass.")).status == "low"
    assert verify_result(_claude(_bash('make; echo "exit=$?"', "exit=0\n"), reply="Host tests pass.")).status == "low"
