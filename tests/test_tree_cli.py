"""`rat tree` and the shell's /tree share one code path: run, --json, list, resume, exit codes."""
from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import cli
from rat import tree as T
from rat.engine import WakeupEngine

PLAN = json.dumps({"leaves": [{"id": "a", "goal": "do a", "no_check": "test"},
                              {"id": "b", "goal": "do b", "depends_on": ["a"], "no_check": "test"}]})


@pytest.fixture
def fake_engine(tmp_path, monkeypatch):
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    calls: list[tuple[str, str]] = []

    def execute_once(self, agent, prompt, workdir, **kw):
        calls.append((kw["mode"], kw["call_meta"]["node_id"]))
        text = PLAN if kw["mode"] == "plan" else "done"
        return SimpleNamespace(response_text=text,
                               result=SimpleNamespace(exit_code=0, cost_usd=0.6, total_tokens=100, diff=""))

    monkeypatch.setattr(WakeupEngine, "execute_once", execute_once)
    monkeypatch.setattr(WakeupEngine, "choose_agent", lambda self, **k: SimpleNamespace(agent="claude"))
    monkeypatch.setattr(T, "default_planner", lambda engine, prompt: "claude")
    return calls


def test_rat_tree_json_puts_the_tree_on_stdout_and_progress_on_stderr(tmp_path, fake_engine, capsys):
    rc = cli.main(["tree", "--json", "--workdir", str(tmp_path), "fix the bug"])
    out, err = capsys.readouterr()
    tree = json.loads(out)
    assert rc == 3 and tree["status"] == "unverified"  # no project check: never "done"
    assert tree["goal"] == "fix the bug" and fake_engine == [("build", "root")]
    assert "tree " in err and "unverified" in err


def test_rat_tree_stops_at_the_dollar_cap_and_resume_finishes_without_rerunning(tmp_path, fake_engine, capsys):
    rc = cli.main(["tree", "--split", "--max-usd", "1", "--json", "--workdir", str(tmp_path), "big job"])
    tree = json.loads(capsys.readouterr().out)
    assert rc == 1 and tree["status"] == "stopped" and "dollar cap" in tree["reason"]
    assert fake_engine == [("plan", "root"), ("build", "a")]

    assert cli.main(["tree", "list"]) == 0
    assert tree["id"] in capsys.readouterr().out

    rc = cli.main(["tree", "resume", tree["id"], "--max-usd", "5", "--json"])
    done = json.loads(capsys.readouterr().out)
    assert rc == 3 and done["status"] == "unverified"
    assert fake_engine[2:] == [("build", "b")]  # a is not rerun
    assert [n["status"] for n in done["nodes"]] == ["done", "done"]


def test_rat_tree_misuse_and_unknown_resume(tmp_path, fake_engine, capsys):
    assert cli.main(["tree"]) == 2
    assert cli.main(["tree", "resume", "nope"]) == 2
    assert cli.main(["tree", "--max-usd", "0", "x"]) == 2
    assert "no saved tree" in capsys.readouterr().err


def test_parse_tree_args():
    assert T.parse_tree_args(["--split", "fix", "it", "--max-usd", "1.5"]) == {
        "split": True, "json": False, "max_usd": 1.5, "max_tokens": None, "parallel": None, "resume": None, "list": False,
        "goal": "fix it"}
    assert T.parse_tree_args(["resume", "abc"])["resume"] == "abc"
    with pytest.raises(ValueError):
        T.parse_tree_args(["--max-tokens", "x", "goal"])


def test_shell_tree_command_runs_the_same_path_and_prints_the_tree(tmp_path, fake_engine, capsys):
    from rat.commands.cmd_session import _cmd_tree
    from rat.config import load_config

    engine = WakeupEngine(load_config())
    ctx = SimpleNamespace(engine=engine, cwd=tmp_path, runtime=None, chat_id="c1")
    _cmd_tree("/tree --split do the thing", ctx)
    out = capsys.readouterr().out
    assert "plan: 2 leaves" in out and "unverified" in out
    (t,) = T.list_trees(Path(engine.cfg.state_dir))
    assert t.goal == "do the thing" and [n.status for n in t.nodes] == ["done", "done"]
    _cmd_tree("/tree", ctx)
    assert "usage" in capsys.readouterr().out


def test_resuming_a_tree_that_runs_is_refused_and_changes_nothing(tmp_path, fake_engine, capsys):
    import asyncio

    from rat.commands.cmd_session import _cmd_tree, _cmd_tree_live
    from rat.config import load_config

    assert cli.main(["tree", "--split", "--max-usd", "1", "--json", "--workdir", str(tmp_path), "big job"]) == 1
    tree = json.loads(capsys.readouterr().out)
    state = tmp_path / "state"
    before, calls = T.tree_file(state, tree["id"]).read_bytes(), len(fake_engine)
    line = f"tree {tree['id']} is still running"
    with T.running_lock(state, tree["id"]):
        assert cli.main(["tree", "resume", tree["id"]]) == 2
        out, err = capsys.readouterr()
        assert out == "" and err.splitlines() == [f"rat tree: {line}"]
        ctx = SimpleNamespace(engine=WakeupEngine(load_config()), cwd=tmp_path, runtime=None, chat_id="c-running")
        _cmd_tree(f"/tree resume {tree['id']}", ctx)
        assert capsys.readouterr().out.count(line) == 1
        asyncio.run(_cmd_tree_live(f"/tree resume {tree['id'][:6]}", ctx))
        assert [ln for ln in capsys.readouterr().out.splitlines() if ln.strip()][-1].count(line) == 1
    assert T.tree_file(state, tree["id"]).read_bytes() == before and len(fake_engine) == calls


def test_the_variant_help_names_every_variant(capsys):
    from rat import evals

    with pytest.raises(SystemExit):
        cli.main(["eval", "--help"])
    text = capsys.readouterr().out
    assert all(name in text for name in evals.VARIANTS), text
