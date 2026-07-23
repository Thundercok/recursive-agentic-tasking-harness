"""Turn events: one JSON line per runtime event, read incrementally."""
from __future__ import annotations

from pathlib import Path

import pytest

from rat.adapters.base import AgentResult, TokenSplit
from rat.model_ladder import LadderOffer
from rat.outcomes import TurnOutcome
from rat.runtime import (
    AutoContinueEvent,
    JobEvent,
    ParagraphEvent,
    RouteEvent,
    SwitchEvent,
    TaskEvent,
    ToolEvent,
    TurnFinishedEvent,
    TurnStartedEvent,
)
from rat.turn_events import EventReader, EventWriter, from_json, to_json
from rat.verifier import CheckResult, VerificationReport

P = Path("/tmp/proj")


def _outcome() -> TurnOutcome:
    check = CheckResult(cmd="pytest -q", exit_code=1, seconds=2.5, tail="1 failed")
    return TurnOutcome(
        task_id="rat-claude-1",
        result=AgentResult(stdout="out", stderr="", exit_code=0, diff="diff --git a/x b/x\n", tokens=1200,
                           tool_trace=[{"step": 1, "name": "Bash", "arguments": {"cmd": "ls"}, "ok": True}],
                           token_split=TokenSplit(**{f: 1 for f in TokenSplit.__dataclass_fields__})),
        verdict=VerificationReport(status="low", unsupported_claims=["file_not_in_diff(a.py): a"],
                                   checks={"diff": True}, check=check),
        raw_path=P / "raw.json",
        response_text="Done.",
        worktree_path=P / "wt",
        check=check,
        ladder_offer=LadderOffer(kind="escalate", rung=1, tier="routine", reason="r", prompt="again", from_label="haiku"),
    )


EVENTS = [
    TurnStartedEvent("k", P, "c1", "fix it", "fix the test", "claude", "build", from_queue=True),
    ToolEvent("k", 3, "Edit", "a.py", 4000, True, 1.5, ins=2, dels=1),
    ParagraphEvent("k", "**bold** text\nline two"),
    SwitchEvent("k", "claude", "agy-claude", model="sonnet", reason="quota"),
    RouteEvent("k", "claude", "haiku"),
    AutoContinueEvent("k", 2, 5),
    JobEvent("k", "j1", "pytest", "finished", "exit 0"),
    TaskEvent("k", "split", "goal", 1, "done", detail="d", planned=3, replaced=True),
    TurnFinishedEvent("k", P, "c1", "fix it", _outcome(), False, None, True),
    TurnFinishedEvent("k", P, "c1", "fix it", None, True, "boom", False),
]


@pytest.mark.parametrize("ev", EVENTS, ids=lambda e: type(e).__name__)
def test_each_event_round_trips(ev) -> None:
    import json

    back = from_json(json.loads(json.dumps(to_json(ev))))
    assert back == ev and type(back) is type(ev)


def test_partial_last_line_waits_for_its_newline(tmp_path: Path) -> None:
    import json

    path = tmp_path / "ev.jsonl"
    w = EventWriter(path)
    r = EventReader(path)
    w.emit(EVENTS[0])
    line = json.dumps(to_json(EVENTS[1]))
    with path.open("a") as fh:
        fh.write(line[:10])
    assert r.read_new() == [EVENTS[0]]
    assert r.read_new() == []  # half a line: nothing yet
    with path.open("a") as fh:
        fh.write(line[10:] + "\n")
    assert r.read_new() == [EVENTS[1]]
    w.close()


def test_second_reader_from_zero_gets_everything_once(tmp_path: Path) -> None:
    path = tmp_path / "ev.jsonl"
    w = EventWriter(path)
    for ev in EVENTS:
        w.emit(ev)
    w.close()
    first, second = EventReader(path), EventReader(path)
    assert first.read_new() == EVENTS and first.read_new() == []
    assert second.read_new() == EVENTS and second.read_new() == []


def test_missing_file_reads_nothing(tmp_path: Path) -> None:
    assert EventReader(tmp_path / "none.jsonl").read_new() == []


def test_only_rat_classes_are_built() -> None:
    with pytest.raises(ValueError):
        from_json({"__dc__": "subprocess:Popen"})


def test_a_stand_in_outcome_round_trips():
    import json
    from types import SimpleNamespace

    out = SimpleNamespace(response_text="ok", result=SimpleNamespace(exit_code=0, diff=""), worktree_path=P / "wt")
    ev = TurnFinishedEvent("k", P, "c1", "t", out, False, None, True)
    back = from_json(json.loads(json.dumps(to_json(ev))))
    assert back.outcome == out
