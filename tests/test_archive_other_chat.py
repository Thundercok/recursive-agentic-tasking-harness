from pathlib import Path

from rat.config import WakeupConfig
from rat.store import SessionTurn, WorkspaceStore


def test_archiving_another_chat_keeps_the_active_one(tmp_path: Path) -> None:
    proj = tmp_path / "p"
    proj.mkdir()
    st = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    state = st.load_state()
    for cid, ts in (("c-work", "2026-01-01"), ("c-old", "2026-01-02"), ("c-newer", "2026-01-03")):
        t = SessionTurn.make("claude", f"q {cid}", "a", "verified")
        t.timestamp = f"{ts}T00:00:00+00:00"
        st.append_turn(proj, t, chat_id=cid)
    st.set_active_chat(proj, "c-work", state)
    assert st.archive_chat(proj, "c-old", state) == "c-work"
    assert st.get_active_chat(proj, st.load_state()) == "c-work"


def test_archiving_the_active_chat_moves_to_another(tmp_path: Path) -> None:
    proj = tmp_path / "p"
    proj.mkdir()
    st = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    state = st.load_state()
    st.append_turn(proj, SessionTurn.make("claude", "a", "a", "verified"), chat_id="c-a")
    st.append_turn(proj, SessionTurn.make("claude", "b", "a", "verified"), chat_id="c-b")
    st.set_active_chat(proj, "c-a", state)
    assert st.archive_chat(proj, "c-a", state) == "c-b"
