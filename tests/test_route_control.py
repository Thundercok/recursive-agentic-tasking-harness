"""/route: set lane, model and effort in one line, and show what is pinned."""
from __future__ import annotations

import re

from rat import route_control as rc

LEVELS = ("low", "medium", "high", "xhigh", "max")
ANSI = re.compile(r"\x1b\[[0-9;]*m")


def _p(*a):
    return rc.parse_route_args(list(a), LEVELS)


def test_lane_only():
    assert _p("claude") == rc.RouteChange(set_lane=True, lane="claude")


def test_auto_unpins_lane_and_model():
    assert _p("auto") == rc.RouteChange(set_lane=True, lane=None, set_model=True, model=None)


def test_lane_model_effort():
    c = _p("claude", "sonnet-5-5", "high")
    assert (c.lane, c.model, c.effort) == ("claude", "sonnet-5-5", "high") and c.set_model


def test_lane_and_effort_without_model():
    c = _p("claude", "high")
    assert c.effort == "high" and not c.set_model


def test_default_clears_model():
    c = _p("claude", "default")
    assert c.set_model and c.model is None


def test_effort_alone_keeps_lane():
    c = _p("high")
    assert not c.set_lane and c.effort == "high"


def test_too_many_args_is_an_error():
    assert isinstance(_p("claude", "m", "high", "extra"), str)


def test_bad_effort_after_model_is_an_error():
    assert "effort" in _p("claude", "m", "turbo")


def test_status_shows_pin_and_auto():
    pinned = ANSI.sub("", rc.format_route_status("claude", "m1", "build", "high", "ladder off"))
    auto = ANSI.sub("", rc.format_route_status(None, None, "build", "high", "ladder off"))
    assert "claude" in pinned and "pinned" in pinned and "m1" in pinned
    assert "auto" in auto and "pinned" not in auto


def test_route_command_sets_and_unpins(tmp_path, capsys):
    from types import SimpleNamespace

    from rat.commands.cmd_routing import _cmd_route
    from rat.session import SessionConfig

    cfgs = {}
    sessions = SimpleNamespace(
        state=SimpleNamespace(), get_config=lambda *_: cfgs.get("c", SessionConfig()),
        set_config=lambda _c, _i, c: cfgs.__setitem__("c", c),
    )
    engine = SimpleNamespace(choose_agent=lambda preferred: SimpleNamespace(agent=preferred), store=None)
    ctx = SimpleNamespace(sessions=sessions, engine=engine, cwd=tmp_path, chat_id="x")
    import rat.models as models

    models_set = []
    orig = models.set_model_effort
    models.set_model_effort = lambda st, a, m, e: models_set.append((a, m, e))
    try:
        _cmd_route("/route claude sonnet-5-5 high", ctx)
        assert cfgs["c"].agent == "claude" and cfgs["c"].model == "sonnet-5-5" and cfgs["c"].effort == "high"
        _cmd_route("/route auto", ctx)
        assert cfgs["c"].agent is None and cfgs["c"].model is None
        _cmd_route("/route claude m turbo", ctx)
        assert cfgs["c"].agent is None  # a bad effort changes nothing
    finally:
        models.set_model_effort = orig
    assert models_set == [("claude", "sonnet-5-5", "high")]
