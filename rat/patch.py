"""/patch: unified diff hunk parser, builder, and selective apply/stage engine."""
from __future__ import annotations

import re
import subprocess
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path

from rat.hooks import HookResult, run_hooks
from rat.worktree import _binary_changes, _drop_binary_stanzas, apply_binaries

APPLY_TIMEOUT_S = 60  # a hung `git apply` (index lock, slow fs) must not freeze the caller


def _git_apply(args: list[str], workdir: Path, patch_text: str) -> subprocess.CompletedProcess[str]:
    proc = subprocess.run(args, cwd=str(workdir), input=patch_text.encode("utf-8", "surrogateescape"),
                          capture_output=True, check=False, timeout=APPLY_TIMEOUT_S)
    return subprocess.CompletedProcess(proc.args, proc.returncode, proc.stdout.decode("utf-8", "replace"),
                                       proc.stderr.decode("utf-8", "replace"))


_HUNK_HDR_RE = re.compile(r"^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@")


@dataclass(frozen=True)
class DiffHunk:
    index: int
    file_path: str
    file_header: str
    hunk_header: str
    body: str
    ins: int
    dels: int

    @property
    def summary(self) -> str:
        hdr = self.hunk_header.strip() or "(file header change)"
        return f"{self.file_path}  {hdr} (+{self.ins} -{self.dels})"

    @property
    def preview_lines(self) -> list[str]:
        return [ln.rstrip("\r") for ln in self.body.split("\n")[:10]]


def _extract_file_path(header_lines: list[str]) -> str:
    for ln in header_lines:
        if ln.startswith("+++ b/"):
            return ln[6:].strip()
    for ln in header_lines:
        if ln.startswith("--- a/"):
            return ln[6:].strip()
    for ln in header_lines:
        if ln.startswith("diff --git "):
            parts = ln.split()
            if len(parts) >= 4 and parts[3].startswith("b/"):
                return parts[3][2:]
    return "unknown"


def parse_diff_hunks(diff_text: str) -> list[DiffHunk]:
    """Split a unified git diff into individually selectable `DiffHunk` items."""
    if not diff_text or not diff_text.strip():
        return []
    # split("\n"), not splitlines(): a CRLF file's diff lines end in "\r", and \f or U+2028 inside a line is content.
    lines = diff_text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    file_blocks: list[list[str]] = []
    cur: list[str] = []
    for ln in lines:
        if ln.startswith("diff --git ") and cur:
            file_blocks.append(cur)
            cur = [ln]
        else:
            cur.append(ln)
    if cur:
        file_blocks.append(cur)

    hunks: list[DiffHunk] = []
    next_idx = 1
    for block in file_blocks:
        hdr_lines: list[str] = []
        i = 0
        while i < len(block) and not _HUNK_HDR_RE.match(block[i]):
            hdr_lines.append(block[i])
            i += 1
        file_header = "\n".join(hdr_lines)
        file_path = _extract_file_path(hdr_lines)

        if i >= len(block):
            # File creation/deletion/rename/mode change with no @@ hunk body
            hunks.append(DiffHunk(next_idx, file_path, file_header, "", "", 0, 0))
            next_idx += 1
            continue

        while i < len(block):
            if not _HUNK_HDR_RE.match(block[i]):
                i += 1
                continue
            h_hdr = block[i]
            i += 1
            b_lines: list[str] = []
            ins = dels = 0
            while i < len(block) and not _HUNK_HDR_RE.match(block[i]):
                ln = block[i]
                b_lines.append(ln)
                # Hunk body: "+++ x" / "--- x" are an added "++ x" / removed "-- x" line, not headers.
                if ln.startswith("+"):
                    ins += 1
                elif ln.startswith("-"):
                    dels += 1
                i += 1
            hunks.append(
                DiffHunk(
                    index=next_idx,
                    file_path=file_path,
                    file_header=file_header,
                    hunk_header=h_hdr,
                    body="\n".join(b_lines),
                    ins=ins,
                    dels=dels,
                )
            )
            next_idx += 1
    return hunks


