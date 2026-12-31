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
        if ext in ("heic", "heif"):
            error = ("This HEIC photo can't be converted on this computer (it needs macOS). "
                     "Save it as JPEG or PNG and attach that.")
        elif ext in ("tif", "tiff"):
            error = "This TIFF picture could not be read. Save it as PNG or JPEG and attach that."
        else:
            error = "Image could not be validated."
        print(json.dumps({"ok": False, "error": error}))
    else:
        print(json.dumps({"ok": True, "path": str(kept), "name": kept.name}))


# What a file name can't hold on Windows, macOS or Linux: path separators, <>:"|?* and control characters.
_UNSAFE_NAME = r'[<>:"/\\|?*\x00-\x1f\x7f]+'
_STEM_BYTES = 150  # with the hash and the extension the name stays under the usual 255-byte limit


def _safe_stem(stem: str) -> str:
    """The file's own name with its letters (any script), without what a file system refuses; "file" when nothing
    is left."""
    import re, unicodedata
    stem = re.sub(_UNSAFE_NAME, "_", unicodedata.normalize("NFC", stem)).strip(" ._-")
    while len(stem.encode("utf-8")) > _STEM_BYTES:
        stem = stem[:-1]
    return stem.rstrip(" ._-") or "file"


def post_rat_files(payload: dict) -> None:
    """POST /api/rat/files."""
    import base64, hashlib, json, os, tempfile
    from pathlib import Path
    from rat.config import load_config
    ALLOWED = {".doc", ".docx", ".pdf", ".xlsx", ".xls", ".csv", ".tsv", ".txt", ".md", ".json", ".rtf", ".odt"}
    raw_name = Path(str(payload.get("filename") or "file").replace("\\", "/")).name
    ext = Path(raw_name).suffix.lower()
    if ext not in ALLOWED:
        print(json.dumps({"ok": False, "error": f"Unsupported file type: {ext or raw_name}"}))
        return
    data = base64.b64decode(str(payload.get("b64") or ""))
    if not data:
        print(json.dumps({"ok": False, "error": "Empty file."}))
        return
    # The same bytes are stored once (each attach used to write a new copy), but the answer names the file as the
    # user just did: a second name for the same bytes is a hard link to the stored copy (a copy where links fail),
    # so the chip and the path the agent reads say "Q4 report.csv", not the first name "Budget 2026.csv".
    tag = hashlib.sha256(data).hexdigest()[:16]
    out_dir = load_config().state_dir / "attachments"
    out_dir.mkdir(parents=True, exist_ok=True)
    dest = out_dir / f"{tag}-{_safe_stem(Path(raw_name).stem)}{ext}"
    if dest.is_file() and dest.stat().st_size == len(data):
        os.utime(dest)  # attached again: `rat clean` counts its age from now
    else:
        stored = next((f for f in sorted(out_dir.glob(f"{tag}-*")) if f.is_file() and f.stat().st_size == len(data)),
                      None)
        tmp = Path(tempfile.mkdtemp(dir=out_dir, prefix=".upload-")) / "f"
        try:
            linked = False
            if stored is not None:
                try:
                    os.link(stored, tmp)
                    linked = True
                except OSError:
                    pass
            if not linked:
                tmp.write_bytes(data)
            os.replace(tmp, dest)
            if linked:
                os.utime(dest)
        finally:
            tmp.unlink(missing_ok=True)
            tmp.parent.rmdir()
    print(json.dumps({"ok": True, "path": str(dest), "name": raw_name, "size": len(data)}, ensure_ascii=False))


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
            with_repo=bool(p.get("withRepo")),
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
    more = [str(e) for e in payload.get("alsoEntries") or [] if isinstance(e, str)]
    print(json.dumps(trash_entry(str(payload.get("source") or ""), str(payload.get("entryId") or ""), also_keys=also,
                                 also_entries=more)))
