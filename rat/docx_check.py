"""Fast, zero-dependency OOXML (.docx) structural and page-bounds verifier."""
from __future__ import annotations

import re
import time
import xml.etree.ElementTree as ET
import zipfile
from collections.abc import Sequence
from pathlib import Path, PurePosixPath

from rat.verifier import CheckResult

_DIFF_DOCX_RE = re.compile(r"^\+\+\+ b/(.+\.docx)\s*$", re.MULTILINE | re.IGNORECASE)
_SKIP_DIRS = frozenset({".git", ".venv", "venv", "node_modules", ".rat_worktrees", "__pycache__"})
_REL_NS = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
_W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_WP_NS = "{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}"
_EMU_PER_TWIP = 635
_NEG_MARGIN_EMU = -914_400  # -1 inch tolerance for bleed ornaments
_DEFAULT_PAGE_W_EMU = 12_240 * _EMU_PER_TWIP
_DEFAULT_PAGE_H_EMU = 15_840 * _EMU_PER_TWIP


def docx_stamps(workdir: Path) -> dict[str, tuple[int, int]]:
    """Snapshot `(mtime_ns, size)` of `.docx` files up to 2 levels deep in `workdir`."""
    out: dict[str, tuple[int, int]] = {}
    if not workdir.is_dir():
        return out
    candidates = [*workdir.glob("*.docx")]
    for child in workdir.iterdir():
        if child.is_dir() and child.name not in _SKIP_DIRS and not child.name.startswith("."):
            candidates.extend(child.glob("*.docx"))
    for fp in candidates:
        if fp.name.startswith("~$"):
            continue
        try:
            st = fp.stat()
            rel = fp.relative_to(workdir).as_posix()
        except (OSError, ValueError):
            continue
        out[rel] = (st.st_mtime_ns, st.st_size)
    return out


def changed_docx_files(
    workdir: Path,
    diff: str = "",
    before_stamps: dict[str, tuple[int, int]] | None = None,
) -> list[str]:
    """Return existing `.docx` paths relative to `workdir` modified in `diff` or since `before_stamps`."""
    found: set[str] = set()
    for m in _DIFF_DOCX_RE.finditer(diff or ""):
        rel = m.group(1).strip().strip('"')
        if not Path(rel).name.startswith("~$") and (workdir / rel).is_file():
            found.add(rel)
    if before_stamps is not None:
        now_stamps = docx_stamps(workdir)
        for rel, stamp in now_stamps.items():
            if before_stamps.get(rel) != stamp and (workdir / rel).is_file():
                found.add(rel)
    return sorted(found)


def _resolve_rel_target(part_name: str, target: str) -> str:
    if target.startswith("/"):
        return target.lstrip("/")
    base = PurePosixPath(part_name).parent
    norm_parts: list[str] = []
    for seg in (base / target).parts:
        if seg in ("", "."):
            continue
        if seg == "..":
            if norm_parts:
                norm_parts.pop()
        else:
            norm_parts.append(seg)
    return "/".join(norm_parts)


def _rels_path_for(part_name: str) -> str:
    p = PurePosixPath(part_name)
    return f"{p.parent}/_rels/{p.name}.rels" if str(p.parent) != "." else f"_rels/{p.name}.rels"


def _check_anchors(doc_root: ET.Element, label: str) -> list[str]:
    pg_w, pg_h = _DEFAULT_PAGE_W_EMU, _DEFAULT_PAGE_H_EMU
    pg_sz = doc_root.find(f".//{_W_NS}pgSz")
    if pg_sz is not None:
        w_raw = pg_sz.attrib.get(f"{_W_NS}w") or pg_sz.attrib.get("w")
        h_raw = pg_sz.attrib.get(f"{_W_NS}h") or pg_sz.attrib.get("h")
        if w_raw and w_raw.isdigit() and int(w_raw) > 0:
            pg_w = int(w_raw) * _EMU_PER_TWIP
        if h_raw and h_raw.isdigit() and int(h_raw) > 0:
            pg_h = int(h_raw) * _EMU_PER_TWIP
    errors: list[str] = []
    for idx, anc in enumerate(doc_root.findall(f".//{_WP_NS}anchor"), start=1):
        for tag, axis, lim in (("positionH", "X", pg_w), ("positionV", "Y", pg_h)):
            pos = anc.find(f"{_WP_NS}{tag}")
            if pos is None:
                continue
            rel_from = pos.attrib.get("relativeFrom", "")
            if rel_from not in ("page", "margin", "leftMargin", "topMargin"):
                continue
            off_el = pos.find(f"{_WP_NS}posOffset")
            if off_el is None or not (off_el.text or "").strip():
                continue
            try:
                val = int(off_el.text.strip())
            except ValueError:
                errors.append(f"FAILED docx_check::{label} - anchor #{idx} non-integer {axis} offset")
                continue
            if val < _NEG_MARGIN_EMU or val > int(lim * 1.05):
                errors.append(
                    f"FAILED docx_check::{label} - anchor #{idx} {axis} offset {val} EMU outside page bounds (0..{lim})"
                )
    return errors


