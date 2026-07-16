"""/rewind and /undo rewrite the chat file through a temp file: a failed write (disk full) loses nothing."""
from __future__ import annotations

import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="RLIMIT_FSIZE is POSIX")

SCRIPT = textwrap.dedent("""
    import resource, signal, sys
    from pathlib import Path
    from rat.config import WakeupConfig
    from rat.store import WorkspaceStore, SessionTurn
    tmp = Path(sys.argv[1]); proj = tmp / "p"; proj.mkdir()
    st = WorkspaceStore(WakeupConfig(state_dir=tmp / "state"))
    for i in range(40):
        st.append_turn(proj, SessionTurn.make("claude", f"prompt {i}", "r" * 2000, "verified"), chat_id="c")
    signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
    resource.setrlimit(resource.RLIMIT_FSIZE, (30000, resource.RLIM_INFINITY))
    try:
        st.pop_turns(proj, 1, chat_id="c")
    except OSError:
        pass
    resource.setrlimit(resource.RLIMIT_FSIZE, (resource.RLIM_INFINITY, resource.RLIM_INFINITY))
    print(len(st.load_turns(proj, chat_id="c")))
""")


def test_failed_rewrite_keeps_every_turn(tmp_path: Path):
    root = Path(__file__).resolve().parent.parent
    out = subprocess.run([sys.executable, "-c", SCRIPT, str(tmp_path)], cwd=root, capture_output=True, text=True,
                         env={"PYTHONPATH": str(root), "PATH": "/usr/bin:/bin"}, timeout=60)
    assert out.returncode == 0, out.stderr
    assert out.stdout.strip() == "40"
    leftovers = [p.name for p in tmp_path.rglob("*.tmp*")]
    assert not leftovers


def test_pop_turns_still_pops(tmp_path: Path):
    from rat.config import WakeupConfig
    from rat.store import SessionTurn, WorkspaceStore

    st = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    for i in range(3):
        st.append_turn(tmp_path, SessionTurn.make("claude", f"p{i}", "r", "verified"), chat_id="c")
    popped = st.pop_turns(tmp_path, 2, chat_id="c")
    assert [t.prompt for t in popped] == ["p1", "p2"]
    assert [t.prompt for t in st.load_turns(tmp_path, chat_id="c")] == ["p0"]
