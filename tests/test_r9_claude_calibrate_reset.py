import json
import time

from rat.config import load_config
from rat.store import WorkspaceStore


def _store(tmp_path, monkeypatch):
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    cfg = load_config()
    cfg.claude_limits_file.parent.mkdir(parents=True, exist_ok=True)
    return cfg, WorkspaceStore(cfg)


def test_calibrating_claude_keeps_the_known_reset_times(tmp_path, monkeypatch):
    cfg, st = _store(tmp_path, monkeypatch)
    now = int(time.time())
    cfg.claude_limits_file.write_text(json.dumps({
        "five_hour_used": 40, "seven_day_used": 90,
        "five_hour_resets_at": now + 3600, "seven_day_resets_at": now + 86400, "updated_at": now,
    }))
    st.write_claude_limit(0.0)
    d = json.loads(cfg.claude_limits_file.read_text())
    assert d["seven_day_resets_at"] == now + 86400
    # two days later the week has reset, so Claude must read as available again
    d["updated_at"] -= 2 * 86400
    d["seven_day_resets_at"] -= 2 * 86400
    d["five_hour_resets_at"] -= 2 * 86400
    cfg.claude_limits_file.write_text(json.dumps(d))
    assert st.read_claude_limits() == (100.0, 100.0)


def test_calibrating_claude_drops_reset_times_already_past(tmp_path, monkeypatch):
    cfg, st = _store(tmp_path, monkeypatch)
    now = int(time.time())
    cfg.claude_limits_file.write_text(json.dumps({
        "five_hour_used": 40, "seven_day_used": 90,
        "seven_day_resets_at": now - 60, "updated_at": now - 3600,
    }))
    st.write_claude_limit(20.0)
    d = json.loads(cfg.claude_limits_file.read_text())
    assert "seven_day_resets_at" not in d
    assert st.read_claude_limits()[1] == 20.0
