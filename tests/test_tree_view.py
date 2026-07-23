"""The live /tree view: rows, states, keys, the worker session, the dock alert and the tab title."""
from __future__ import annotations

import threading
import time

import pytest

from rat import tree as T
from rat.tree import Node, new_tree
from rat.ui import tree_view as V
from rat.ui.theme import _vis_len


def sample(tmp_path, status="running", phase="leaves"):
    t = new_tree("fix the flaky trim test and add a --dry-run flag to rat tree", tmp_path, "pytest -q")
    t.status, t.phase, t.plan_why = status, phase, "two independent changes"
    t.root.status, t.root.calls, t.root.seconds, t.root.tokens, t.root.lane, t.root.model = \
        "failed", 1, 38, 41_000, "claude", "claude-haiku-4-5"
    t.root.error_lines = ["FAILED tests/test_trim.py::test_empty - AssertionError"]
    t.nodes = [
        Node(id="a", goal="parse the --dry-run flag in parse_tree_args", status="done", calls=1, seconds=61,
             cost_usd=0.042, lane="openrouter", model="sonnet-5.5", result="flag parsed",
             changed_files=["rat/tree.py"], diff_stat="1 file, +12 -2", check="pytest -q tests/test_tree.py"),
        Node(id="b", goal="ui", group=True, status="running"),
        Node(id="b1", goal="show dry-run plans without calling a builder", parent="b", depends_on=["a"],
             status="running", calls=0, lane="claude", model="claude-sonnet-5-5"),
        Node(id="b2", goal="document it", parent="b", status="waiting"),
        Node(id="c", goal="needs a decision", status="needs_you"),
        Node(id="d", goal="skipped because a failed", status="skipped"),
    ]
    t.budget.spent_usd, t.budget.calls = 0.41, 3
    return t


@pytest.mark.parametrize("width", [80, 120])
def test_every_line_fits_and_every_state_is_a_word_without_colour(tmp_path, width):
    t = sample(tmp_path)
    lines = V.render(t, width=width, ascii=True, frame=2, now=time.time())
    assert all(_vis_len(x) < width for x in lines), [x for x in lines if _vis_len(x) >= width]
    text = "\n".join(lines)
    assert "\x1b" not in text  # no colour asked, none given
    for word in ("failed", "done", "running", "waiting", "needs you", "skipped"):
        assert word in text
    assert all(ord(c) < 128 for c in text), "ascii mode keeps to ASCII, for a C locale or an old SSH client"
    assert lines[0].startswith(" - tree " + t.id)  # frame 2 of the ASCII spinner
    assert "running steps 1/5" in lines[0] and "$0.41 of $2.00" in lines[0]
    assert lines[-1].strip().startswith("up/down move")


def test_quota_lanes_show_tokens_and_paid_lanes_show_dollars(tmp_path):
    t = sample(tmp_path)
    rows = {r.split()[3] if r.startswith(" ") else "": r for r in V.render(t, width=120, ascii=True)}
    root = next(r for r in V.render(t, width=120, ascii=True) if " root " in r)
    a = next(r for r in V.render(t, width=120, ascii=True) if " a    " in r)
    assert root.rstrip().endswith("41k") and "$" not in root
    assert a.rstrip().endswith("$0.04")
    assert rows  # rendered


def test_group_children_are_indented_under_their_group(tmp_path):
    lines = V.render(sample(tmp_path), width=120, ascii=True)
    b = next(i for i, x in enumerate(lines) if " b    " in x)
    assert "b1" in lines[b + 1] and "b2" in lines[b + 2]
    assert lines[b + 1].index("b1") > lines[b].index(" b ") + 1


def test_enter_opens_result_changes_check_and_error_lines_under_the_row(tmp_path):
    t = sample(tmp_path)
    vs = V.ViewState(selected="root", expanded={"root", "a"})
    text = "\n".join(V.render(t, vs, width=100, ascii=True))
    assert "check: pytest -q" in text and "FAILED tests/test_trim.py::test_empty" in text
    assert "changed: rat/tree.py  (1 file, +12 -2)" in text and "result: flag parsed" in text
    assert "check: pytest -q tests/test_tree.py" in text


