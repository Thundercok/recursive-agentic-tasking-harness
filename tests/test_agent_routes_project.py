"""Routes that run an agent or apply a patch name a project; rat resolves its folder as the Desk's routes do.

/api/rat-core/run, /run/stream and /undo sent the server's own folder (the RAT checkout) as `workdir`, and rat took
"." when nothing was given: an API caller got an agent editing the RAT install. Now the server sends `project`, and
with neither a project nor a folder rat refuses.
"""
from __future__ import annotations

import io
import json
import sys
from pathlib import Path

import pytest

from rat.config import WakeupConfig
from rat.store import SessionTurn, WorkspaceStore


@pytest.fixture
def known(tmp_path: Path, monkeypatch) -> Path:
    proj = (tmp_path / "my-app").resolve()
    proj.mkdir()
    state = tmp_path / "state"
    store = WorkspaceStore(WakeupConfig(state_dir=state))
    store.append_turn(proj, SessionTurn.make("claude_code", "ask", "done", "verified", model="sonnet"), chat_id="c1")
    st = store.load_state()
    st.last_project, st.recent_projects = str(proj), [str(proj)]
    store.save_state(st)
    monkeypatch.setenv("RAT_STATE_DIR", str(state))
    return proj


def _run_main(monkeypatch, payload: dict) -> tuple[dict, list]:
    import rat.application as app
    seen: list = []

    def fake_execute(self, request, on_event=None):
        seen.append(request)
        raise RuntimeError("stop here")

    monkeypatch.setattr(app.RatApplication, "execute", fake_execute)
    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(payload)))
    out = io.StringIO()
    monkeypatch.setattr(sys, "stdout", out)
    app.main()
    return json.loads(out.getvalue().strip().splitlines()[-1]), seen


def test_a_run_with_no_project_is_refused(known: Path, monkeypatch):
    out, seen = _run_main(monkeypatch, {"prompt": "fix it"})
    assert out["ok"] is False and "No project given" in out["error"]
    assert seen == []


def test_a_run_names_its_project_and_runs_in_that_folder(known: Path, monkeypatch):
    _out, seen = _run_main(monkeypatch, {"prompt": "fix it", "project": "my-app"})
    assert [r.workdir.resolve() for r in seen] == [known]


def test_an_unknown_project_is_refused(known: Path, monkeypatch):
    out, seen = _run_main(monkeypatch, {"prompt": "fix it", "project": "no-such-app"})
    assert out["ok"] is False and "no-such-app" in out["error"] and seen == []


def test_undo_needs_a_project_and_applies_in_its_folder(known: Path, monkeypatch, capsys):
    import rat.worktree as wt
    from rat.desk import execution
    used: list[Path] = []
    monkeypatch.setattr(wt, "find_recorded_diff", lambda *_a, **_k: "diff --git a/x b/x\n")
    monkeypatch.setattr(wt, "undo_patch", lambda workdir, full, apply=False: (used.append(Path(workdir)), (True, ""))[1])
    execution.post_rat_core_undo({"patch": "diff --git a/x b/x\n", "apply": True})
    out = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert out["ok"] is False and "No project given" in out["message"] and used == []
    execution.post_rat_core_undo({"patch": "diff --git a/x b/x\n", "apply": True, "project": "my-app"})
    out = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert out["ok"] is True and used == [known]


def test_a_tree_with_no_folder_is_not_resumed_in_the_server_folder(tmp_path: Path, monkeypatch, capsys):
    """/api/rat-core/trees/:id/resume ran a saved /tree with an empty workdir in "." (the RAT checkout)."""
    from rat.jsonio import atomic_write_json
    from rat.tree import new_tree, tree_file
    from tests.desk_call import desk_json
    state = tmp_path / "state"
    t = new_tree("fix it", tmp_path)
    t.workdir = ""
    tf = tree_file(state, t.id)
    tf.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_json(tf, t.to_dict())
    out = desk_json("tree.post_rat_core_trees_by_id_resume_prepare", {"id": t.id}, state=state)
    assert out["ok"] is False and out.get("noFolder") is True and "folder" in out["error"]
    import rat.tree as tree_mod
    ran: list = []
    monkeypatch.setattr(tree_mod, "run_tree", lambda *a, **k: ran.append(k))
    monkeypatch.setenv("RAT_STATE_DIR", str(state))
    from rat.desk import tree as desk_tree
    with pytest.raises(ValueError, match="folder"):
        desk_tree.resume_run({"id": t.id})
    assert ran == []
