"""A Claude Code or Antigravity chat opens in the Desk a page at a time, as a RAT chat does: the last 40 turns, the
whole chat's turn count and the place of the first turn shown ("N older turns"), and `before` for older pages. A
Claude Code transcript is read only as far as the page needs. The pages, put together, are the chat that
chat_index.messages reads whole, ids included."""
from __future__ import annotations

import contextlib
import io
import json
import os
from pathlib import Path

import pytest

from rat import app_chats, chat_index, claude_log

SID = "s-long"


def _u(text, **k):
    return {"type": "user", "cwd": "/w/app", "message": {"role": "user", "content": text}, **k}


def _a(blocks, **k):
    return {"type": "assistant", "cwd": "/w/app", "message": {"role": "assistant", "content": blocks}, **k}


def _rows(turns: int, start: int = 0) -> list[dict]:
    rows: list[dict] = []
    for t in range(start, start + turns):
        rows.append(_u(f"fix thing {t} <system-reminder>noise</system-reminder>", turnOrigin="human"))
        if t % 7 == 3:
            rows.append(_u("Caveat: a note", isMeta=True, turnOrigin="human"))  # no turn
            rows.append(_u("a hook's prompt"))  # a program sent it: no turn
            rows.append(_a([{"type": "text", "text": "side chain"}], isSidechain=True))
        if t == 50:
            rows.append(_u("This session is being continued from a previous conversation that ran out.", turnOrigin="human"))
        rows.append(_a([{"type": "text", "text": f"Looking at {t}."},
                        {"type": "tool_use", "name": "Edit", "input": {"file_path": "/w/app/a.py"}}]))
        rows.append(_u([{"type": "tool_result", "content": "ok " * 50}]))
        if t % 5:
            rows.append(_a([{"type": "text", "text": f"Done with {t}."}]))
    return rows


def _write(fp: Path, rows: list[dict], mode: str = "w") -> None:
    with open(fp, mode, encoding="utf-8") as fh:
        fh.write("".join(json.dumps(r, separators=(",", ":")) + "\n" for r in rows))


@pytest.fixture
def claude(tmp_path, monkeypatch) -> Path:
    home = tmp_path / "claude"
    monkeypatch.setattr(claude_log, "claude_home", lambda: home)
    monkeypatch.setattr(app_chats, "antigravity_home", lambda: tmp_path / "agy")
    app_chats._SCANS.clear()
    fp = home / "projects" / "-w-app" / f"{SID}.jsonl"
    fp.parent.mkdir(parents=True)
    _write(fp, [{"type": "custom-title", "customTitle": "Long one"}, *_rows(130)])
    return fp


def _all_pages(cid: str) -> tuple[list[dict], int]:
    got = chat_index.messages_page(cid)
    pages, first = [got["messages"]], got["firstTurn"]
    while first > 0:
        older = chat_index.messages_page(cid, first)
        assert older["turnCount"] == got["turnCount"]
        pages.insert(0, older["messages"])
        first = older["firstTurn"]
    return [m for p in pages for m in p], got["turnCount"]


def test_the_last_page_is_the_last_40_turns_of_the_whole_chat(claude):
    whole = chat_index.messages(f"claude:{SID}")
    got = chat_index.messages_page(f"claude:{SID}")
    assert got["turnCount"] == 130 == len(app_chats.read_claude(claude).turns)
    assert got["firstTurn"] == 90
    assert got["messages"] == [m for m in whole if int(m["id"].rsplit("-", 1)[1]) >= 90]
    older = chat_index.messages_page(f"claude:{SID}", 90)
    assert older["firstTurn"] == 50 and older["messages"][0]["id"] == f"claude:{SID}-u-50"


def test_the_pages_put_together_are_the_whole_chat(claude):
    joined, total = _all_pages(f"claude:{SID}")
    assert joined == chat_index.messages(f"claude:{SID}")
    assert total == 130


