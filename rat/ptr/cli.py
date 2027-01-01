"""The CLI adapter: `python -m rat.ptr <verb>` and `rat ptr <verb>`. Verbs come from rat.ptr.api.REGISTRY (set_ref
is spelled set-ref), plus the admin verbs card, ref, summary and gc. Text by default, --json prints the ToolResult.
Exit codes: 0 ok, 1 usage, 2 a pointer error."""
from __future__ import annotations

import argparse
import json
import sys

from rat.ptr import api, tools


class _Parser(argparse.ArgumentParser):
    def error(self, message: str):  # usage errors exit 1; 2 is a pointer error
        self.print_usage(sys.stderr)
        print(f"{self.prog}: error: {message}", file=sys.stderr)
        raise SystemExit(1)


def _cloud_asker(model: str, prompt: str) -> str:
    """The cheapest cloud lane, the way rat.repo_graph.ask_cheap calls it. Built on demand, only with
    RAT_PTR_ASK_CLOUD=1 and no local model ready (rat.engine loads every adapter)."""
    from rat.config import load_config
    from rat.engine import WakeupEngine
    from rat.repo_graph import ask_cheap

    return ask_cheap(WakeupEngine(load_config()))(prompt)


def _add_param(sp: argparse.ArgumentParser, name: str, schema: dict, required: bool) -> None:
    kw: dict = {"dest": name, "help": schema.get("description")}
    if schema.get("type") == "boolean":
        kw["action"] = "store_true"
    elif schema.get("type") == "integer":
        kw["type"] = int
    elif schema.get("type") == "array":
        kw["action"] = "append"
    if "enum" in schema:
        kw["choices"] = schema["enum"]
    if required and "x-flags" not in schema:
        kw.pop("dest")
        sp.add_argument(name, **kw)
    elif schema.get("x-positional"):
        kw.pop("dest")
        sp.add_argument(name, nargs="?", **kw)
    else:
        flags = schema.get("x-flags") or ["--" + name.replace("_", "-")]
        sp.add_argument(*flags, required=required and kw.get("action") != "store_true", **kw)


def build_parser() -> argparse.ArgumentParser:
    common = _Parser(add_help=False)
    common.add_argument("--json", action="store_true", help="print the result as JSON")
    common.add_argument("--workdir", default=None, help="folder repo pointers resolve in (default: here)")
    p = _Parser(prog="python -m rat.ptr", description="Pointers and the project's content-addressed store.")
    sub = p.add_subparsers(dest="verb", metavar="<verb>", parser_class=_Parser)
    sub.required = True
    for spec in api.REGISTRY.values():
        sp = sub.add_parser(spec.name.replace("_", "-"), help=spec.description, description=spec.description,
                            parents=[common])
        required = spec.params.get("required", [])
        for name, schema in spec.params.get("properties", {}).items():
            if name != spec.stdin:
                _add_param(sp, name, schema, name in required)
    sp = sub.add_parser("card", help="Print a pointer's card.", parents=[common])
    sp.add_argument("ptr")
    sp = sub.add_parser("summary", help="Ask the fixed summary question; the answer becomes the card summary.",
                        parents=[common])
    sp.add_argument("ptr")
    sp.add_argument("--model", default=None)
    sp = sub.add_parser("ref", help="Print a ref's card, and with --log its history.", parents=[common])
    sp.add_argument("name")
    sp.add_argument("--log", action="store_true")
    sp = sub.add_parser("tree", help="Show a /tree run's reports as a tree: kind, tokens, age, status, summary.",
                        parents=[common])
    sp.add_argument("tree_id")
    sp = sub.add_parser("gc", help="Delete objects nothing refers to (refs, pins, recent use) and trim the derived cache.",
                        parents=[common])
    sp.add_argument("--dry-run", action="store_true", help="report what would go; delete nothing")
    sp.add_argument("--grace-days", type=float, default=None, help="keep anything used this recently (default 14)")
    return p


def _gc(args: argparse.Namespace, ctx: tools.ToolContext) -> tools.ToolResult:
    from dataclasses import asdict

    from rat.ptr.gc import gc

    try:
        report = gc(ctx.store, grace_days=args.grace_days, dry_run=args.dry_run)
    except tools.PtrError as exc:
        return tools.failure(exc)
    verb = "would sweep" if args.dry_run else "swept"
    text = (f"{verb} {report.swept:,} objects ({report.swept_bytes:,} bytes); kept {report.marked:,} "
            f"({report.kept_by_grace:,} only for being recent); evicted {report.derived_evicted:,} derived entries")
    return tools.ToolResult(True, text, detail=asdict(report))


def _run(args: argparse.Namespace, ctx: tools.ToolContext) -> tools.ToolResult:
    if args.verb == "card":
        return tools.card(ctx, args.ptr)
    if args.verb == "summary":
        return tools.summary(ctx, args.ptr, args.model)
    if args.verb == "ref":
        return tools.ref_show(ctx, args.name, args.log)
    if args.verb == "gc":
        return _gc(args, ctx)
    if args.verb == "tree":
        from rat.ptr.view import report_tree

        return tools.ToolResult(True, "\n".join(report_tree(ctx.workdir, args.tree_id)))
    spec = api.REGISTRY[args.verb.replace("-", "_")]
    values = {k: getattr(args, k) for k in spec.params.get("properties", {}) if getattr(args, k, None) is not None}
    if spec.stdin:
        values[spec.stdin] = sys.stdin.buffer.read().decode("utf-8", "surrogateescape")
    return api.call_tool(spec.name, values, ctx)


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(sys.argv[1:] if argv is None else argv)
    try:
        ctx = api.context_from_env(args.workdir, cloud_asker=_cloud_asker)
    except tools.PtrError as exc:
        result = tools.failure(exc)
    else:
        try:
            result = _run(args, ctx)
        finally:
            ctx.store.close()
    if args.json:
        out = result.to_dict() if result.ok else {"ok": False, "error": result.detail.get("error"), **result.to_dict()}
        print(json.dumps(out, ensure_ascii=False))
    elif result.ok:
        print(result.text)
    else:
        print(result.text, file=sys.stderr)
    return 0 if result.ok else 2 if "code" in result.detail else 1