def build_patch(hunks: list[DiffHunk]) -> str:
    """Reassemble a valid unified patch from a subset of `DiffHunk` objects."""
    if not hunks:
        return ""
    grouped: OrderedDict[tuple[str, str], list[DiffHunk]] = OrderedDict()
    for h in hunks:
        grouped.setdefault((h.file_path, h.file_header), []).append(h)

    chunks: list[str] = []
    for (_fp, fhdr), group in grouped.items():
        if fhdr:
            chunks.append(fhdr)
        for h in group:
            if h.hunk_header:
                chunks.append(h.hunk_header)
            if h.body:
                chunks.append(h.body)
    return "\n".join(chunks) + "\n"


def parse_hunk_selection(spec: str, max_index: int) -> list[int]:
    """Parse specs like `1,3-5` or `all` into sorted 1-based hunk indices."""
    raw = spec.strip().lower()
    if not raw or raw == "all":
        return list(range(1, max_index + 1))
    picked: set[int] = set()
    for part in raw.replace(" ", ",").split(","):
        tok = part.strip()
        if not tok:
            continue
        if "-" in tok:
            a_s, b_s = tok.split("-", 1)
            if a_s.isdigit() and b_s.isdigit():
                lo, hi = min(int(a_s), int(b_s)), max(int(a_s), int(b_s))
                for k in range(max(1, lo), min(max_index, hi) + 1):
                    picked.add(k)
        elif tok.isdigit():
            val = int(tok)
            if 1 <= val <= max_index:
                picked.add(val)
    return sorted(picked)


def apply_patch_subset(
    workdir: Path,
    patch_text: str,
    *,
    stage: bool = False,
    run_before_hooks: bool = True,
) -> tuple[bool, str, list[HookResult]]:
    """Run `before_apply` hooks, check patch cleanly, then apply (or stage via `--cached`)."""
    if not patch_text.strip():
        return False, "no hunks selected", []
    hook_results: list[HookResult] = []
    if run_before_hooks:
        hook_results = run_hooks("before_apply", workdir, changed=True, mode="build", stop_on_fail=True)
        failed = [h for h in hook_results if not h.passed]
        if failed:
            f = failed[0]
            return False, f"before_apply hook `{f.name}` failed (exit {f.exit_code}): {f.last_line}", hook_results

    # RAT's diffs name a binary file in one "Binary files ... differ" line, which git apply refuses. Its blobs are in
    # the repo's object store (a worktree shares it), so those files are written from there instead.
    binaries = None if stage else _binary_changes(patch_text)
    if binaries:
        ok, why = apply_binaries(workdir, binaries, apply=False)
        if not ok:
            return False, why, hook_results
        patch_text = _drop_binary_stanzas(patch_text)
    base_args = ["git", "apply", "--whitespace=nowarn"]
    if stage:
        base_args.append("--cached")
    if patch_text.strip():
        try:
            chk = _git_apply([*base_args, "--check", "-"], workdir, patch_text)
        except subprocess.TimeoutExpired:
            return False, f"git apply --check timed out after {APPLY_TIMEOUT_S}s", hook_results
        if chk.returncode != 0:
            return False, chk.stderr.strip() or "patch does not apply cleanly", hook_results
        try:
            proc = _git_apply([*base_args, "-"], workdir, patch_text)
        except subprocess.TimeoutExpired:
            return False, f"git apply timed out after {APPLY_TIMEOUT_S}s", hook_results
        if proc.returncode != 0:
            return False, proc.stderr.strip() or f"git apply failed (exit {proc.returncode})", hook_results
    if binaries:
        ok, why = apply_binaries(workdir, binaries, apply=True)
        if not ok:
            return False, why, hook_results
    return True, "", hook_results
