"""The transport-neutral registry and the adapters generated from it (rat.ptr.api)."""
from __future__ import annotations

import jsonschema
import pytest

from rat.ptr import api, cli, tools
from rat.ptr.objects import ObjectStore
from rat.ptr.tools import ToolContext, ToolResult


@pytest.fixture
def ctx(tmp_path):
    store = ObjectStore(tmp_path / "store")
    yield ToolContext(tmp_path, store)
    store.close()


def test_registry_has_the_eight_tools_with_valid_schemas():
    assert list(api.REGISTRY) == ["deref", "peek", "grep", "ask", "diff", "put", "set_ref", "report"]
    for spec in api.REGISTRY.values():
        jsonschema.Draft202012Validator.check_schema(spec.params)
        assert spec.params["type"] == "object" and spec.description.endswith(".")
    assert {s.name for s in api.REGISTRY.values() if s.read_only} == {"deref", "peek", "grep"}


def test_model_schemas_drop_cli_hints_and_put_is_not_offered_locally():
    names = [t["function"]["name"] for t in api.tool_schemas(prefix="ptr_", local_model=True)]
    assert names == ["ptr_deref", "ptr_peek", "ptr_grep", "ptr_ask", "ptr_diff", "ptr_report"]
    assert "x-flags" not in repr(api.tool_schemas()) and "x-positional" not in repr(api.tool_schemas())


def test_cli_verbs_and_ollama_tools_are_generated_from_the_registry(ctx, monkeypatch):
    monkeypatch.setattr(api, "REGISTRY", dict(api.REGISTRY))
    api.register(api.ToolSpec("echo_back", "Echo a word.", {
        "type": "object", "properties": {"word": {"type": "string"}}, "required": ["word"],
        "additionalProperties": False}, True, lambda c, a: ToolResult(True, a["word"])))
    assert "echo_back" in [t["function"]["name"] for t in api.tool_schemas()]
    args = cli.build_parser().parse_args(["echo-back", "hi"])
    assert args.verb == "echo-back" and args.word == "hi"
    assert api.call_tool("echo_back", {"word": "hi"}, ctx).text == "hi"


def test_call_tool_validates_args(ctx):
    res = api.call_tool("deref", {"ptr": "x", "bogus": 1}, ctx)
    assert not res.ok and res.detail["code"] == "BAD_INPUT"
    res = api.call_tool("nope", {}, ctx)
    assert not res.ok and res.detail["code"] == "BAD_INPUT"
    res = api.call_tool("deref", {"ptr": "ptr://agent/x"}, ctx)
    assert not res.ok and res.detail["code"] == "BAD_PTR"


def test_ask_cloud_is_off_by_default(ctx, monkeypatch):
    from rat import local_models

    monkeypatch.setattr(local_models, "model_ready", lambda m: (False, "no daemon"))
    cloud_calls = []

    def cloud(model, prompt):
        cloud_calls.append(model)
        return "cloud answer"

    c = ToolContext(ctx.workdir, ctx.store, cloud_asker=cloud, cloud_model="agy-cheap")
    oid = ctx.store.put_blob("content\n", "text")
    monkeypatch.delenv("RAT_PTR_ASK_CLOUD", raising=False)
    res = api.call_tool("ask", {"ptr": f"ptr://blob/{oid}", "question": "q", "model": "local-m"}, c)
    assert res.detail["code"] == "NO_MODEL" and cloud_calls == []
    monkeypatch.setenv("RAT_PTR_ASK_CLOUD", "1")
    res = api.call_tool("ask", {"ptr": f"ptr://blob/{oid}", "question": "q", "model": "local-m"}, c)
    assert res.ok and cloud_calls == ["agy-cheap"] and res.detail["model"] == "agy-cheap"
    params = {"q_sha": __import__("hashlib").sha256(b"q").hexdigest()}
    assert ctx.store.derived_get("ask", 1, "agy-cheap", params, [oid]) == res.oid
    assert ctx.store.derived_get("ask", 1, "local-m", params, [oid]) is None
    again = api.call_tool("ask", {"ptr": f"ptr://blob/{oid}", "question": "q", "model": "local-m"}, c)
    assert again.detail["cached"] and cloud_calls == ["agy-cheap"]


def test_context_from_env(tmp_path, monkeypatch):
    monkeypatch.setenv("RAT_PTR_STORE", str(tmp_path / "s"))
    monkeypatch.setenv("RAT_PTR_AGENT", "tree/t1/leaf-2")
    monkeypatch.setenv("RAT_PTR_WRITE_NS", "tree/t1/, task/x/")
    c = api.context_from_env(tmp_path)
    try:
        assert (c.agent, c.write_ns, c.store.root) == ("tree/t1/leaf-2", ("tree/t1/", "task/x/"), tmp_path / "s")
        assert tools.put(c, "x", "text").text.endswith("· by tree/t1/leaf-2]")
    finally:
        c.store.close()
