"""The Web Desk's graph routes (server/ratDiagnosticsGraphRoutes.ts), one function per route.

Each takes the request's JSON payload and prints its JSON answer, as the script it replaced printed it on
stdout; `python -m rat.desk <module>.<function>` runs one (rat/desk/__main__.py).
"""
from __future__ import annotations

__all__ = [
    "repo_graph",
    "repo_graph_file",
    "repo_graph_explain",
    "get_rat_board",
    "get_rat_line",
    "post_rat_projects",
    "get_rat_project_map",
    "get_rat_capability_graph",
    "post_rat_project_map_brief_save",
    "post_rat_project_map_group_save",
]


def get_rat_board(payload: dict) -> None:
    """GET /api/rat/board."""
    import json
    from pathlib import Path
    from rat.board import NO_PROJECT, board, find_project
    from rat.config import load_config
    from rat.store import WorkspaceStore
    inp = payload
    wanted = str(inp.get("project") or "").strip()
    inc_arch = bool(inp.get("archived"))
    if not wanted:
        print(json.dumps({"available": False, "reason": NO_PROJECT, "project": "", "sessions": [], "couplings": []}))
        return
    store = WorkspaceStore(load_config())
    state = store.load_state()
    found = find_project(state, wanted, Path("."), allow_archived_slugs=inc_arch, store=store if inc_arch else None)
    if found is None:
        print(json.dumps({"available": False, "reason": f"RAT has not worked in a project named {wanted!r}.",
                          "project": wanted, "sessions": [], "couplings": []}, ensure_ascii=False))
    else:
        print(json.dumps(board(store, found, state, include_archived=inc_arch), ensure_ascii=False))


def get_rat_line(payload: dict) -> None:
    """GET /api/rat/line."""
    import json
    from pathlib import Path
    from rat.config import load_config
    from rat.line import line_with_boards
    from rat.store import WorkspaceStore
    inp = payload
    store = WorkspaceStore(load_config())
    state = store.load_state()
    print(json.dumps(line_with_boards(store, state, Path("."), archived=bool(inp.get("archived")), boards=int(inp.get("boards") or 0)), ensure_ascii=False))


def post_rat_projects(payload: dict) -> None:
    """POST /api/rat/projects."""
    import json
    from rat.board import add_project
    from rat.config import load_config
    from rat.store import WorkspaceStore
    try:
        out = {"ok": True, "project": add_project(WorkspaceStore(load_config()), payload["path"])}
    except ValueError as exc:
        out = {"ok": False, "error": str(exc)}
    print(json.dumps(out, ensure_ascii=False))


def get_rat_project_map(payload: dict) -> None:
    """GET /api/rat/project-map."""
    import json
    from pathlib import Path
    from rat.board import NO_PROJECT, find_project
    from rat.config import load_config
    from rat.project_map import build_project_map
    from rat.store import WorkspaceStore
    inp = payload
    wanted = str(inp.get("project") or "").strip()
    if not wanted:
        print(json.dumps({"available": False, "reason": NO_PROJECT, "subsystems": []}))
        return
    cfg = load_config()
    store = WorkspaceStore(cfg)
    state = store.load_state()
    found = find_project(state, wanted, Path("."), allow_archived_slugs=True, store=store)
    if found is None or not found.is_dir():
        print(json.dumps({"available": False, "reason": f"Repository not found for {wanted!r}.", "subsystems": []}))
    else:
        print(json.dumps(build_project_map(found, cfg=cfg, store=store, state=state), ensure_ascii=False))