def test_a_step_without_a_check_shows_the_reason(tmp_path):
    t = sample(tmp_path)
    t.nodes[3].no_check = "only text changes"
    text = "\n".join(V.render(t, V.ViewState(selected="b2", expanded={"b2", "c"}), width=100, ascii=True))
    assert "check: (none: only text changes)" in text and "check: (none: the result is unverified)" in text


def test_the_after_row_lists_dependencies_then_order_edges_once_each(tmp_path):
    t = sample(tmp_path)
    b1 = next(n for n in t.nodes if n.id == "b1")
    b1.after = ["c", "a"]  # "a" is already a dependency
    lines = V.render(t, V.ViewState(selected="b1", expanded={"b1"}), width=80, ascii=True)
    assert [x.strip() for x in lines if "after:" in x] == ["after: a, c"]
    b1.depends_on, b1.after = [], [f"a-long-step-id-number-{i}" for i in range(6)]
    lines = V.render(t, V.ViewState(selected="b1", expanded={"b1"}), width=80, ascii=True)
    assert any("after: a-long-step-id-number-0" in x for x in lines) and all(_vis_len(x) < 80 for x in lines)


def test_long_trees_scroll_to_keep_the_selected_row_in_sight(tmp_path):
    t = sample(tmp_path)
    t.nodes = [Node(id=f"n{i}", goal=f"step {i}") for i in range(40)]
    vs = V.ViewState(selected="n30")
    lines = V.render(t, vs, width=80, height=15, ascii=True)
    assert len(lines) <= 15
    assert any("n30" in x for x in lines) and any("more above" in x for x in lines)


def test_colour_mode_paints_but_keeps_the_same_words(tmp_path, monkeypatch):
    from rat import style as S

    monkeypatch.setattr(S, "C_OK", "\x1b[32m")
    t = sample(tmp_path)
    plain = V.render(t, width=100, ascii=True)
    color = V.render(t, width=100, ascii=True, color=True)
    strip = [__import__("re").sub(r"\x1b\[[0-9;]*m", "", x) for x in color]
    assert strip == plain


def test_footer_says_what_the_keys_do_in_each_state(tmp_path):
    t = sample(tmp_path)
    vs = V.ViewState()
    assert "x cancel" in V.footer(t, vs, None) and "q hide" in V.footer(t, vs, None)
    assert V.footer(t, vs, ("budget", "q")).startswith("a double the cap · x stop")
    assert V.footer(t, vs, ("quota", "q")).startswith("a run past the quota floor · x pause")
    assert V.footer(t, vs, ("stuck", "q")).startswith("a try again · x stop ·")
    t.status = "paused"
    assert V.footer(t, vs, None).startswith("r retry")
    vs.armed_cancel = True
    assert V.footer(t, vs, None).startswith("x again cancels")
    for ask in (None, ("budget", "q"), ("stuck", "q")):
        assert len(V.footer(t, V.ViewState(), ask)) < 78


def test_the_stuck_question_and_a_repair_row_fit_80_columns(tmp_path):
    t = sample(tmp_path, status="needs_you", phase="end")
    ask = ("stuck", "c, d could not be finished: " + "Error: a long line " * 9 + ". Try them again?")
    lines = V.render(t, width=80, ascii=True, ask=ask)
    assert all(_vis_len(x) < 80 for x in lines)
    c = next(i for i, x in enumerate(lines) if "needs you c" in x)
    assert lines[c + 1].strip().startswith("? c, d could not be finished: Error:")
    shown = " ".join(x.strip() for x in lines[c + 1:])
    assert " ".join(ask[1].split()) in shown  # whole, over as many rows as it takes
    assert lines[-1].strip() == "a try again - x stop - up/down move - enter details"

    t = sample(tmp_path, phase="root_check")
    t.nodes.append(Node(id="fix1", goal="make the project check pass: pytest -q", status="running", repair=True,
                        no_check="the project check runs again after it", error_lines=["FAILED tests/x.py::t"]))
    lines = V.render(t, V.ViewState(selected="fix1", expanded={"fix1"}), width=80, ascii=True)
    assert all(_vis_len(x) < 80 for x in lines) and "final check" in lines[0]
    row = next(i for i, x in enumerate(lines) if "fix1" in x)
    assert "running   fix1 make the project check pass" in lines[row]
    assert lines[row + 1].strip() == "check: (none: the project check runs again after it)"
    assert V.title(t).split(" · ")[0].endswith("1/5")  # a repair is not one of the planned steps


