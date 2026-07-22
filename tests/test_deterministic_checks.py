"""Deterministic checks turned from repeated RAT failures."""
from __future__ import annotations

import ast
import concurrent.futures
import json
from pathlib import Path

from rat.adapters.base import AgentResult, Budget
from rat.config import WakeupConfig
from rat.runlog import read_entries
from rat.store import SessionTurn, WorkspaceStore
from rat.turn_log import log_agent_call
from rat.verifier import VerificationReport

ROOT = Path(__file__).resolve().parent.parent


def test_no_unguarded_git_diff_calls_in_rat():
    """Every `git diff` call in rat/ must disable user diff config (ext-diff & color) or use `_git_out`."""
    offenders: list[str] = []
    for path in sorted((ROOT / "rat").rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), str(path))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            fn = node.func
            name = fn.attr if isinstance(fn, ast.Attribute) else (fn.id if isinstance(fn, ast.Name) else "")
            if name not in ("run", "_git"):
                continue
            if node.args and isinstance(node.args[0], (ast.List, ast.Tuple)):
                lits = [e.value for e in node.args[0].elts if isinstance(e, ast.Constant) and isinstance(e.value, str)]
            else:
                lits = [a.value for a in node.args if isinstance(a, ast.Constant) and isinstance(a.value, str)]
            if "diff" in lits and not ({"--no-ext-diff", "--no-color"} <= set(lits)):
                offenders.append(f"{path.relative_to(ROOT)}:{node.lineno} {name}({lits})")
    assert offenders == [], f"Unguarded git diff call(s): {offenders}"


def test_store_append_turn_writes_valid_single_line_jsonl(tmp_path):
    """Concurrent turn appends must never interleave or produce malformed JSONL lines."""
    cfg = WakeupConfig(state_dir=tmp_path / "state")
    store = WorkspaceStore(cfg)
    proj = tmp_path / "proj"
    proj.mkdir()

    def _write(i: int) -> None:
        store.append_turn(
            proj,
            SessionTurn(
                timestamp=f"2026-12-21T00:00:{i:02d}+00:00",
                agent="fake",
                prompt=f"prompt {i}\nwith newline",
                response=f"response {i}",
                verdict="verified",
                diff="",
            ),
            chat_id="default",
        )

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        list(ex.map(_write, range(40)))

    fp = store._chat_file(proj, "default")
    lines = fp.read_text(encoding="utf-8").splitlines()
    assert len(lines) == 40
    for ln in lines:
        obj = json.loads(ln)
        assert isinstance(obj, dict) and obj["agent"] == "fake"
    assert len(store.load_turns(proj, chat_id="default")) == 40


def test_log_agent_call_records_reject_reason(tmp_path):
    """Every rejected runlog row must carry a non-empty reject_reason."""
    cfg = WakeupConfig(state_dir=tmp_path / "state")
    cfg.raw_dir.mkdir(parents=True, exist_ok=True)
    store = WorkspaceStore(cfg)
    res = AgentResult(
        agent_name="fake",
        agent_version="0.1",
        exit_code=1,
        stdout="",
        stderr="boom",
        diff="",
        tokens=None,
        wall_seconds=0.5,
    )
    verdict = VerificationReport(status="rejected", exit_code=1)
    log_agent_call(
        cfg,
        store,
        task_id="t-rej",
        agent="fake",
        prompt="do thing",
        workdir=tmp_path,
        res=res,
        verdict=verdict,
        resp_text="",
        budget=Budget(max_steps=5, max_seconds=60, max_tokens=4000),
        eff_model=None,
        meta={},
    )
    entries = read_entries(cfg.runlog_file)
    assert len(entries) == 1
    assert entries[0].verdict == "rejected"
    assert entries[0].reject_reason.strip() != ""


def test_cap_stop_reject_reason_names_the_cap_not_the_kill_signal(tmp_path):
    """A run RAT stopped at its turn cap dies by SIGKILL; the runlog must say it was the cap."""
    cfg = WakeupConfig(state_dir=tmp_path / "state")
    cfg.raw_dir.mkdir(parents=True, exist_ok=True)
    res = AgentResult(agent_name="claude_code", agent_version="2", exit_code=-9, stdout="", stderr="", diff="",
                      tokens=30_000, wall_seconds=15.0, stopped_reason="turn_cap",
                      stopped_detail="turn token cap 120,000 reached (~141,999 tok)")
    log_agent_call(cfg, WorkspaceStore(cfg), task_id="t-cap", agent="claude", prompt="go", workdir=tmp_path, res=res,
                   verdict=VerificationReport(status="rejected", exit_code=-9), resp_text="",
                   budget=Budget(max_steps=5, max_seconds=60), eff_model="sonnet", meta={})
    reason = read_entries(cfg.runlog_file)[0].reject_reason
    assert reason.startswith("stopped by turn_cap: turn token cap 120,000")
    assert "SIGKILL" not in reason


def test_no_duplicated_agy_stream_reducer_in_rat():
    """Only rat/adapters/agy.py may reduce agy stream-json events; other lanes must use AgyStreamReducer."""
    allowed = ROOT / "rat" / "adapters" / "agy.py"
    offenders: list[str] = []
    for path in sorted((ROOT / "rat").rglob("*.py")):
        if path == allowed:
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"), str(path))
        str_lits = {
            n.value for n in ast.walk(tree)
            if isinstance(n, ast.Constant) and isinstance(n.value, str)
        }
        calls = {
            (n.func.attr if isinstance(n.func, ast.Attribute) else n.func.id)
            for n in ast.walk(tree)
            if isinstance(n, ast.Call) and isinstance(n.func, (ast.Name, ast.Attribute))
        }
        if "step_update" in str_lits and (
            "text_delta" in str_lits
            or "turn_cap_hit" in calls
            or "billable_tokens_from_usage" in calls
        ):
            offenders.append(str(path.relative_to(ROOT)))
    assert offenders == [], f"Duplicated agy stream reducer outside agy.py: {offenders}"


def test_no_inline_tool_loop_guard_in_rat():
    """All lanes must use ToolLoopGuard from rat/adapters/base.py instead of inline streak state."""
    allowed = ROOT / "rat" / "adapters" / "base.py"
    banned = {"same_tool_streak", "last_tool_sig"}
    offenders: list[str] = []
    for path in sorted((ROOT / "rat").rglob("*.py")):
        if path == allowed:
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"), str(path))
        names = {n.id for n in ast.walk(tree) if isinstance(n, ast.Name) and n.id in banned}
        if names:
            offenders.append(f"{path.relative_to(ROOT)}: {sorted(names)}")
    assert offenders == [], f"Inline tool-loop guard state found: {offenders}"
