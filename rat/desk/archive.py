"""The Web Desk's archive routes (server/ratDiagnosticsArchiveRoutes.ts), one function per route.

Each takes the request's JSON payload and prints its JSON answer, as the script it replaced printed it on
stdout; `python -m rat.desk <module>.<function>` runs one (rat/desk/__main__.py).
"""
from __future__ import annotations

__all__ = [
    "post_rat_images",
    "post_rat_files",
    "get_rat_archive",
    "get_rat_archive_entries",
    "get_rat_archive_search",
    "get_rat_archive_read",
    "get_rat_archive_state",
    "archive_entry_update",
    "post_rat_archive_delete",
]


def post_rat_images(payload: dict) -> None:
    """POST /api/rat/images."""
    import base64, json, tempfile
    from pathlib import Path
    from rat.config import load_config
    from rat.images import keep
    ext = str(payload.get("ext") or "png")
    data = base64.b64decode(str(payload.get("b64") or ""))
    cfg = load_config()
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / f"upload.{ext}"
        src.write_bytes(data)
        kept = keep(src, cfg.state_dir / "images")
    if kept is None:
        print(json.dumps({"ok": False, "error": "Image could not be validated."}))
    else:
        print(json.dumps({"ok": True, "path": str(kept), "name": kept.name}))


def post_rat_files(payload: dict) -> None:
    """POST /api/rat/files."""
    import base64, hashlib, json, re, time
    from pathlib import Path
    from rat.config import load_config
    ALLOWED = {".doc", ".docx", ".pdf", ".xlsx", ".xls", ".csv", ".tsv", ".txt", ".md", ".json", ".rtf", ".odt"}
    raw_name = Path(str(payload.get("filename") or "file")).name
    ext = Path(raw_name).suffix.lower()
    if ext not in ALLOWED:
        print(json.dumps({"ok": False, "error": f"Unsupported file type: {ext or raw_name}"}))
        return
    data = base64.b64decode(str(payload.get("b64") or ""))
    if not data:
        print(json.dumps({"ok": False, "error": "Empty file."}))
        return
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(raw_name).stem).strip("._-")[:80] or "file"
    tag = hashlib.sha256(data[:4096] + str(len(data)).encode()).hexdigest()[:8]
    out_dir = load_config().state_dir / "attachments"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_name = f"{time.strftime('%Y%m%d-%H%M%S')}-{tag}-{stem}{ext}"
    dest = out_dir / out_name
    dest.write_bytes(data)
    print(json.dumps({"ok": True, "path": str(dest), "name": raw_name, "size": len(data)}))


def get_rat_archive(payload: dict) -> None:
    """GET /api/rat/archive."""
    import json
    from rat.archive import archive_summary
    print(json.dumps(archive_summary(), ensure_ascii=False))


def get_rat_archive_entries(payload: dict) -> None:
    """GET /api/rat/archive/entries: one page (`limit` from `offset`), with `total` and `nextOffset` (None at the end).
    `asOf` (seconds) scores every page as of one moment, so that the order holds while the pages are read."""
    import json
    import time
    from dataclasses import asdict
    from rat.archive import list_entries_page
    from rat.archive_state import build_context
    p = payload
    try:
        ctx = build_context(
            query=str(p.get("context") or ""),
            repo=str(p.get("repo") or ""),
            node_id=str(p.get("nodeId") or ""),
            files=p.get("files") if isinstance(p.get("files"), list) else (),
        )
        as_of = p.get("asOf")
        as_of = float(as_of) if isinstance(as_of, (int, float)) and as_of > 0 else time.time()
        offset = max(0, int(p.get("offset") or 0))
        page, total = list_entries_page(
            p.get("source"),
            str(p.get("q") or ""),
            int(p.get("limit") or 100),
            offset,
            context=ctx,
            visibility=str(p.get("visibility") or "") or None,
            work_status=str(p.get("workStatus") or "") or None,
            include_deep_background=bool(p.get("includeDeep", True)),
            now=as_of,
        )
        rows = [asdict(e) for e in page]
        nxt = offset + len(rows)
        print(json.dumps({
            "available": True, "entries": rows, "total": total, "offset": offset,
            "nextOffset": nxt if rows and nxt < total else None, "asOf": as_of,
        }, ensure_ascii=False))
    except ValueError as exc:
        print(json.dumps({"available": False, "error": str(exc), "entries": []}, ensure_ascii=False))


def get_rat_archive_search(payload: dict) -> None:
    """GET /api/rat/archive/search."""
    import json
    from dataclasses import asdict
    from rat.archive import search_archive
    from rat.archive_state import build_context
    p = payload
    try:
        ctx = build_context(
            query=str(p.get("context") or p.get("q") or ""),
            repo=str(p.get("repo") or ""),
            node_id=str(p.get("nodeId") or ""),
            files=p.get("files") if isinstance(p.get("files"), list) else (),
        )
        hits = [asdict(h) for h in search_archive(
            str(p["q"]),
            p.get("source"),
            int(p.get("limit") or 25),
            context=ctx,
            include_deep_background=bool(p.get("includeDeep", True)),
        )]
        print(json.dumps({"available": True, "hits": hits}, ensure_ascii=False))
    except ValueError as exc:
        print(json.dumps({"available": False, "error": str(exc), "hits": []}, ensure_ascii=False))


def get_rat_archive_read(payload: dict) -> None:
    """GET /api/rat/archive/read."""
    import json
    from rat.archive import read_entry
    p = payload
    try:
        data = read_entry(p["source"], p["id"], max_chars=p.get("maxChars", 8000), tail=bool(p.get("tail", True)))
        print(json.dumps({"available": True, **data}, ensure_ascii=False))
    except (ValueError, FileNotFoundError) as exc:
        print(json.dumps({"available": False, "error": str(exc)}, ensure_ascii=False))


def get_rat_archive_state(payload: dict) -> None:
    """GET /api/rat/archive/state."""
    import json
    from rat.archive_state import load_archive_state
    from rat.config import load_config
    st = load_archive_state(load_config().state_dir).to_dict()
    print(json.dumps({"available": True, "items": st["items"], "binnedIds": st["binned_ids"]}, ensure_ascii=False))


def archive_entry_update(payload: dict) -> None:
    """POST /api/rat/archive/state, /bin and /unbin: set an entry's state, bin it or take it out of the bin."""
    import json
    from rat.archive import bin_entry, set_archive_entry_state, unbin_entry
    from rat.archive_state import load_archive_state
    from rat.config import load_config
    p = payload
    key = str(p["key"])
    act = p.get("action")
    out = {}
    if p.get("hasMetaUpdate"):
        out.update(set_archive_entry_state(
            key,
            visibility=p.get("visibility"),
            work_status=p.get("workStatus"),
            related_node_id=p.get("relatedNodeId"),
            clear_related_node=bool(p.get("clearRelated")),
            repo=p.get("repo"),
            title=p.get("title"),
        ))
    if act == "bin":
        out.update(bin_entry(key))
    elif act == "unbin":
        out.update(unbin_entry(key))
    st = load_archive_state(load_config().state_dir).to_dict()
    print(json.dumps({"ok": True, **out, "items": st["items"], "binnedIds": st["binned_ids"]}, ensure_ascii=False))


def post_rat_archive_delete(payload: dict) -> None:
    """POST /api/rat/archive/delete."""
    import json
    from rat.archive import trash_entry
    also = [str(payload["binKey"])] if payload.get("binKey") else []
    print(json.dumps(trash_entry(str(payload.get("source") or ""), str(payload.get("entryId") or ""), also_keys=also)))