@pytest.mark.parametrize("width", [40, 80, 120])
def test_a_question_of_wide_characters_is_whole_and_fits(tmp_path, width):
    t = sample(tmp_path, status="needs_you", phase="end")
    error = "錯誤" * 30
    lines = V.render(t, width=width, ask=("stuck", f"c could not be finished: {error}. Try them again?"))
    assert all(_vis_len(x) < width for x in lines)
    joined = "".join("".join(lines).split())
    assert f"finished:{error}.Trythemagain?" in joined


def test_ended_trees_show_their_reason_and_title(tmp_path):
    t = sample(tmp_path, status="paused")
    t.reason = "claude quota is under the 15% floor (7d 9% left)"
    lines = V.render(t, width=80, ascii=True)
    assert "paused for quota" in lines[0] and any("15% floor" in x for x in lines)
    assert V.title(t).startswith("paused for quota · $0.41")
    t.status = "needs_you"
    assert V.title(t).startswith("? needs you")


# ── keys and the worker ─────────────────────────────────────────────────────

class Sess:
    def __init__(self, tree, running=True, ask=None):
        self.tree, self._running, self.ask_now = tree, running, ask
        self.cancel = threading.Event()
        self.answers = []

    @property
    def running(self):
        return self._running

    def answer(self, yes):
        self.answers.append(yes)


def test_arrows_move_enter_toggles_and_x_needs_a_second_press(tmp_path):
    s = Sess(sample(tmp_path))
    vs = V.ViewState()
    V.handle_key("down", s, vs)
    assert vs.selected == "a"
    V.handle_key("up", s, vs)
    V.handle_key("up", s, vs)
    assert vs.selected == "d"  # wraps
    V.handle_key("enter", s, vs)
    assert "d" in vs.expanded
    V.handle_key("enter", s, vs)
    assert "d" not in vs.expanded
    V.handle_key("x", s, vs)
    assert vs.armed_cancel and not s.cancel.is_set()
    V.handle_key("j", s, vs)
    assert not s.cancel.is_set() and vs.note == "kept running"
    V.handle_key("x", s, vs)
    V.handle_key("x", s, vs)
    assert s.cancel.is_set()


def test_a_approves_and_x_declines_a_pending_question(tmp_path):
    s = Sess(sample(tmp_path), ask=("budget", "dollar cap reached"))
    vs = V.ViewState()
    V.handle_key("a", s, vs)
    V.handle_key("x", s, vs)
    assert s.answers == [True, False] and not vs.armed_cancel


def test_r_retries_only_a_tree_that_ended_without_finishing_and_q_closes(tmp_path):
    t = sample(tmp_path)
    assert V.handle_key("r", Sess(t), V.ViewState()) == ""
    t.status = "failed"
    assert V.handle_key("r", Sess(t, running=False), V.ViewState()) == "retry"
    t.status = "done"
    assert V.handle_key("r", Sess(t, running=False), V.ViewState()) == ""
    assert V.handle_key("q", Sess(t), V.ViewState()) == "close"


