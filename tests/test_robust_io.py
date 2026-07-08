"""Run log tolerates bad rows; corrupt state is quarantined; RAT_STATE_DIR is honoured."""
import json

from rat.config import load_config
from rat.runlog import RunLogEntry, append_entry, read_entries
from rat.store import WorkspaceStore


def _entry():
    return RunLogEntry(task_id="t", agent="claude", version="v", budget={}, tokens=1,
                       seconds=0.1, verdict="ok", raw_log_paths=[])


def test_read_entries_skips_bad_rows(tmp_path):
    log = tmp_path / "run.jsonl"
    append_entry(log, _entry())
    with log.open("a") as f:
        f.write('{"task_id": "trunc\n')
        f.write(json.dumps({**json.loads(log.read_text().splitlines()[0]), "future_field": 1}) + "\n")
    assert len(read_entries(log)) == 2


def test_corrupt_state_is_quarantined(tmp_path, monkeypatch):
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path))
    store = WorkspaceStore(load_config())
    store.cfg.state_file.parent.mkdir(parents=True, exist_ok=True)
    store.cfg.state_file.write_text("{not json")
    store.load_state()
    assert list(tmp_path.glob("*.corrupt-*"))


def test_rat_state_dir_is_read(tmp_path, monkeypatch):
    monkeypatch.delenv("WAKEUP_STATE_DIR", raising=False)
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path))
    assert load_config().state_dir == tmp_path


def test_swallowed_failure_is_logged(tmp_path, monkeypatch):
    import rat.log as rlog
    from rat.budget_guard import resolve_downgrade_lane
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path))
    monkeypatch.setattr(rlog, "_ready", False)
    for h in list(rlog._logger.handlers):
        rlog._logger.removeHandler(h)

    class Boom:
        def choose_agent(self, preferred=None):
            raise RuntimeError("no lane")

    assert resolve_downgrade_lane(Boom(), "claude") == "ollama"
    for h in rlog._logger.handlers:
        h.flush()
    assert "no lane" in (tmp_path / "rat.log").read_text()


def test_git_apply_timeout_is_reported_not_raised(tmp_path, monkeypatch) -> None:
    import subprocess
    from rat import patch

    def boom(*a, **k):
        raise subprocess.TimeoutExpired("git", 1)
    monkeypatch.setattr(patch.subprocess, "run", boom)
    try:
        patch._git_apply(["git", "apply"], tmp_path, "")
    except subprocess.TimeoutExpired:
        pass
    else:
        raise AssertionError("expected the helper to propagate so the caller can report it")
