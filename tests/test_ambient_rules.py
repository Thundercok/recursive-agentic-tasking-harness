"""A correction typed as an ordinary message is offered as a project rule, without a command."""
from __future__ import annotations

import asyncio
import json
import subprocess
import threading
from dataclasses import asdict
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import rule_maker, runtime, shell, turn_events
from rat.adapters.base import AgentResult
from rat.outcomes import TurnOutcome
from rat.rules import Rule, is_correction_prompt, load_rules, save_rules, takes_back
from rat.runtime import TurnFinishedEvent
from rat.verifier import VerificationReport

BAD = "diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -1,1 +1,2 @@\n x = 1\n+print(x)\n"
FIX = "diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -1,2 +1,2 @@\n x = 1\n-print(x)\n+log.info(x)\n"
OTHER = "diff --git a/b.py b/b.py\n--- a/b.py\n+++ b/b.py\n@@ -1,1 +1,2 @@\n y = 1\n+z = 2\n"
RULE = Rule("pattern", "**/*.py", r"\bprint\(", "use the logger")


@pytest.mark.parametrize("text", [
    "don't import requests here", "Don’t use print", "dont add comments", "never use print()", "please do not add emoji",
    "ok but don't touch the css", "stop adding docstrings", "no more inline styles", "avoid using globals",
    "you should not catch Exception", "it must not print", "fix it. Never use eval", "đừng dùng global dict",
    "sửa đi nhưng đừng thêm comment", "không được dùng print", "cấm import os",
])
def test_a_correction_is_recognised(text):
    assert is_correction_prompt(text)


@pytest.mark.parametrize("text", [
    "", "fix the login bug", "/correct don't use print", "!echo never", "don't use print " * 20,
    "i do not know what you just did", "nah, i will never type passwords myself", "users don't read this",
    "why don't we add a test", "it never worked", "done done, no more", "chạy không được", "không được rồi",
    "the button doesn't work", "stop", "never mind", "don't know why it fails", "đừng lo",
])
def test_other_messages_are_not(text):
    assert not is_correction_prompt(text)


def test_takes_back():
    assert takes_back(BAD, FIX)
    assert not takes_back(BAD, OTHER) and not takes_back(BAD, BAD) and not takes_back("", FIX) and not takes_back(BAD, "")
    blank = "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n{}\n{}}}\n"
    assert not takes_back(blank.format("+", "+"), blank.format("-", "-"))  # a blank line or a brace says nothing


# ── the turn ────────────────────────────────────────────────────────────────

@pytest.fixture
def proj(tmp_path: Path) -> Path:
    p = tmp_path / "proj"
    p.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=p, check=True)
    (p / "a.py").write_text("x = 1\nlog.info(x)\n")
    return p


class Turn:
    """`run_turn` with a stand-in agent whose turn made the change `now`."""

    def __init__(self, proj: Path, monkeypatch):
        self.proj, self.mp, self.asked = proj, monkeypatch, []

    def __call__(self, prompt="don't use print", *, before=BAD, now=FIX, rule=RULE, exit_code=0, worktree=None,
                 raises=None, cancel=False, **spec) -> TurnFinishedEvent:
        self.asked.clear()

        def propose(_engine, _workdir, diff, text, cancel_event=None):
            self.asked.append((diff, text))
            if raises:
                raise raises
            return rule, ""

        self.mp.setattr(rule_maker, "propose_rule", propose)
        res = AgentResult(stdout="", stderr="", exit_code=exit_code, diff=now, agent_name="claude")
        out = TurnOutcome("t", res, VerificationReport(status="verified"), Path("raw"), "ok", worktree_path=worktree)
        store = SimpleNamespace(
            load_turns=lambda *a, **k: [SimpleNamespace(agent="claude", change=before)] if before is not None else [],
            get_chat_title=lambda *a, **k: "t")
        engine = SimpleNamespace(store=store, choose_agent=lambda **k: SimpleNamespace(agent="claude"))
        sessions = SimpleNamespace(state=SimpleNamespace(diet_paused=False), set_last_worktree=lambda *a: None)
        self.mp.setattr(runtime, "deliver_subchat_result", lambda *a, **k: None)
        stop = threading.Event()
        app = SimpleNamespace(execute=lambda *a, **k: (stop.set() if cancel else None) or SimpleNamespace(native_result=out))
        ns = dict(project_dir=str(self.proj), chat_id="c", prompt=prompt, expanded_prompt="", from_queue=False, split=None,
                  bypass_diet=False, bypass_budget=False, use_worktree=False,
                  config=asdict(runtime.SessionConfig(agent="claude", mode="build"))) | spec
        return runtime.run_turn(SimpleNamespace(**ns), lambda ev: None, stop, None, engine=engine, sessions=sessions,
                                application=app)


