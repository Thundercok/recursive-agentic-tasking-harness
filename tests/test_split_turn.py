"""/split: a strong lane writes the plan (plan mode), a cheap lane carries it out (build mode)."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.prompting import edit_prompt_from_plan


def _outcome(text: str, code: int = 0):
    return SimpleNamespace(response_text=text, result=SimpleNamespace(exit_code=code))


def _engine(tmp_path, replies):
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    calls: list[dict] = []

    def fake(prompt, workdir, chat_id, state, **kw):
        calls.append({"prompt": prompt, **kw})
        return replies.pop(0)

    eng.execute_chat_turn = fake  # type: ignore[method-assign]
    eng.choose_agent = lambda *a, **kw: None  # type: ignore[method-assign]  # both lanes installed
    return eng, calls


def test_plan_then_edit(tmp_path: Path) -> None:
    eng, calls = _engine(tmp_path, [_outcome("1. add flag\n2. test it"), _outcome("done")])
    out = eng.execute_split("add a --dry flag", tmp_path, "c", None, planner="claude", editor="agy-cheap")
    assert out.response_text == "done"
    assert (calls[0]["pinned_agent"], calls[0]["mode"]) == ("claude", "plan")
    assert calls[0]["prompt"] == "add a --dry flag"
    assert (calls[1]["pinned_agent"], calls[1]["mode"]) == ("agy-cheap", "build")
    assert calls[1]["prompt"] == edit_prompt_from_plan("add a --dry flag", "1. add flag\n2. test it")


def test_failed_or_empty_plan_stops_before_editing(tmp_path: Path) -> None:
    for bad in (_outcome("x", code=1), _outcome("   ")):
        eng, calls = _engine(tmp_path, [bad])
        assert eng.execute_split("task", tmp_path, "c", None, planner="claude", editor="agy-cheap") is bad
        assert len(calls) == 1


def test_edit_prompt_carries_the_whole_plan() -> None:
    plan = "step\n" * 400
    p = edit_prompt_from_plan("task", plan)
    assert plan.strip() in p and "task" in p


def test_split_command_submits_with_both_lanes(tmp_path: Path, monkeypatch) -> None:
    from rich.console import Console

    from rat.commands.dispatch import dispatch_command
    from rat.commands.types import CommandContext
    from rat.runtime import ExecutionManager
    from rat.session import SessionManager
    from rat.ui.events import ShellEventView

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    ctx = CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "c1")
    seen = {}
    monkeypatch.setattr(rt, "submit", lambda cwd, chat, prompt, **kw: seen.update(prompt=prompt, **kw))
    dispatch_command("/split add a --dry flag", ctx)
    assert seen == {"prompt": "add a --dry flag", "split": ("claude", "agy-cheap")}


def test_no_command_falls_through_to_the_agent_when_typed_bare() -> None:
    import rat.commands.dispatch  # noqa: F401  (registers every command)
    from rat.commands import registry

    bare = [c for c in registry._WITH_ARGS if " " not in c and registry.find_handler(c) is None
            and registry.find_async_handler(c) is None]
    assert bare == []
