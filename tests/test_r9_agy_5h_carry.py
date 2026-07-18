import time

import rat.quota_store as q
from rat.config import load_config
from rat.store import WorkspaceStore


def _store(tmp_path, monkeypatch):
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.setattr(q, "_antigravity_brain_roots", lambda: [])
    cfg = load_config()
    cfg.agy_limits_file.parent.mkdir(parents=True, exist_ok=True)
    return WorkspaceStore(cfg)


def test_setting_only_the_week_keeps_the_5h_spend(tmp_path, monkeypatch):
    st = _store(tmp_path, monkeypatch)
    st.write_agy_limit("agy-claude", 80, 50)
    st.record_agy_usage("agy-claude", 9_000_000)
    assert st.effective_agy_quota("agy-claude")[1] == 20.0
    st.write_agy_limit("agy-claude", 70)
    assert st.effective_agy_quota("agy-claude") == (70.0, 20.0)


def test_setting_only_the_week_keeps_the_5h_window_end(tmp_path, monkeypatch):
    st = _store(tmp_path, monkeypatch)
    st.write_agy_limit("agy-claude", 80, 50)
    data = st.read_agy_limits()
    data["agy-claude"]["updated_at"] = int(time.time()) - 4 * 3600  # 5h window opened 4h ago
    q.atomic_write_json(st.cfg.agy_limits_file, data)
    st.write_agy_limit("agy-claude", 70)
    end = st.read_agy_limits()["agy-claude"].get("five_hour_resets_at")
    assert end is not None and abs(end - (int(time.time()) + 3600)) < 60
