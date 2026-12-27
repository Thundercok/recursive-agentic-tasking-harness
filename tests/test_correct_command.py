"""/correct: one cheap call turns the user's correction into a rule, and code checks it before it is kept."""
from __future__ import annotations

import json
import re
import subprocess
from types import SimpleNamespace

import pytest

from rat.commands.cmd_correct import _cmd_correct, propose_rule
from rat.rules import Rule, load_rules, save_rules

DIFF = "diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -1,1 +1,2 @@\n x = 1\n+print(x)\n"
GOOD = {"kind": "pattern", "files": "**/*.py", "match": r"\bprint\(", "message": "no print"}


class Engine:
    def __init__(self, reply, lanes=("claude", "agy-cheap"), turns=(DIFF, "")):
        self.reply, self.lanes, self.calls = reply, lanes, []
        self.store = SimpleNamespace(
            load_turns=lambda cwd, chat_id="default", limit=0: [SimpleNamespace(change=d) for d in turns])

    def probe_runtimes(self):
        return tuple(SimpleNamespace(name=n, available=n in self.lanes) for n in ("claude", "agy-cheap"))

    def choose_agent(self, prompt="", preferred=None, **kw):
        return SimpleNamespace(agent="agy-cheap")

    def execute_once(self, lane, prompt, workdir, **kw):
        self.calls.append((lane, prompt, kw))
        text = self.reply if isinstance(self.reply, str) else json.dumps(self.reply)
        return SimpleNamespace(response_text=text, result=SimpleNamespace(exit_code=0))


@pytest.fixture
def say(tmp_path, monkeypatch, capsys):
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    (tmp_path / "a.py").write_text("x = 1\nprint(x)\n")
    (tmp_path / "b.py").write_text("print(2)\n")

    def run(line, eng, answer="y"):
        asked = []
        monkeypatch.setattr("builtins.input", lambda q="": asked.append(q) or answer)
        _cmd_correct(line, SimpleNamespace(engine=eng, cwd=tmp_path, chat_id="c"))
        return re.sub(r"\x1b\[[0-9;]*m", "", capsys.readouterr().out), asked
    run.root = tmp_path
    return run


def test_a_proposed_rule_that_hits_the_diff_is_shown_and_saved_on_yes(say):
    save_rules(say.root, [Rule("import", "**", "os", "no os")])
    out, asked = say("/correct don't use print", Engine(GOOD))
    for part in ("pattern", "**/*.py", r"\bprint\(", "no print", "a.py:2", "b.py:1"):
        assert part in out
    assert len(asked) == 1 and "[y/N]" in asked[0]
    assert load_rules(say.root) == [Rule("import", "**", "os", "no os"), Rule(**GOOD)]


@pytest.mark.parametrize("answer", ["", "n", "yes please"])
def test_no_keeps_nothing(say, answer):
    say("/correct don't use print", Engine(GOOD), answer)
    assert load_rules(say.root) == []


@pytest.mark.parametrize("reply, why", [
    ({**GOOD, "match": "logging"}, "does not match"),
    ({"cannot": "it is about naming taste"}, "it is about naming taste"),
    ("I think you should avoid print.", "no rule"),
    ({"kind": "pattern"}, "no rule"),
    ({**GOOD, "match": "("}, "bad regex"),
    ({**GOOD, "match": ".*"}, "every line"),
    ("[1, 2]", "no rule"),
])
def test_a_rule_that_cannot_be_kept_is_refused_with_its_reason(say, reply, why):
    eng = Engine(reply)
    out, asked = say("/correct don't use print", eng)
    assert why in out and not asked and load_rules(say.root) == [] and len(eng.calls) == 1


def test_a_failed_call_says_so(say):
    eng = Engine("")
    eng.execute_once = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("no quota left"))
    out, asked = say("/correct x", eng)
    assert "no quota left" in out and not asked


def test_without_a_turn_that_changed_files_no_call_is_made(say):
    eng = Engine(GOOD, turns=("", ""))
    out, _ = say("/correct don't use print", eng)
    assert not eng.calls and "no turn in this chat changed files" in out


def test_an_unreadable_rules_file_is_said_before_the_call(say):
    (say.root / ".rat").mkdir()
    (say.root / ".rat/rules.json").write_text("{")
    eng = Engine(GOOD)
    out, _ = say("/correct don't use print", eng)
    assert not eng.calls and "rules.json" in out and (say.root / ".rat/rules.json").read_text() == "{"


def test_list_and_rm(say):
    assert "no rules" in say("/correct list", Engine(""))[0]
    a, b = Rule("import", "**", "os", "no os"), Rule(**GOOD)
    save_rules(say.root, [a, b])
    out, _ = say("/correct list", Engine(""))
    assert "1" in out and "no os" in out and "no print" in out
    assert "1 to 2" in say("/correct rm 3", Engine(""))[0] and "1 to 2" in say("/correct rm x", Engine(""))[0]
    say("/correct rm 1", Engine(""))
    assert load_rules(say.root) == [b]


def test_correct_without_text_shows_usage(say):
    eng = Engine(GOOD)
    assert "usage: /correct" in say("/correct", eng)[0] and not eng.calls


def test_one_cheap_call_with_the_diff_and_the_correction(say):
    eng = Engine(GOOD, turns=(DIFF + "+" + "y" * 20_000,))
    say("/correct don't use print", eng)
    (lane, prompt, kw), = eng.calls
    assert lane == "claude" and kw == {"use_worktree": False, "mode": "plan", "model": "claude-haiku-5-5"}
    assert "don't use print" in prompt and "+print(x)" in prompt and len(prompt) < 8_500


def test_without_claude_the_router_picks_the_lane(say):
    eng = Engine(GOOD, lanes=("agy-cheap",))
    assert propose_rule(eng, say.root, DIFF, "no print")[0] == Rule(**GOOD)
    assert eng.calls[0][0] == "agy-cheap" and eng.calls[0][2]["model"] is None


def test_a_rule_another_shell_kept_while_this_one_asked_is_not_lost(say, monkeypatch):
    """/correct read the rules, called the agent and asked y/N, then saved the list it read first: a rule kept by
    another shell in the meantime was dropped."""
    other = Rule("import", "**", "os", "no os")
    real_input = []

    def answer(q=""):
        save_rules(say.root, [other])  # another shell keeps a rule while this one waits for y/N
        real_input.append(q)
        return "y"

    monkeypatch.setattr("builtins.input", answer)
    _cmd_correct("/correct don't use print", SimpleNamespace(engine=Engine(GOOD), cwd=say.root, chat_id="c"))
    assert real_input
    assert load_rules(say.root) == [other, Rule(**GOOD)]


def test_rm_removes_the_rule_shown_even_if_another_was_added_before_it(say, monkeypatch):
    first, second = Rule("import", "**", "os", "no os"), Rule(**GOOD)
    save_rules(say.root, [first, second])
    out, _ = say("/correct rm 2", Engine(GOOD))
    assert "removed" in out and load_rules(say.root) == [first]
    out, _ = say("/correct rm 1", Engine(GOOD))
    assert load_rules(say.root) == []