def test_a_chat_that_grows_is_read_from_where_the_last_read_ended(claude, monkeypatch):
    scans: list[int] = []
    real = app_chats._scan_turns
    monkeypatch.setattr(app_chats, "_scan_turns", lambda mm, starts, pos: scans.append(pos) or real(mm, starts, pos))
    cid = f"claude:{SID}"
    assert chat_index.messages_page(cid)["turnCount"] == 130
    assert chat_index.messages_page(cid)["turnCount"] == 130
    assert scans == [0], "an unchanged transcript is not searched again"
    size = claude.stat().st_size
    half = json.dumps(_u("fix the next thing", turnOrigin="human"), separators=(",", ":"))
    with open(claude, "a", encoding="utf-8") as fh:
        fh.write(half[:20])  # Claude Code is writing a row
    os.utime(claude, ns=(claude.stat().st_atime_ns, claude.stat().st_mtime_ns + 1000))
    assert chat_index.messages_page(cid)["turnCount"] == 130
    with open(claude, "a", encoding="utf-8") as fh:
        fh.write(half[20:] + "\n")
    _write(claude, _rows(3, start=131), "a")
    os.utime(claude, ns=(claude.stat().st_atime_ns, claude.stat().st_mtime_ns + 2000))
    got = chat_index.messages_page(cid)
    assert got["turnCount"] == 134
    assert all(p >= size - 1000 for p in scans[1:]), scans
    assert _all_pages(cid)[0] == chat_index.messages(cid)


def test_a_transcript_written_anew_is_searched_again(claude):
    cid = f"claude:{SID}"
    assert chat_index.messages_page(cid)["turnCount"] == 130
    _write(claude, _rows(12))
    os.utime(claude, ns=(claude.stat().st_atime_ns, claude.stat().st_mtime_ns + 5000))
    assert chat_index.messages_page(cid)["turnCount"] == 12
    assert _all_pages(cid)[0] == chat_index.messages(cid)


def test_a_chat_a_program_started_and_an_empty_one_show_nothing(claude):
    _write(claude, [_u("go", turnOrigin="sdk"), *_rows(3)])
    assert chat_index.messages(f"claude:{SID}") == []
    assert chat_index.messages_page(f"claude:{SID}") == {"messages": [], "turnCount": 0, "firstTurn": 0}
    claude.write_text("")
    assert chat_index.messages_page(f"claude:{SID}") == {"messages": [], "turnCount": 0, "firstTurn": 0}
    assert chat_index.messages_page("claude:nope")["messages"] == []
    assert chat_index.messages_page("claude:../x")["messages"] == []


def test_an_antigravity_chat_is_paged_too(tmp_path, monkeypatch):
    agy = tmp_path / "agy"
    monkeypatch.setattr(app_chats, "antigravity_home", lambda: agy)
    log = agy / "brain" / "a1" / ".system_generated" / "logs" / "transcript.jsonl"
    log.parent.mkdir(parents=True)
    rows = [r for t in range(45) for r in ({"type": "USER_INPUT", "content": f"<USER_REQUEST>\nPaint {t}\n</USER_REQUEST>"},
                                         {"type": "PLANNER_RESPONSE", "content": f"Painted {t}."})]
    log.write_text("".join(json.dumps(r) + "\n" for r in rows))
    got = chat_index.messages_page("antigravity:a1")
    assert (got["turnCount"], got["firstTurn"], got["messages"][0]["content"]) == (45, 5, "Paint 5")
    assert _all_pages("antigravity:a1")[0] == chat_index.messages("antigravity:a1")


def test_the_desk_route_pages_an_app_chat(claude, monkeypatch, tmp_path):
    from rat.desk.chat_cli import get_rat_chat

    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))

    def route(**payload):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            get_rat_chat({"project": "app", "chatId": f"claude:{SID}", **payload})
        return json.loads(buf.getvalue())

    last = route()
    assert (last["turnCount"], last["firstTurn"], last["latestDiff"]) == (130, 90, "")
    assert len([m for m in last["messages"] if m["role"] == "user"]) == 40
    assert last["messages"][0] == {"id": f"claude:{SID}-u-90", "role": "user", "content": "fix thing 90"}
    older = route(before=90)
    assert (older["turnCount"], older["firstTurn"]) == (130, 50) and "latestDiff" not in older
    assert older["messages"][-1]["id"].startswith(f"claude:{SID}-") and older["messages"][-1]["id"].endswith("-89")
