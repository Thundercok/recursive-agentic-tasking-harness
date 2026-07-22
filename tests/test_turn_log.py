"""turn_log: the raw-output file, the run-log row and the AGY usage meter written after one agent call."""
from __future__ import annotations

import json
from pathlib import Path

from rat import turn_log
from rat.adapters.base import AgentResult, Budget
from rat.config import WakeupConfig
from rat.runlog import read_entries
from rat.store import WorkspaceStore
from rat.verifier import VerificationReport


def _res(**kw) -> AgentResult:
    base = dict(stdout="out", stderr="", exit_code=0, diff="", agent_name="claude", tokens=100)
    base.update(kw)
    return AgentResult(**base)


def _setup(tmp_path: Path):
    cfg = WakeupConfig(state_dir=tmp_path / "state")
    cfg.raw_dir.mkdir(parents=True, exist_ok=True)
    return cfg, WorkspaceStore(cfg)


def _log(cfg, store, tmp_path, res, verdict="verified", agent="claude", model=None, meta=None):
    return turn_log.log_agent_call(
        cfg, store, task_id="t1", agent=agent, prompt="do it", workdir=tmp_path, res=res,
        verdict=VerificationReport(status=verdict), resp_text="done", budget=Budget(max_steps=3),
        eff_model=model, meta=meta or {},
    )


def test_writes_raw_file_and_runlog_row(tmp_path):
    cfg, store = _setup(tmp_path)
    raw = _log(cfg, store, tmp_path, _res(), meta={"turn_id": "x1", "role": "editor"})
    data = json.loads(raw.read_text(encoding="utf-8"))
    assert data["task_id"] == "t1" and data["verdict"] == "verified" and data["task"] == "do it"
    (row,) = read_entries(cfg.runlog_file)
    assert row.turn_id == "x1" and row.role == "editor" and row.completed is True


def test_rejected_or_failed_is_not_completed(tmp_path):
    cfg, store = _setup(tmp_path)
    _log(cfg, store, tmp_path, _res(), verdict="rejected")
    _log(cfg, store, tmp_path, _res(exit_code=1))
    assert [r.completed for r in read_entries(cfg.runlog_file)] == [False, False]


def test_agy_pool_usage_recorded(tmp_path, monkeypatch):
    cfg, store = _setup(tmp_path)
    seen = []
    monkeypatch.setattr(store, "record_agy_usage", lambda pool, n: seen.append((pool, n)))
    monkeypatch.setattr(turn_log, "quota_pool", lambda agent, model: "agy-gemini")
    _log(cfg, store, tmp_path, _res(tokens=500), agent="agy")
    assert seen == [("agy-gemini", 500)]


def test_agy_pool_usage_passes_conversation_id(tmp_path, monkeypatch):
    cfg, store = _setup(tmp_path)
    seen = []
    monkeypatch.setattr(
        store,
        "record_agy_usage",
        lambda pool, n, *, conversation_id=None: seen.append((pool, n, conversation_id)),
    )
    monkeypatch.setattr(turn_log, "quota_pool", lambda agent, model: "agy-gemini")
    _log(cfg, store, tmp_path, _res(tokens=500, conversation_id="cid-42"), agent="agy")
    assert seen == [("agy-gemini", 500, "cid-42")]


def test_cache_only_turn_bills_a_tenth(tmp_path, monkeypatch):
    cfg, store = _setup(tmp_path)
    seen = []
    monkeypatch.setattr(store, "record_agy_usage", lambda pool, n: seen.append((pool, n)))
    monkeypatch.setattr(turn_log, "quota_pool", lambda agent, model: "agy-claude")
    _log(cfg, store, tmp_path, _res(tokens=0, cache_read_tokens=1000), agent="agy")
    assert seen == [("agy-claude", 100)]


def test_non_agy_pool_records_nothing(tmp_path, monkeypatch):
    cfg, store = _setup(tmp_path)
    seen = []
    monkeypatch.setattr(store, "record_agy_usage", lambda pool, n: seen.append((pool, n)))
    _log(cfg, store, tmp_path, _res())
    assert seen == []


def test_plain_stdout_fallback_hides_event_streams():
    assert turn_log.plain_stdout_fallback('{"type": "result"}\nx') == ""
    assert turn_log.plain_stdout_fallback("hello") == "hello"
    assert turn_log.plain_stdout_fallback("") == ""


def test_row_has_the_token_split_and_tree_ids(tmp_path):
    from rat.adapters.base import TokenSplit

    cfg, store = _setup(tmp_path)
    split = TokenSplit(input=8, output=100, cache_write=9200, cache_read=9000)
    _log(cfg, store, tmp_path, _res(token_split=split, cost_usd=0.01),
         meta={"role": "leaf", "tree_id": "t9", "node_id": "n2", "parent_id": "n1"})
    _log(cfg, store, tmp_path, _res())  # a lane that reports no split
    new, plain = read_entries(cfg.runlog_file)
    assert (new.input_tokens, new.output_tokens, new.cache_write_tokens, new.cache_read_tokens) == (8, 100, 9200, 9000)
    assert (new.role, new.tree_id, new.node_id, new.parent_id) == ("leaf", "t9", "n2", "n1")
    assert plain.input_tokens is None and plain.cache_write_tokens is None and plain.tree_id == ""


def test_rows_written_before_the_split_still_load(tmp_path):
    from dataclasses import asdict

    from rat.runlog import RunLogEntry

    cfg, _store = _setup(tmp_path)
    old = asdict(RunLogEntry(task_id="t", agent="claude_code", version="", budget={}, tokens=1, seconds=1.0,
                             verdict="verified", raw_log_paths=[]))
    for k in ("input_tokens", "output_tokens", "cache_write_tokens", "cache_read_tokens", "tree_id", "node_id",
              "parent_id"):
        old.pop(k)
    cfg.runlog_file.parent.mkdir(parents=True, exist_ok=True)
    cfg.runlog_file.write_text(json.dumps(old) + "\n", encoding="utf-8")
    (row,) = read_entries(cfg.runlog_file)
    assert row.input_tokens is None and row.node_id == ""
