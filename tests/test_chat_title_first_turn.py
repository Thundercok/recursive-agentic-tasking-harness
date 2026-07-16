from pathlib import Path

from rat.config import WakeupConfig
from rat.store import SessionTurn, WorkspaceStore


def _store(tmp_path: Path) -> tuple[WorkspaceStore, Path]:
    proj = tmp_path / "p"
    proj.mkdir()
    return WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state")), proj


def test_title_from_recent_turns_is_still_the_first_prompt(tmp_path: Path) -> None:
    st, proj = _store(tmp_path)
    for i in range(8):
        st.append_turn(proj, SessionTurn.make("claude", f"prompt {i}", "r", "verified"), chat_id="default")
    recent = st.load_turns(proj, chat_id="default", limit=5)
    assert st.get_chat_title(proj, "default", turns=recent) == "prompt 0"


def test_blank_first_prompt_does_not_crash(tmp_path: Path) -> None:
    st, proj = _store(tmp_path)
    st.append_turn(proj, SessionTurn.make("claude", "   \n", "r", "verified"), chat_id="c-blank")
    st.append_turn(proj, SessionTurn.make("claude", "\n  fix the login page\n", "r", "verified"), chat_id="c-blank")
    assert st.get_chat_title(proj, "c-blank") == "fix the login page"


def test_explicit_empty_turns_still_means_new_chat(tmp_path: Path) -> None:
    st, proj = _store(tmp_path)
    assert st.get_chat_title(proj, "c-new", turns=[]) == "new chat"