def test_session_runs_the_tree_on_a_thread_and_waits_for_an_answer(tmp_path):
    state = tmp_path / "state"
    fake_calls = []

    def start(on_event, cancel_event, ask):
        from tests.test_tree import Fake

        from tests.test_tree import leaf, plan

        fake = Fake(planner=[plan(leaf("a"))], checks={"pytest -q": [False, True]}, cost=0.30)
        hooks = fake.hooks()
        hooks.ask = ask
        fake_calls.append(fake)
        t = new_tree("fix", tmp_path, "pytest -q", max_usd=0.25)
        return T.TreeRun(t, hooks, state, on_event=on_event, cancel_event=cancel_event).run()

    sess = V.TreeSession(start, state).run()
    for _ in range(100):
        if sess.ask_now:
            break
        time.sleep(0.02)
    assert sess.ask_now and sess.ask_now[0] == "budget"
    assert sess.tree is not None and sess.tree.status == "needs_you"
    V.keep("chat", sess)
    assert "needs you" in V.dock_alert("chat")
    asked = 0
    deadline = time.time() + 5
    while sess.running and time.time() < deadline:  # $0.30 a call: the cap doubles twice ($0.50, then $1.00)
        if (q := sess.ask_now) is not None:
            asked += 1
            sess.answer(True)
            while sess.ask_now is q and time.time() < deadline:  # the next question may follow at once
                time.sleep(0.01)
        time.sleep(0.01)
    assert sess.error is None and sess.result is not None, (sess.error, sess.running)
    assert sess.result.status == "done", sess.result.reason
    assert asked == 2 and sess.result.budget.max_usd == 1.0
    assert V.dock_alert("chat") == f"tree {sess.tree.id} done · /tree to see it"
    sess.seen = True
    assert V.dock_alert("chat") == ""


def test_cancel_while_waiting_for_an_answer_ends_the_question(tmp_path):
    state = tmp_path / "state"

    def start(on_event, cancel_event, ask):
        from tests.test_tree import Fake

        from tests.test_tree import leaf, plan

        hooks = Fake(planner=[plan(leaf("a"))], checks={"pytest -q": [False]}, cost=0.30).hooks()
        hooks.ask = ask
        t = new_tree("fix", tmp_path, "pytest -q", max_usd=0.25)
        return T.TreeRun(t, hooks, state, on_event=on_event, cancel_event=cancel_event).run()

    sess = V.TreeSession(start, state).run()
    for _ in range(100):
        if sess.ask_now:
            break
        time.sleep(0.02)
    sess.cancel.set()
    sess.thread.join(5)
    assert sess.result.status == "cancelled" and sess.ask_now is None


# ── the live view, driven by keys ───────────────────────────────────────────

def _drive(sess, script):
    """Run `live_view` with a pipe for a keyboard; `script(inp)` types into it from a thread."""
    import asyncio

    from prompt_toolkit.application import create_app_session
    from prompt_toolkit.input import create_pipe_input
    from prompt_toolkit.output import DummyOutput

    async def go():
        with create_pipe_input() as inp, create_app_session(input=inp, output=DummyOutput()):
            th = threading.Thread(target=script, args=(inp,), daemon=True)
            th.start()
            return await asyncio.wait_for(V.live_view(sess), 10)

    return asyncio.run(go())


def _budget_tree(tmp_path, checks=(False, True)):
    from tests.test_tree import Fake, leaf, plan

    state = tmp_path / "state"

    def start(on_event, cancel_event, ask):
        hooks = Fake(planner=[plan(leaf("a"))], checks={"pytest -q": list(checks)}, cost=0.30).hooks()
        hooks.ask = ask
        t = new_tree("fix", tmp_path, "pytest -q", max_usd=0.25)
        return T.TreeRun(t, hooks, state, on_event=on_event, cancel_event=cancel_event).run()

    return V.TreeSession(start, state).run()


def _when(cond, timeout=5.0):
    end = time.time() + timeout
    while not cond() and time.time() < end:
        time.sleep(0.01)
    return cond()


def test_live_view_a_approves_each_question_and_closes_when_the_tree_is_done(tmp_path):
    sess = _budget_tree(tmp_path)

    def keys(inp):
        seen = None
        while sess.running:
            q = sess.ask_now
            if q is not None and q is not seen:
                seen = q
                inp.send_text("a")
            time.sleep(0.01)

    assert _drive(sess, keys) == "done"
    assert sess.result.status == "done" and sess.result.budget.max_usd == 1.0


