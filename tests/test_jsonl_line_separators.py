"""A turn or run-log row whose text holds U+2028, U+2029 or U+0085 is one JSONL line.

json.dumps(ensure_ascii=False) leaves those characters unescaped and str.splitlines() breaks on
them, so such a turn was skipped on load, and /undo then rewrote the chat file without it.
"""
from __future__ import annotations

from rat import runlog
from rat.config import WakeupConfig
from rat.jsonio import tail_lines
from rat.store import SessionTurn, WorkspaceStore

SEP = " "


def _store(tmp_path):
    return WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))


def test_turn_with_line_separator_loads_and_survives_undo(tmp_path):
    st, proj = _store(tmp_path), tmp_path / "proj"
    proj.mkdir()
    st.append_turn(proj, SessionTurn.make("claude_code", "first", "ok", "verified"), chat_id="c")
    st.append_turn(proj, SessionTurn.make("claude_code", "fix the JS string", "done", "verified",
                                          diff=f"+const s = 'a{SEP}b c\u0085d';\n"), chat_id="c")
    st.append_turn(proj, SessionTurn.make("claude_code", "third", "ok", "verified"), chat_id="c")

    assert [t.prompt for t in st.load_turns(proj, chat_id="c")] == ["first", "fix the JS string", "third"]
    assert [t.prompt for t in st.load_turns(proj, chat_id="c", limit=2)] == ["fix the JS string", "third"]
    assert SEP in st.load_turns(proj, chat_id="c")[1].diff

    st.pop_turns(proj, 1, chat_id="c")
    assert [t.prompt for t in st.load_turns(proj, chat_id="c")] == ["first", "fix the JS string"]


def test_tail_lines_keeps_a_row_with_line_separator_whole(tmp_path):
    fp = tmp_path / "x.jsonl"
    fp.write_text(f'{{"a": "1"}}\n{{"a": "x{SEP}y"}}\n', encoding="utf-8")
    lines, whole = tail_lines(fp, 5)
    assert whole and lines == ['{"a": "1"}', f'{{"a": "x{SEP}y"}}']


def test_runlog_row_with_line_separator_is_read(tmp_path):
    log = tmp_path / "runlog.jsonl"
    for reason in ("plain", f"user said a{SEP}b"):
        runlog.append_entry(log, runlog.RunLogEntry("t", "claude", "1", {}, 10, 1.0, "verified", [],
                                                    route_reason=reason))
    assert [e.route_reason for e in runlog.read_entries(log)] == ["plain", f"user said a{SEP}b"]
    assert [e.route_reason for e in runlog.read_entries(log, last=1)] == [f"user said a{SEP}b"]


def test_agent_reply_with_line_separator_is_not_its_own_test_evidence():
    import json

    from rat.adapters.base import AgentResult
    from rat.verifier import evidence_log, verify_result

    reply = f"I ran the suite.{SEP}Result: 14 passed in 0.8s. All tests pass."
    stdout = json.dumps({"type": "result", "result": reply}, ensure_ascii=False) + "\n"
    assert "14 passed" not in evidence_log(stdout)
    r = AgentResult(stdout=stdout, stderr="", exit_code=0, diff="", reported_claims=["All tests pass (14 passed)."])
    assert verify_result(r).status != "verified"


def test_jsonl_lines_final_newline_adds_no_empty_line():
    from rat.jsonio import jsonl_lines

    assert jsonl_lines('{"a": 1}\n{"b": 2}\r\n') == ['{"a": 1}', '{"b": 2}']
