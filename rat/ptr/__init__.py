"""Pointers and a per-project content-addressed store (experimental, behind RAT_PTR). See ARCHITECTURE.md."""
from rat.ptr.api import REGISTRY, ToolSpec, call_tool, context_from_env, register, tool_schemas
from rat.ptr.cards import Card, card_for, render_card
from rat.ptr.errors import PtrError
from rat.ptr.objects import ObjectStore, store_root
from rat.ptr.pointer import Pointer, format_pointer, parse_pointer
from rat.ptr.resolve import Resolved, resolve
from rat.ptr.tools import ToolContext, ToolResult, ask, deref, diff, grep, peek, put, set_ref

__all__ = ["REGISTRY", "Card", "ObjectStore", "Pointer", "PtrError", "Resolved", "ToolContext", "ToolResult",
           "ToolSpec", "ask", "call_tool", "card_for", "context_from_env", "deref", "diff", "format_pointer", "grep",
           "parse_pointer", "peek", "put", "register", "render_card", "resolve", "set_ref", "store_root",
           "tool_schemas"]
