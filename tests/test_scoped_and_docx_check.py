"""Tests for Lever 1: diff-scoped fast checks and zero-dependency .docx OOXML verification."""
from __future__ import annotations

import zipfile
from pathlib import Path

from rat import turn_verify
from rat.adapters.base import AgentResult
from rat.check_finder import scoped_check_cmd
from rat.config import WakeupConfig
from rat.docx_check import check_docx_files, docx_stamps
from rat.outcomes import TurnOutcome
from rat.store import WorkspaceStore
from rat.verifier import CheckResult, VerificationReport


def _write_minimal_docx(
    path: Path,
    *,
    broken_rel: bool = False,
    off_page_anchor: bool = False,
    malformed_xml: bool = False,
) -> None:
    content_types = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>'
    )
    rels_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" '
        f'Target="{"media/missing.png" if broken_rel else "media/corner.png"}"/>'
        "</Relationships>"
    )
    anchor_xml = ""
    if off_page_anchor:
        anchor_xml = (
            '<wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'
            '<wp:positionH relativeFrom="page"><wp:posOffset>25000000</wp:posOffset></wp:positionH>'
            '<wp:positionV relativeFrom="page"><wp:posOffset>-5000000</wp:posOffset></wp:positionV>'
            "</wp:anchor>"
        )
    doc_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        "<w:body><w:p><w:r><w:drawing>"
        f'{anchor_xml}<a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:embed="rId1"/>'
        "</w:drawing></w:r></w:p>"
        '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>'
        "</w:body></w:document>"
    )
    if malformed_xml:
        doc_xml = doc_xml[:-10]
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("word/document.xml", doc_xml)
        zf.writestr("word/_rels/document.xml.rels", rels_xml)
        if not broken_rel:
            zf.writestr("word/media/corner.png", b"\x89PNG\r\n\x1a\nfake")


def test_scoped_check_narrows_large_pytest_suite_and_skips_docs_only(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("RAT_SCOPED_CHECK", raising=False)
    (tmp_path / "rat").mkdir()
    (tmp_path / "tests").mkdir()
    (tmp_path / "rat" / "routing.py").write_text("x = 1\n")
    for i in range(12):
        (tmp_path / "tests" / f"test_mod_{i}.py").write_text("def test_ok(): pass\n")
    (tmp_path / "tests" / "test_routing.py").write_text("def test_r(): pass\n")

    full = "uv run --no-sync python -m pytest -q && bun run lint && bun run test"
    diff_py = "diff --git a/rat/routing.py b/rat/routing.py\n--- a/rat/routing.py\n+++ b/rat/routing.py\n@@ -1 +1 @@\n+x = 2\n"
    cmd, is_scoped = scoped_check_cmd(full, tmp_path, diff_py)
    assert is_scoped
    assert "py_compile rat/routing.py" in cmd
    assert "pytest -q tests/test_routing.py" in cmd
    assert "bun run" not in cmd

    diff_md = "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n+hi\n"
    cmd_md, is_scoped_md = scoped_check_cmd(full, tmp_path, diff_md)
    assert is_scoped_md and cmd_md == ""

    monkeypatch.setenv("RAT_SCOPED_CHECK", "0")
    assert scoped_check_cmd(full, tmp_path, diff_py) == (full, False)


def test_scoped_check_runs_even_when_full_suite_was_marked_slow(tmp_path: Path) -> None:
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    repo = tmp_path / "repo"
    (repo / "pkg").mkdir(parents=True)
    (repo / "tests").mkdir(parents=True)
    (repo / "pkg" / "calc.py").write_text("def add(a, b):\n    return a + b\n")
    for i in range(10):
        (repo / "tests" / f"test_other_{i}.py").write_text("def test_o(): assert True\n")
    (repo / "tests" / "test_calc.py").write_text("from pkg.calc import add\ndef test_add(): assert add(1, 2) == 3\n")

    import sys

    full_cmd = f"{sys.executable} -m pytest -q"
    store.set_check_cmd(repo, full_cmd)
    # Simulate the full 3500-test suite having previously timed out (>120s)
    for _ in range(6):
        store.save_last_check(repo, CheckResult(full_cmd, 1, 250.0, "slow"))

    diff = "diff --git a/pkg/calc.py b/pkg/calc.py\n+++ b/pkg/calc.py\n@@ -1 +1 @@\n+pass\n"
    res = AgentResult(stdout="ok", stderr="", exit_code=0, diff=diff, agent_name="claude")
    out = turn_verify.verify_outcome(
        store, repo, TurnOutcome("t", res, VerificationReport(status="verified"), Path("raw"), "ok"),
        "claude", "build", None, cancelled=False, timeout=30.0,
    )
    assert out.check is not None and out.check.passed and out.verdict.status == "verified"


def test_docx_verifier_catches_broken_rels_off_page_anchors_and_non_git_inbox_writes(tmp_path: Path) -> None:
    inbox = tmp_path / "_inbox"
    inbox.mkdir()
    good = inbox / "good.docx"
    _write_minimal_docx(good)
    ok_res = check_docx_files(inbox, ["good.docx"])
    assert ok_res is not None and ok_res.passed

    bad_rel = inbox / "bad_rel.docx"
    _write_minimal_docx(bad_rel, broken_rel=True)
    r1 = check_docx_files(inbox, ["bad_rel.docx"])
    assert r1 is not None and not r1.passed and "broken relationship" in r1.tail

    bad_anc = inbox / "bad_anc.docx"
    _write_minimal_docx(bad_anc, off_page_anchor=True)
    r2 = check_docx_files(inbox, ["bad_anc.docx"])
    assert r2 is not None and not r2.passed and "outside page bounds" in r2.tail

    # Non-git folder (_inbox): verify_outcome detects newly created broken .docx via docx_before stamps and rejects
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    before_stamps = docx_stamps(inbox)
    created = inbox / "report_v1.docx"
    _write_minimal_docx(created, off_page_anchor=True)
    res = AgentResult(stdout="done", stderr="", exit_code=0, diff="", agent_name="claude")
    out = turn_verify.verify_outcome(
        store, inbox, TurnOutcome("t", res, VerificationReport(status="verified"), Path("raw"), "done"),
        "claude", "build", None, cancelled=False, timeout=30.0, docx_before=before_stamps,
    )
    assert out.changed and out.check is not None and not out.check.passed
    assert out.verdict.status == "rejected"
