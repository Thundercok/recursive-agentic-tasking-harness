"""The transport-neutral tool registry. Every adapter (the CLI in rat.ptr.cli, the Ollama tools in rat.tool_loop, an MCP
server later) is generated from REGISTRY; nothing here prints, reads stdin or exits.

A ToolSpec's params is a JSON schema (type object). Keys starting with "x-" are hints for the CLI adapter only
("x-flags": option spellings, "x-positional": an optional positional) and are dropped from the model-facing schemas.
"""
from __future__ import annotations

from dataclasses import dataclass, replace
from pathlib import Path
from typing import Callable

from rat.ptr import session, settings, tools
from rat.ptr.errors import PtrError
from rat.ptr.hashing import KINDS
from rat.ptr.objects import ObjectStore, default_workdir
from rat.ptr.tools import Asker, ToolContext, ToolResult

_PTR = {"type": "string", "description": "a pointer such as ptr://blob/sha256:9f2c1a0b3d4e#L10-40"}


@dataclass(frozen=True)
class ToolSpec:
    name: str                                  # "deref", "peek", ...
    description: str                           # one fixed sentence, shown to models
    params: dict                               # JSON schema (type: object)
    read_only: bool
    handler: Callable[[ToolContext, dict], ToolResult]
    local_model: bool = True                   # offered to the Ollama lane (put and set_ref are not, in Phase 1)
    stdin: str | None = None                   # the param the CLI reads from stdin


def _obj(props: dict, required: list[str]) -> dict:
    return {"type": "object", "properties": props, "required": required, "additionalProperties": False}


def _int(desc: str, flags: list[str] | None = None) -> dict:
    return {"type": "integer", "minimum": 0, "description": desc, **({"x-flags": flags} if flags else {})}


def _flag(desc: str, flags: list[str]) -> dict:
    return {"type": "boolean", "description": desc, "x-flags": flags}


REGISTRY: dict[str, ToolSpec] = {}


def register(spec: ToolSpec) -> None:
    """Add or replace a tool; every adapter picks it up."""
    REGISTRY[spec.name] = spec


for _spec in (
    ToolSpec("deref", "Read what a pointer holds, up to max_tokens, with a cursor for the rest.",
             _obj({"ptr": _PTR, "max_tokens": _int("token budget (default 4000)"),
                   "cursor": {"type": "string", "description": "the cursor a previous deref returned"}}, ["ptr"]),
             True, lambda ctx, a: tools.deref(ctx, **a)),
    ToolSpec("peek", "Show a pointer's card and its first and last lines.",
             _obj({"ptr": _PTR, "head": _int("first lines (default 20)"), "tail": _int("last lines (default 10)")},
                  ["ptr"]),
             True, lambda ctx, a: tools.peek(ctx, **a)),
    ToolSpec("grep", "Find lines matching a pattern in a pointer (a tree is searched recursively).",
             _obj({"ptr": _PTR, "pattern": {"type": "string", "description": "substring (regex with regex=true)"},
                   "regex": _flag("treat the pattern as a regular expression", ["-E", "--regex"]),
                   "ignore_case": _flag("ignore case", ["-i", "--ignore-case"]),
                   "max_hits": _int("most hits to show (default 50)", ["--max"]),
                   "context": _int("lines of context around a hit (default 0)", ["-C", "--context"])},
                  ["ptr", "pattern"]),
             True, lambda ctx, a: tools.grep(ctx, **a)),
    ToolSpec("ask", "Ask a cheap local model a question about what a pointer holds; answers are cached.",
             _obj({"ptr": _PTR, "question": {"type": "string", "description": "the question"},
                   "model": {"type": "string", "description": "model (default: the local summary model)"}},
                  ["ptr", "question"]),
             False, lambda ctx, a: tools.ask(ctx, **a)),
    ToolSpec("diff", "Diff two pointers, or with changed=true say whether a pinned pointer is still fresh.",
             _obj({"a": _PTR, "b": {**_PTR, "x-positional": True},
                   "changed": _flag("compare one pinned pointer with now", ["--changed"])}, ["a"]),
             False, lambda ctx, a: tools.diff(ctx, **a)),
    ToolSpec("put", "Store content and get back its pointer card; optionally move a ref to it.",
             _obj({"data": {"type": "string", "description": "the content"},
                   "kind": {"type": "string", "enum": list(KINDS), "x-flags": ["--kind"]},
                   "title": {"type": "string", "description": "one-line summary shown on the card"},
                   "taint": {"type": "string", "description": "untrusted, for content from outside"},
                   "ref": {"type": "string", "description": "ref to point at the new object"},
                   "expected_old": {"type": "string", "description": "the ref's current oid, or - for a new ref"}},
                  ["data", "kind"]),
             False, lambda ctx, a: tools.put(ctx, **a), local_model=False, stdin="data"),
    ToolSpec("set_ref", "Move a ref to an object if it still points where you expect (compare-and-set).",
             _obj({"name": {"type": "string", "description": "ref name, e.g. tree/ab12/leaf-3/result"},
                   "new": {"type": "string", "description": "oid or pointer to point it at"},
                   "expected_old": {"type": "string", "description": "the ref's current oid, or - for a new ref",
                                    "x-flags": ["--expected-old"]}},
                  ["name", "new", "expected_old"]),
             False, lambda ctx, a: tools.set_ref(ctx, **a), local_model=False),
    ToolSpec("report", "Inside a child session: hand in your result as a short summary and pointers to what you made.",
             _obj({"summary": {"type": "string", "description": "what you did and found, at most 150 words",
                               "x-flags": ["--summary"]},
                   "output": {"type": "array", "items": {"type": "string"}, "x-flags": ["--output"],
                              "description": "pointers to what you made, each optionally ending in =<kind>"},
                   "status": {"type": "string", "enum": ["done", "partial", "failed"], "x-flags": ["--status"]}},
                  ["summary"]),
             False, lambda ctx, a: session.report(ctx, **a)),
):
    register(_spec)