def get_rat_capability_graph(payload: dict) -> None:
    """GET /api/rat/capability-graph."""
    import json
    from pathlib import Path
    from rat.board import NO_PROJECT, find_project
    from rat.config import load_config
    from rat.project_map import build_capability_graph
    from rat.store import WorkspaceStore
    inp = payload
    wanted = str(inp.get("project") or "").strip()
    if not wanted:
        print(json.dumps({"available": False, "reason": NO_PROJECT, "nodes": [], "edges": []}))
        return
    cfg = load_config()
    store = WorkspaceStore(cfg)
    state = store.load_state()
    found = find_project(state, wanted, Path("."), allow_archived_slugs=True, store=store)
    if found is None or not found.is_dir():
        print(json.dumps({"available": False, "reason": f"Repository not found for {wanted!r}.", "nodes": [], "edges": []}))
    else:
        print(json.dumps(build_capability_graph(found, cfg=cfg, store=store, state=state), ensure_ascii=False))


def post_rat_project_map_brief_save(payload: dict) -> None:
    """POST /api/rat/project-map/brief."""
    import json
    from pathlib import Path
    from rat.board import find_project
    from rat.config import load_config
    from rat.project_map import save_cached_brief
    from rat.store import WorkspaceStore
    p = payload
    cfg = load_config()
    store = WorkspaceStore(cfg)
    state = store.load_state()
    found = find_project(state, str(p["project"]), Path("."), allow_archived_slugs=True, store=store)
    if found is None or not found.is_dir():
        print(json.dumps({"ok": False, "error": "Repository not found"}))
    else:
        saved = save_cached_brief(cfg.state_dir, found, str(p["subsystemId"]), str(p["brief"]), str(p.get("head") or ""))
        print(json.dumps({"ok": True, **saved}, ensure_ascii=False))


def post_rat_project_map_group_save(payload: dict) -> None:
    """POST /api/rat/project-map/group."""
    import json
    from pathlib import Path
    from rat.board import find_project
    from rat.config import load_config
    from rat.project_map import save_cached_groups
    from rat.store import WorkspaceStore
    p = payload
    cfg = load_config()
    store = WorkspaceStore(cfg)
    state = store.load_state()
    found = find_project(state, str(p["project"]), Path("."), allow_archived_slugs=True, store=store)
    if found is None or not found.is_dir():
        print(json.dumps({"ok": False, "error": "Repository not found"}))
    else:
        saved = save_cached_groups(cfg.state_dir, found, list(p["groups"]), str(p.get("head") or ""))
        print(json.dumps({"ok": True, **saved}, ensure_ascii=False))


def _repo_graph_root(inp: dict):
    """The project folder `inp["project"]` names, or None after printing why there is none."""
    import json
    from pathlib import Path
    from rat.board import find_project
    from rat.config import load_config
    from rat.store import WorkspaceStore
    store = WorkspaceStore(load_config())
    root = find_project(store.load_state(), inp["project"], Path("."), allow_archived_slugs=True, store=store)
    if root is None or not root.is_dir():
        print(json.dumps({"available": False, "reason": "RAT does not know this folder."}))
        return None, store
    return root, store


def repo_graph(payload: dict) -> None:
    """GET /api/rat/repo-graph: the project map, its parts and files."""
    import json
    from rat import repo_graph as g
    root, store = _repo_graph_root(payload)
    if root is None:
        return
    out = g.repo_graph(store, root)
    print(json.dumps(out, ensure_ascii=False))


def repo_graph_file(payload: dict) -> None:
    """GET /api/rat/repo-graph?file=...: one file's inside."""
    import json
    from rat import repo_graph as g
    root, _store = _repo_graph_root(payload)
    if root is None:
        return
    out = {"available": True, "inside": g.inside_file(root, payload["file"])}
    print(json.dumps(out, ensure_ascii=False))


def repo_graph_explain(payload: dict) -> None:
    """POST /api/rat/repo-graph/explain: once per project, a plain line on what each part is for."""
    import json
    from rat import repo_graph as g
    from rat.engine import WakeupEngine
    root, store = _repo_graph_root(payload)
    if root is None:
        return
    out = {"available": bool(g.explain(store, root, payload["language"], g.ask_cheap(WakeupEngine(store.cfg, store))))}
    print(json.dumps(out, ensure_ascii=False))