@pytest.fixture
def turn(proj, monkeypatch) -> Turn:
    return Turn(proj, monkeypatch)


def test_turn_proposes_rule_only_when_previous_diff_matches_and_clean_tree_has_zero_hits(turn, proj):
    ev = turn()
    assert ev.proposed_rule == asdict(RULE) and turn.asked == [(BAD, "don't use print")]
    back = turn_events.from_json(json.loads(json.dumps(turn_events.to_json(ev))))
    assert back.proposed_rule == asdict(RULE)
    (proj / "b.py").write_text("print(2)\n")  # the project still does it elsewhere: the rule would nag
    assert turn().proposed_rule is None


@pytest.mark.parametrize("kw", [
    {"prompt": "fix the login bug"}, {"before": ""}, {"before": None}, {"now": OTHER}, {"now": ""}, {"exit_code": 1},
    {"worktree": Path("wt")}, {"cancel": True}, {"from_queue": True}, {"bypass_diet": True},
])
def test_no_model_call_when_no_rule_could_come_of_it(turn, kw):
    assert turn(**kw).proposed_rule is None and turn.asked == []


def test_a_rule_the_project_has_is_not_offered_again(turn, proj):
    save_rules(proj, [RULE])
    assert turn().proposed_rule is None


@pytest.mark.parametrize("kw", [{"rule": None}, {"raises": RuntimeError("no lane")}])
def test_a_failed_proposal_never_fails_the_turn(turn, kw):
    ev = turn(**kw)
    assert ev.proposed_rule is None and ev.error is None and ev.outcome is not None


def test_a_broken_rules_file_never_fails_the_turn(turn, proj):
    (proj / ".rat").mkdir()
    (proj / ".rat/rules.json").write_text("{")
    assert turn().error is None


# ── the shell ───────────────────────────────────────────────────────────────

def _offer(monkeypatch, proj, pick):
    shown = []

    async def select(title, items, **kw):
        shown.append((title, items, kw))
        return pick, ""

    monkeypatch.setattr(shell, "inline_select_async", select)
    view = SimpleNamespace(pending_rules={"s": asdict(RULE)})
    asyncio.run(shell._offer_rule(SimpleNamespace(view=view, cwd=proj), "s"))
    asyncio.run(shell._offer_rule(SimpleNamespace(view=view, cwd=proj), "s"))
    return shown


@pytest.mark.parametrize("pick, kept", [("keep", True), ("skip", False), (None, False)])
def test_the_shell_asks_once_and_keeps_the_rule_on_yes(monkeypatch, proj, pick, kept):
    old = Rule("import", "**", "os", "no os")
    save_rules(proj, [old])
    [(_title, items, kw)] = _offer(monkeypatch, proj, pick)
    assert [k for k, _ in items] == ["keep", "skip"] and "use the logger" in items[0][1]
    assert kw["number_shortcuts"]  # 1 and 2 answer it
    assert load_rules(proj) == ([old, RULE] if kept else [old])


def test_a_broken_rules_file_is_left_alone(monkeypatch, proj, capsys):
    (proj / ".rat").mkdir()
    (proj / ".rat/rules.json").write_text("{")
    _offer(monkeypatch, proj, "keep")
    assert (proj / ".rat/rules.json").read_text() == "{" and "rules.json" in capsys.readouterr().out