def test_live_view_q_hides_a_running_tree_and_x_x_cancels_it(tmp_path):
    sess = _budget_tree(tmp_path)
    assert _drive(sess, lambda inp: (_when(lambda: sess.ask_now is not None), inp.send_text("q"))) == "hidden"
    assert sess.running and sess.ask_now is not None  # still waiting for the user, in the background

    def decline(inp):
        inp.send_text("x")  # declines the question: the cap stops the tree, and the view stays to show it
        _when(lambda: not sess.running)
        time.sleep(0.3)
        inp.send_text("q")
    assert _drive(sess, decline) == "closed"
    assert sess.result.status == "stopped"


def test_live_view_x_twice_cancels_a_running_tree(tmp_path):
    from tests.test_tree import Fake

    gate = threading.Event()
    state = tmp_path / "state"

    class Slow(Fake):
        def call(self, prompt, role, mode, meta):
            gate.wait(5)
            return super().call(prompt, role, mode, meta)

    def start(on_event, cancel_event, ask):
        t = new_tree("fix", tmp_path, "pytest -q")
        return T.TreeRun(t, Slow(checks={"pytest -q": [False]}).hooks(), state, on_event=on_event,
                         cancel_event=cancel_event).run()

    sess = V.TreeSession(start, state).run()

    def keys(inp):
        _when(lambda: sess.tree is not None)
        inp.send_text("x")
        time.sleep(0.2)
        assert not sess.cancel.is_set()  # one x only asks
        inp.send_text("x")
        _when(sess.cancel.is_set)
        gate.set()
        _when(lambda: not sess.running)
        time.sleep(0.3)
        inp.send_text("q")
    assert _drive(sess, keys) == "closed"
    assert sess.result.status == "cancelled"


def test_live_view_r_retries_a_stopped_tree(tmp_path):
    sess = _budget_tree(tmp_path)
    assert _when(lambda: sess.ask_now is not None)
    sess.answer(False)
    assert _when(lambda: not sess.running) and sess.result.status == "stopped"
    assert _drive(sess, lambda inp: inp.send_text("r")) == "retry"


def test_tree_command_refuses_a_second_tree_and_an_unknown_resume_and_lists_when_bare(tmp_path, capsys):
    import asyncio
    from types import SimpleNamespace

    from rat.commands.cmd_session import _cmd_tree_live
    from rat.session import session_key

    ctx = SimpleNamespace(cwd=tmp_path, chat_id="c1", engine=SimpleNamespace(cfg=SimpleNamespace(state_dir=tmp_path)),
                          runtime=None, sessions=None)
    asyncio.run(_cmd_tree_live("/tree resume nope", ctx))
    assert "no saved tree 'nope'" in capsys.readouterr().out
    asyncio.run(_cmd_tree_live("/tree", ctx))  # nothing to show: the list, empty
    assert capsys.readouterr().out == ""
    running = SimpleNamespace(running=True, tree=SimpleNamespace(id="abc"))
    V.keep(session_key(tmp_path, "c1"), running)
    asyncio.run(_cmd_tree_live("/tree do more", ctx))
    assert "tree abc is still running in this chat" in capsys.readouterr().out


def test_banners_when_away_for_needs_you_and_the_end_with_its_duration(tmp_path, monkeypatch):
    from rat import notify

    sent = []
    monkeypatch.setattr(notify, "notify_away",
                        lambda state, ev, title, body, duration=None: sent.append((ev, title, body, duration)))
    sess = V.TreeSession(lambda **kw: None, tmp_path, notify_state=object())
    sess._notify({"kind": "needs_you", "detail": "dollar cap reached ($0.30 of $0.25). Double the cap and go on?"})
    sess._notify({"kind": "node_end", "detail": "x"})
    sess._notify({"kind": "tree_end", "tree_status": "unverified", "detail": "no check command"})
    sess._notify({"kind": "tree_end", "tree_status": "paused", "detail": "claude quota is under the 15% floor"})
    assert [(e, t) for e, t, _, _ in sent] == [("needs_you", "RAT tree needs you"), ("done", "RAT tree unverified"),
                                              ("failed", "RAT tree paused")]
    assert sent[0][3] is None and sent[1][3] is not None  # a question always; an ending only after a long tree


def test_tab_title_counts_steps_while_running(tmp_path):
    t = sample(tmp_path)
    assert V.title(t, frame=0) == "⠋ 1/5 · $0.41 · rat tree"