def _model_schema(schema: object) -> object:
    if isinstance(schema, dict):
        return {k: _model_schema(v) for k, v in schema.items() if not k.startswith("x-")}
    return schema


def tool_schemas(prefix: str = "", read_only: bool | None = None, local_model: bool | None = None) -> list[dict]:
    """OpenAI/Ollama function-tool definitions, in registry order, fixed bytes for a fixed registry."""
    return [{"type": "function", "function": {"name": prefix + s.name, "description": s.description,
                                              "parameters": _model_schema(s.params)}}
            for s in REGISTRY.values()
            if (read_only is None or s.read_only == read_only) and (local_model is None or s.local_model == local_model)]


def call_tool(name: str, args: dict, ctx: ToolContext) -> ToolResult:
    """Validate `args` against the tool's schema and run it. Every failure is a ToolResult with ok=False."""
    spec = REGISTRY.get(name)
    if spec is None:
        return tools.failure(PtrError("BAD_INPUT", f"no tool {name}; tools: {', '.join(REGISTRY)}"))
    import jsonschema

    try:
        jsonschema.validate(args, _model_schema(spec.params))
    except jsonschema.ValidationError as exc:
        return tools.failure(PtrError("BAD_INPUT", f"{name}: {exc.message}"))
    s = ctx.session
    if s is not None and name in session.CHARGED and (refused := session.over_budget(ctx.store, s)) is not None:
        return tools.failure(refused)
    try:
        result = spec.handler(ctx, dict(args))
    except PtrError as exc:
        return tools.failure(exc)
    if s is not None and result.ok:
        session.log_reads(ctx.store, s, name, result)
    return result


def context_from_env(workdir: Path | None = None, *, asker: Asker | None = None,
                     cloud_asker: Asker | None = None) -> ToolContext:
    """A context from RAT_PTR_WORKDIR, RAT_PTR_AGENT and RAT_PTR_WRITE_NS, or a child session (rat.ptr.session). asker None means local Ollama; the
    cloud asker is supplied by the adapter and used only with RAT_PTR_ASK_CLOUD=1."""
    wd = Path(workdir) if workdir else default_workdir()
    ctx = ToolContext(wd, ObjectStore.for_workdir(wd), agent=settings.agent_name(),
                      write_ns=settings.write_namespaces(), asker=asker, cloud_asker=cloud_asker)
    s = session.current_session(wd, ctx.store)  # a child's folder or RAT_PTR_NS: its namespace, read log and budget
    return ctx if s is None else replace(ctx, agent=s.agent, write_ns=s.write_ns, session=s)
