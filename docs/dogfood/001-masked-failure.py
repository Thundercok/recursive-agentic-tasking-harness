"""A test that was red before the turn hides one the turn breaks, when the runner is `bun run test` + node:test."""
import json, subprocess, tempfile
from pathlib import Path
import rat
from rat import turn_verify
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.outcomes import TurnOutcome
from rat.store import WorkspaceStore
from rat.verifier import VerificationReport, failing_lines
from rat.worktree import snapshot_tree
print("rat from", rat.__file__)
tmp = Path(tempfile.mkdtemp()); repo = tmp / "repo"; repo.mkdir()
def sh(*a): subprocess.run(a, cwd=repo, check=True, capture_output=True)
def body(good): return ("import {test} from 'node:test'; import assert from 'node:assert';\n"
  "test('always red', () => assert.equal(1, 2));\n" f"test('sum', () => assert.equal({'2' if good else '3'}, 2));\n")
(repo/"package.json").write_text(json.dumps({"type":"module","scripts":{"test":"node --test --test-reporter=tap a.test.js"}}))
(repo/"bun.lock").write_text("{}"); (repo/"a.test.js").write_text(body(True)); (repo/"n.txt").write_text("0")
sh("git","init","-q"); sh("git","config","user.email","t@t"); sh("git","config","user.name","t"); sh("git","add","."); sh("git","commit","-qm","i")
store = WorkspaceStore(WakeupConfig(state_dir=tmp/"state"))
def turn(label, edit):
    before = snapshot_tree(repo); edit()
    o = TurnOutcome("t", AgentResult(stdout="ok", stderr="", exit_code=0, diff="x", agent_name="claude"), VerificationReport(status="verified"), Path("raw"), "a")
    out = turn_verify.verify_outcome(store, repo, o, "claude", "build", before, cancelled=False, timeout=60.0)
    print(f"{label}: verdict={out.verdict.status} check={'red' if out.check else None} note={out.check_note!r}")
print("cmd:", __import__("rat.check_finder", fromlist=["x"]).runnable_check(repo))
turn("turn 1, harmless edit, one test already red", lambda: (repo/"n.txt").write_text("1"))
turn("turn 2, breaks a second test             ", lambda: (repo/"a.test.js").write_text(body(False)))
turn("turn 3, breaks nothing more              ", lambda: (repo/"n.txt").write_text("2"))
last = store.load_last_check(repo); print("last line:", (last.get("tail") or "").strip().splitlines()[-1:]); print("named failures seen by RAT:", failing_lines(last.get("tail") or ""))