def _validate_one_docx(fp: Path, label: str) -> list[str]:
    if not zipfile.is_zipfile(fp):
        return [f"FAILED docx_check::{label} - not a valid ZIP/OOXML archive"]
    errors: list[str] = []
    try:
        with zipfile.ZipFile(fp, "r") as zf:
            names = set(zf.namelist())
            for req in ("[Content_Types].xml", "word/document.xml"):
                if req not in names:
                    return [f"FAILED docx_check::{label} - missing required entry {req}"]
            parsed_xml: dict[str, ET.Element] = {}
            for name in sorted(names):
                info = zf.getinfo(name)
                if name.startswith("word/media/") and info.file_size == 0:
                    errors.append(f"FAILED docx_check::{label} - empty embedded media {name}")
                if name.endswith((".xml", ".rels")):
                    try:
                        parsed_xml[name] = ET.fromstring(zf.read(name))
                    except ET.ParseError as exc:
                        errors.append(f"FAILED docx_check::{label} - malformed XML in {name}: {exc}")
            if errors:
                return errors
            rels_by_part: dict[str, dict[str, tuple[str, str]]] = {}
            for rname, root in parsed_xml.items():
                if not rname.endswith(".rels"):
                    continue
                owner = rname.replace("/_rels/", "/").removesuffix(".rels")
                if rname.startswith("_rels/"):
                    owner = rname.removeprefix("_rels/").removesuffix(".rels")
                rmap: dict[str, tuple[str, str]] = {}
                for rel in root:
                    rid = rel.attrib.get("Id", "")
                    target = rel.attrib.get("Target", "")
                    mode = rel.attrib.get("TargetMode", "")
                    if rid:
                        rmap[rid] = (target, mode)
                    if target and mode != "External":
                        resolved = _resolve_rel_target(owner, target)
                        if resolved not in names:
                            errors.append(f"FAILED docx_check::{label} - broken relationship {rid} -> {resolved} in {rname}")
                rels_by_part[owner] = rmap
            for pname, root in parsed_xml.items():
                if not (pname == "word/document.xml" or pname.startswith(("word/header", "word/footer"))):
                    continue
                known_rels = rels_by_part.get(pname, {})
                for el in root.iter():
                    for attr_k in (f"{_REL_NS}embed", f"{_REL_NS}id"):
                        rid = el.attrib.get(attr_k)
                        if rid and rid not in known_rels:
                            errors.append(f"FAILED docx_check::{label} - dangling reference {rid} in {pname} (missing in {_rels_path_for(pname)})")
            errors.extend(_check_anchors(parsed_xml["word/document.xml"], label))
    except (OSError, zipfile.BadZipFile) as exc:
        return [f"FAILED docx_check::{label} - archive read error: {exc}"]
    return errors


def check_docx_files(workdir: Path, rel_paths: Sequence[str]) -> CheckResult | None:
    """Validate OOXML structure, relationships, media, and anchor bounds for `rel_paths`."""
    if not rel_paths:
        return None
    t0 = time.perf_counter()
    all_errors: list[str] = []
    for rel in rel_paths:
        fp = workdir / rel
        if fp.is_file():
            all_errors.extend(_validate_one_docx(fp, rel))
    elapsed = round(time.perf_counter() - t0, 3)
    if all_errors:
        return CheckResult("rat-docx-check", 1, elapsed, "\n".join(all_errors[:25]))
    return CheckResult("rat-docx-check", 0, elapsed, f"docx ok ({len(rel_paths)} file(s))")
